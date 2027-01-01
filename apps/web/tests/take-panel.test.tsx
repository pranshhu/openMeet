import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ComponentProps } from 'react';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { TakePanel } from '@/components/TakePanel';
import type { BackupTransfer } from '@/hooks/backup-return';
import { buildSyncReport, unrecordedShareText, type SummaryFile, type SyncReportData } from '@/lib/sync-report';
import { takeCheck, type TakeEntry } from '@/lib/take-words';
import { axe } from './helpers/axe';
import { liveRegion, onScreen } from './helpers/announce';

type Props = ComponentProps<typeof TakePanel>;

const COMPLETE = { status: 'complete' as const, text: 'Complete. Recorded on this computer.' };
const UNVERIFIED = { status: 'unverified' as const, text: 'Not verified. This file was not checked.' };
const SHORT = { status: 'incomplete' as const, text: 'Incomplete. The upload from Sam Rivera stopped before the end.' };
const sams = (kind: SummaryFile['kind'], name: string, verdict: SummaryFile['verdict'] = COMPLETE): SummaryFile => ({
  name,
  kind,
  participant: 'Sam Rivera',
  verdict,
});

const files: SummaryFile[] = [
  { name: 'host_r.mp4', kind: 'video', bytes: 812_300_000, verdict: COMPLETE },
  sams('video', 'guest_r.mp4'),
  { name: 'host_r.wav', kind: 'audio', verdict: COMPLETE },
  sams('audio', 'guest_r.wav'),
];
const samInReport = (over: Partial<NonNullable<SyncReportData['guests']>[number]> = {}) => ({
  slot: 0,
  name: 'Sam Rivera',
  file: 'guest_r.mp4',
  wavFile: 'guest_r.wav',
  offsetMs: 20,
  integrity: { ok: true, text: '' },
  ...over,
});
const saved: SyncReportData = {
  files: { host: 'host_r.mp4' },
  fileList: files,
  audioMasters: { host: 'host_r.wav' },
  screenFiles: [],
  alignment: 'Sam Rivera started 20 ms AFTER host.',
  backupNote: '',
  integrity: { ok: true, text: 'Every file is complete.' },
  warnings: [],
  lost: [],
  markers: [],
  commands: [],
  guests: [samInReport()],
};
/** The same take with Sam's audio cut off. */
const cut: Partial<SyncReportData> = {
  fileList: [...files.slice(0, 3), sams('audio', 'guest_r.wav', SHORT)],
  guests: [samInReport({ endedEarly: true })],
};
const link = (label: string, name = 'x') => ({ url: `blob:${name}`, name, label });
const SYNC = link('Download sync.json', 'openmeet-abc-take1-sync.json');
const CHAPTERS = link('Download chapters', 'openmeet-abc-take1-chapters.txt');

const entry = (data: SyncReportData, over: Partial<TakeEntry> = {}): TakeEntry => ({
  take: 1,
  startedAt: 0,
  durationMs: 760_000,
  discarded: false,
  folder: 'Podcast',
  ...takeCheck(data, false),
  ...over,
});
/** The panel after a take whose report says `data`; the take's entry says the same. */
function panel(data: Partial<SyncReportData> = {}, props: Partial<Props> = {}, take: Partial<TakeEntry> = {}) {
  const summary = { ...saved, ...data };
  return (
    <TakePanel
      summary={summary}
      takes={[entry(summary, take)]}
      localName="Maya Chen"
      roomLink="https://openmeet.example/r/my-show/"
      transfers={[]}
      sidecarFiles={{ sync: 'sync_r.json', chapters: null }}
      downloads={{ sync: SYNC, chapters: null, copies: [] }}
      onNewTake={vi.fn()}
      onDiscardTake={vi.fn()}
      onDone={vi.fn()}
      {...props}
    />
  );
}
const title = () => screen.getByRole('heading', { level: 2 });
/** The line that starts with this file's owner, up to the end of its row. */
const row = (name: string) => screen.getByText(name).closest('li')!;
const box = (words: RegExp) => screen.getByText(words).closest('div')!;
const after = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('TakePanel: what the take came to', () => {
  const lost = 'No recording from Priya arrived.';
  it.each([
    ['checked', {}, 'Take 1 saved · every file checked'],
    ['saved', { fileList: [{ name: 'host_r.mp4', kind: 'video' as const, verdict: UNVERIFIED }] }, 'Take 1 saved'],
    ['attention', cut, 'Take 1 saved · Sam Rivera’s recording stopped early'],
    ['attention, with every file there complete', { lost: [lost], warnings: [lost] }, 'Take 1 saved · something is missing'],
  ])('leads with it: %s', async (_verdict, data, words) => {
    const { container } = render(panel(data, { sidecarFiles: null, downloads: { sync: SYNC, chapters: null, copies: [link('Download your backup')] } }));
    expect(title()).toHaveTextContent(words);
    expect(title().nextElementSibling ?? title().parentElement!.nextElementSibling).toHaveTextContent('Podcast');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('names each troubled file with its chip above the buttons, and folds the others away', () => {
    render(panel(cut));
    const troubled = row('guest_r.wav');
    expect(troubled).toHaveTextContent('Sam Rivera · Studio audio');
    expect(troubled).toHaveTextContent('Cut short');
    expect(troubled).toHaveTextContent(SHORT.text);
    expect(troubled.closest('details')).toBeNull();
    expect(after(troubled, screen.getByRole('button', { name: 'Record another take' }))).toBe(true);
    expect(screen.getAllByText('guest_r.wav')).toHaveLength(1);
    const others = screen.getByText('3 other files checked').closest('details')!;
    expect(within(others).getByText('host_r.mp4')).toBeInTheDocument();
    expect(screen.queryByText(/^Files \(/)).toBeNull();
  });

  it('says Incomplete when nothing says that the file ended early, and does not call the others checked when one is not', () => {
    render(panel({ fileList: [{ ...files[0]!, verdict: UNVERIFIED }, sams('video', 'guest_r.mp4', SHORT)] }));
    expect(row('guest_r.mp4')).toHaveTextContent('Incomplete');
    expect(row('guest_r.mp4')).not.toHaveTextContent('Cut short');
    expect(screen.getByText('1 other file')).toBeInTheDocument();
  });

  it('shows what has no file as text, and says no line twice', () => {
    const rollUp = "Not every file is complete and verified (1 of 4). Each file's verdict says why.";
    render(
      panel({
        fileList: [{ ...files[0]!, verdict: UNVERIFIED }, ...files.slice(1)],
        integrity: { ok: false, text: `${rollUp} ${lost}` },
        lost: [lost],
        warnings: ['no WAV master for Bob', `${rollUp} ${lost}`],
      })
    );
    expect(screen.getAllByText(/No recording from Priya/)).toHaveLength(1);
    expect(after(screen.getByText(lost), screen.getByRole('button', { name: 'Done' }))).toBe(true);
    for (const warning of [rollUp, 'no WAV master for Bob']) {
      expect(screen.getByText(warning).closest('ul')).toHaveClass('text-warn');
    }
  });

  it('says that a part of a shared screen is missing, also once the sharer’s camera copy has come', () => {
    const line = unrecordedShareText('Sam Rivera');
    const { data } = buildSyncReport({
      recordingId: 'r',
      hostFile: 'host_r.mp4',
      hostStartMs: 0,
      guests: [],
      checks: new Map([['host_r.mp4', { bytes: 9 }]]),
      shareLost: [line],
    });
    const copy: BackupTransfer = { id: 'openmeet-backup-0000000001000-abc-defg-hij.mp4', kind: 'camera', size: 1, status: 'saved', percent: 100, from: 'Sam Rivera' };
    for (const transfers of [[], [copy]]) {
      const { unmount } = render(panel(data, { transfers }));
      expect(title()).toHaveTextContent('Take 1 saved · something is missing');
      expect(title()).not.toHaveTextContent('added');
      expect(title().previousElementSibling).toHaveClass('text-rec');
      expect(screen.getAllByText(line)).toHaveLength(1);
      unmount();
    }
  });

  it('says a file’s own sentence once, though it is missing too', () => {
    const missing = 'The host’s recording from before the reload was not saved, or its file has no picture.';
    render(
      panel({
        fileList: [{ name: 'host_r.mp4', kind: 'video', verdict: { status: 'incomplete', text: missing } }],
        integrity: { ok: false, text: 'Not every file is complete and verified (1 of 1).' },
        lost: [missing],
        warnings: ['Not every file is complete and verified (1 of 1).', missing],
      })
    );
    expect(title()).toHaveTextContent('Take 1 saved · your own recording is incomplete');
    expect(screen.getAllByText(missing)).toHaveLength(1);
    expect(screen.queryByText(/Not every file/)).toBeNull();
    expect(screen.queryByText(/other file/)).toBeNull();
  });

  it('starts another take or closes', () => {
    const onNewTake = vi.fn();
    const onDone = vi.fn();
    render(panel({}, { onNewTake, onDone }));
    fireEvent.click(screen.getByRole('button', { name: 'Record another take' }));
    expect(onNewTake).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe('TakePanel: a guest whose browser may have the rest', () => {
  const offer = (over: Partial<BackupTransfer> = {}): BackupTransfer => ({
    id: 'b',
    kind: 'audio',
    size: 1,
    status: 'offered',
    percent: 0,
    from: 'Sam Rivera',
    ...over,
  });
  const press = async (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));
  const clipboard = () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText } });
    return writeText;
  };
  afterEach(() => vi.unstubAllGlobals());

  it('copies a message for them with the plain room link', async () => {
    const writeText = clipboard();
    render(
      <>
        {panel(cut)}
        <Announcer />
      </>
    );
    expect(box(/browser may have the rest/)).toHaveTextContent(
      'Sam’s browser may have the rest.If Sam sends it, it’s checked and saved in Podcast.Copy a message for Sam'
    );
    await press('Copy a message for Sam');
    expect(writeText).toHaveBeenCalledWith(
      'Hi Sam, part of your recording didn’t reach my computer. Your browser may still have all of it. Open https://openmeet.example/r/my-show/ in the same browser, press Send to host, then join and keep that tab open until it’s sent.'
    );
    expect(liveRegion().textContent).toBe('Copied');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('writes to a guest without a name too', async () => {
    const writeText = clipboard();
    const { container } = render(
      panel({
        fileList: [files[0]!, { name: 'guest_r.mp4', kind: 'video', verdict: SHORT }],
        guests: [{ ...samInReport({ endedEarly: true }), name: undefined as never }],
      })
    );
    expect(title()).toHaveTextContent('Take 1 saved · a guest’s recording stopped early');
    expect(row('guest_r.mp4')).toHaveTextContent('Guest · Video');
    expect(await axe(container)).toHaveNoViolations();
    await press('Copy a message for the guest');
    expect(writeText.mock.calls[0]![0]).toMatch(/^Hi, part of your recording/);
  });

  it('stands once for each guest, and never for the host', () => {
    render(
      panel({
        fileList: [
          { name: 'host_r.mp4', kind: 'video', verdict: { status: 'incomplete', text: 'Empty.' } },
          sams('video', 'guest_r.mp4', SHORT),
          sams('audio', 'guest_r.wav', SHORT),
          { ...sams('video', 'guest2_r.mp4', SHORT), participant: 'Priya' },
        ],
      })
    );
    expect(title()).toHaveTextContent('Take 1 saved · 4 files are incomplete');
    expect(screen.getAllByRole('button', { name: /^Copy a message for/ }).map((b) => b.textContent)).toEqual([
      'Copy a message for Sam',
      'Copy a message for Priya',
    ]);
  });

  it('asks nobody for the host’s own screen, which has the host’s name in the report', () => {
    const data = {
      fileList: [
        ...files,
        { name: 'host-maya-chen_screen_r.mp4', kind: 'screen' as const, participant: 'Maya Chen', verdict: { status: 'incomplete' as const, text: 'Empty.' } },
      ],
    };
    render(panel(data));
    expect(title()).toHaveTextContent('Take 1 saved · your own recording is incomplete');
    expect(row('host-maya-chen_screen_r.mp4')).toHaveTextContent('Maya Chen · Screen');
    expect(screen.queryByText(/browser may have the rest/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Copy a message for/ })).toBeNull();
    expect(row('Take 1')).toHaveTextContent('Your screen incomplete');
  });

  it('asks nobody for a copy of the live call, which was made on this computer', () => {
    render(panel({ fileList: [...files, sams('call', 'call1_r.m4a', SHORT)] }));
    expect(title()).toHaveTextContent('Take 1 saved · Sam Rivera’s call audio copy is incomplete');
    expect(row('call1_r.m4a')).toHaveTextContent('Incomplete');
    expect(screen.queryByText(/browser may have the rest/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Copy a message for/ })).toBeNull();
  });

  it.each([
    ['an offer of theirs waits', [offer()], 0],
    ['their copy is on its way', [offer({ status: 'active' })], 0],
    ['somebody else’s offer waits', [offer({ from: 'Priya' })], 1],
    ['only a picked file of theirs waits', [offer({ kind: 'file' })], 1],
  ])('is left out only while they send it: %s', (_when, transfers, boxes) => {
    render(panel(cut, { transfers }));
    expect(screen.queryAllByRole('button', { name: /^Copy a message for/ })).toHaveLength(boxes);
  });

  it('is left out once their copy is saved', () => {
    const copy = offer({ id: 'openmeet-backup-audio-1700000000200-abc-defg-hij.wav', status: 'saved' });
    render(panel(cut, { transfers: [copy] }, { startedAt: 1_700_000_000_000 }));
    expect(title()).toHaveTextContent('Sam’s copy added');
    expect(screen.queryByText(/browser may have the rest/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Copy a message for/ })).toBeNull();
  });

  it('shows a name as plain text on its own, and lets a long one wrap in the button', async () => {
    const name = `<b>${'x'.repeat(59)}</b>`;
    const { container } = render(
      panel({ fileList: [files[0]!, { ...sams('video', 'guest_r.mp4', SHORT), participant: name }] })
    );
    expect(title()).toHaveTextContent(`Take 1 saved · ${name}’s recording is incomplete`);
    const button = screen.getByRole('button', { name: `Copy a message for ${name}` });
    expect(button.querySelector('.wrap-anywhere')).toHaveClass('whitespace-normal');
    // The title, the file's row, the box twice, its button and the list of takes.
    expect(Array.from(container.querySelectorAll('bdi')).filter((el) => el.textContent === name)).toHaveLength(6);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('TakePanel: files that are only in this tab', () => {
  it('says that the sync file is, and offers it', () => {
    render(panel({}, { sidecarFiles: null }));
    expect(
      screen.getByText('sync.json exists only in this tab — download it before you close the tab or record again.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download sync.json' })).toHaveAttribute('download', SYNC.name);
    expect(screen.getByRole('link', { name: 'Download sync.json' })).toHaveAttribute('href', SYNC.url);
  });

  it('names the chapters too when there are any', () => {
    render(panel({}, { sidecarFiles: null, downloads: { sync: SYNC, chapters: CHAPTERS, copies: [] } }));
    expect(
      screen.getByText('sync.json and the chapters exist only in this tab — download them before you close the tab or record again.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download chapters' })).toHaveAttribute('download', CHAPTERS.name);
  });

  it('offers neither once the folder has them', () => {
    render(panel({}, { downloads: { sync: SYNC, chapters: CHAPTERS, copies: [] } }));
    expect(screen.queryByText(/only in this tab/)).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('offers the safety copies under their heading, and has none without them', () => {
    const copies = [link('Download your WAV backup', 'a.wav'), link('Download your screen backup', 'screen.mp4')];
    const { rerender } = render(panel({}, { downloads: { sync: SYNC, chapters: null, copies } }));
    const heading = screen.getByRole('heading', { name: 'Safety copies' });
    expect(within(heading.parentElement!).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('download')])).toEqual(
      [
        ['Download your WAV backup', 'blob:a.wav', 'a.wav'],
        ['Download your screen backup', 'blob:screen.mp4', 'screen.mp4'],
      ]
    );
    rerender(panel());
    expect(screen.queryByRole('heading', { name: 'Safety copies' })).toBeNull();
  });
});

describe('TakePanel: the files', () => {
  it('counts them and lists each by whose it is, with its real name, size and verdict', () => {
    render(panel());
    const list = screen.getByText('Files (4)').closest('details')!;
    expect(list.open).toBe(false);
    expect(row('host_r.mp4')).toHaveTextContent('Maya Chen · Video812 MBhost_r.mp4Complete. Recorded on this computer.');
    expect(row('guest_r.mp4')).toHaveTextContent('Sam Rivera · Video');
    expect(row('host_r.wav')).toHaveTextContent('Maya Chen · Studio audio');
    expect(row('guest_r.wav')).toHaveTextContent('Sam Rivera · Studio audio');
    expect(row('guest_r.mp4')).not.toHaveTextContent(/MB|kB| B/);
  });

  it('names a file without a camera, a shared screen and a call-audio copy, each with its detail', () => {
    render(
      panel({
        fileList: [
          { ...sams('audio-only', 'guest_r.mp4'), bytes: 0 },
          { name: 'host_screen_r.mp4', kind: 'screen', detail: '+5000ms', verdict: COMPLETE },
          { ...sams('call', 'call1_r.m4a'), detail: 'Sam Rivera, +1200ms' },
        ],
      })
    );
    expect(row('guest_r.mp4')).toHaveTextContent('Sam Rivera · Audio only, no camera0 B');
    expect(row('host_screen_r.mp4')).toHaveTextContent('Maya Chen · Screen');
    expect(row('host_screen_r.mp4')).toHaveTextContent('+5000ms');
    expect(row('call1_r.m4a')).toHaveTextContent('Sam Rivera · Call audio copy, lower quality');
    expect(row('call1_r.m4a')).toHaveTextContent('Sam Rivera, +1200ms');
  });

  // An unbreakable file name set the summary's min-content width, so on a phone the whole column grew past the screen.
  it('lets a long file name and a long verdict wrap, and says none of them in a live region', () => {
    render(panel(cut));
    for (const text of ['host_r.mp4', SHORT.text]) expect(screen.getAllByText(text)[0]).toHaveClass('wrap-anywhere');
    expect(screen.getByText(SHORT.text).closest('[role=status], [role=alert], [aria-live]')).toBeNull();
  });

  // One icon a file: colour is never the only sign, as the sentence starts with the status.
  it('marks a file that is not verified in its own tone', () => {
    render(panel({ fileList: [{ ...files[0]!, verdict: UNVERIFIED }] }));
    expect(screen.getByText(UNVERIFIED.text)).toHaveClass('text-warn');
    expect(title()).toHaveTextContent(/^Take 1 saved$/);
  });
});

describe('TakePanel: for your editor', () => {
  const ONE_FRAME = 'All tracks start within one frame.';
  const markers = [
    { at: '0:05', atMs: 5000, label: 'intro', from: 'host', name: 'Maya Chen' },
    { at: '1:00', atMs: 60_000, label: '', from: 'guest' },
  ];

  it.each([
    ['every guest starts within 33 ms', {}, true],
    ['a guest starts later', { guests: [samInReport({ offsetMs: 34 })] }, false],
    ['a guest’s start is not known', { guests: [samInReport({ offsetMs: null })] }, false],
    ['there is a shared screen', { fileList: [...files, { name: 's.mp4', kind: 'screen' as const }] }, false],
    ['there is a call-audio copy', { fileList: [...files, { name: 'c.m4a', kind: 'call' as const }] }, false],
    ['the host’s own file goes on after a reload', { fileList: [{ ...files[0]!, detail: 'continues from 90.000 s' }] }, false],
  ])('says the tracks start together only when that was measured: %s', (_case, data, together) => {
    render(panel(data));
    expect(screen.queryAllByText(ONE_FRAME)).toHaveLength(together ? 1 : 0);
    expect(screen.queryAllByText(saved.alignment)).toHaveLength(together ? 0 : 1);
  });

  it('counts the markers in the file that holds them, and lists them', () => {
    const { rerender } = render(panel({ markers }, { sidecarFiles: { sync: 'sync_r.json', chapters: 'chapters_r.txt' } }));
    expect(screen.getByText('chapters_r.txt').parentElement).toHaveTextContent('2 markers in chapters_r.txt');
    expect(screen.getByText('sync_r.json').parentElement).toHaveTextContent('sync_r.json saved');
    expect(screen.getByText('0:05').closest('li')).toHaveTextContent('0:05 intro — Maya Chen');
    expect(screen.getByText('1:00').closest('li')).toHaveTextContent('1:00 Marker — guest');
    rerender(panel({ markers: markers.slice(1) }, { sidecarFiles: null }));
    expect(screen.getByText('1 marker')).toBeInTheDocument();
    expect(screen.getByText('sync.json not saved')).toBeInTheDocument();
  });

  // A typed note can be a pasted link: one unbreakable run, which made the whole summary scroll sideways.
  it('lets a long marker wrap', () => {
    const label = `https://example.com/${'a'.repeat(160)}`;
    render(panel({ markers: [{ ...markers[0]!, label }] }));
    expect(screen.getByText('0:05').closest('li')).toHaveClass('wrap-anywhere');
  });

  it('shows the aligned-copy commands and what they do, from a real report', () => {
    const r = buildSyncReport({
      recordingId: 'r',
      hostFile: 'host_r.mp4',
      hostWavFile: 'host_r.wav',
      hostStartMs: 1_000_000,
      guests: [{ slot: 0, name: 'Bob', file: 'guest_r.mp4', wavFile: 'guest_r.wav', startHostMs: 1_001_500, rttMs: 20 }],
    });
    render(panel(r.data));
    expect(screen.getByText(/The aligned-copy commands under Commands for ffmpeg write copies/)).toBeInTheDocument();
    const cmd = screen.getByText(
      'ffmpeg -itsoffset 1.500 -i "guest_r.mp4" -c copy -tag:v avc1 -movflags +faststart "guest_r_aligned.mp4"'
    );
    const commands = cmd.closest('details')!;
    expect(commands.open).toBe(false);
    expect(commands.querySelector('summary')).toHaveTextContent('Commands for ffmpeg');
    expect(commands.parentElement!.closest('details')!.querySelector('summary')).toHaveTextContent('For your editor');
    expect(screen.getByRole('button', { name: 'Copy: Bob: aligned copy of the video (starts 1.500 s in)' })).toBeInTheDocument();
  });

  describe('copying an ffmpeg command', () => {
    const commands = [
      { label: 'Make the host file seekable (lossless)', cmd: 'ffmpeg -i host_r.mp4 -c copy host_r_seekable.mp4' },
      { label: 'Mix every WAV into one', cmd: 'ffmpeg -i host_r.wav -i guest_r.wav -filter_complex amix mix.wav' },
    ];
    const press = async (label: string) =>
      act(async () => {
        fireEvent.click(screen.getByRole('button', { name: `Copy: ${label}` }));
      });

    afterEach(() => {
      vi.unstubAllGlobals();
      window.getSelection()?.removeAllRanges();
    });

    const withRegions = () =>
      render(
        <>
          {panel({ commands })}
          <Announcer />
        </>
      );
    const FAILED = 'Couldn’t copy. Select the command and copy it yourself.';

    it('copies the command of the row pressed, selects nothing, and says Copied', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText } });
      withRegions();
      const button = screen.getByRole('button', { name: `Copy: ${commands[1]!.label}` });
      const iconAtRest = button.innerHTML;

      await press(commands[1]!.label);

      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith(commands[1]!.cmd);
      expect(button.innerHTML).not.toBe(iconAtRest);
      expect(screen.queryByText(FAILED, onScreen)).toBeNull();
      expect(window.getSelection()?.toString()).toBe('');
      expect(liveRegion().textContent).toBe('Copied');
      expect(liveRegion('assertive')).toBeEmptyDOMElement();
    });

    // The command is on screen already, so on a refusal it is selected, ready for Ctrl+C.
    it.each([
      ['there is no clipboard', { userAgent: 'test' }],
      ['the browser refuses the write', { userAgent: 'test', clipboard: { writeText: () => Promise.reject(new Error('denied')) } }],
    ])('says to select and copy it by hand, and selects it: %s', async (_why, nav) => {
      vi.stubGlobal('navigator', nav);
      withRegions();
      const button = screen.getByRole('button', { name: `Copy: ${commands[1]!.label}` });
      const iconAtRest = button.innerHTML;

      await press(commands[1]!.label);

      const line = screen.getByText(FAILED, onScreen);
      expect(line).not.toHaveAttribute('role');
      // In the row that was pressed, and in no other.
      expect(screen.getAllByText(FAILED, onScreen)).toHaveLength(1);
      expect(within(button.closest('li')!).getByText(FAILED)).toBe(line);
      expect(button.innerHTML).toBe(iconAtRest);
      expect(window.getSelection()?.toString()).toBe(commands[1]!.cmd);
      expect(liveRegion('assertive').textContent).toBe(FAILED);
      expect(liveRegion()).toBeEmptyDOMElement();
    });
  });
});

describe('TakePanel: the takes of this session', () => {
  const takes = [
    entry(saved, { take: 1 }),
    entry(saved, { take: 2, verdict: 'failed', files: 0, durationMs: 2_700_000, discarded: true }),
    entry({ ...saved, ...cut }, { take: 3 }),
  ];
  const line = (take: string) => screen.getByText(take).closest('li')!;

  it('says how long each was and what it came to', () => {
    render(panel(cut, { takes }));
    expect(title()).toHaveTextContent('Take 3 saved');
    expect(line('Take 1')).toHaveTextContent('Take 1 12:40 checked');
    expect(line('Take 2')).toHaveTextContent('Take 2 45:00 didn’t finish saving');
    expect(line('Take 3')).toHaveTextContent('Take 3 12:40 Sam’s studio audio cut short');
    expect(screen.getByText('Marking is a note to yourself; the files are never deleted.')).toBeInTheDocument();
  });

  // From a basis of 0 the row never wrapped, and large text on a phone broke after every letter.
  it('gives the words a width of their own, so that the button goes under them where both do not fit', () => {
    render(panel(cut, { takes }));
    const words = screen.getByText('Take 1').parentElement!;
    expect(words).not.toHaveClass('flex-1');
    expect(words.className).toMatch(/(^| )basis-/);
    expect(words).toHaveClass('min-w-0', 'grow', 'wrap-anywhere');
    expect(line('Take 1')).toHaveClass('flex-wrap');
  });

  it('makes every button and link 44 px high on a phone', () => {
    const { container } = render(panel(cut, { takes }));
    expect(container.firstElementChild).toHaveClass('max-sm:[&_button]:min-h-11', 'max-sm:[&_a]:min-h-11');
  });

  // opacity on the row took Keep, the one way to undo a discard, to 2.7:1.
  it('marks one as discarded, and strikes out its words but not its Keep button', () => {
    const onDiscardTake = vi.fn();
    render(panel(cut, { takes, onDiscardTake }));
    const keep = within(line('Take 2')).getByRole('button', { name: 'Keep' });
    expect(keep.closest('.line-through')).toBeNull();
    expect(screen.getByText('Take 2').closest('.line-through')).not.toBeNull();
    expect(screen.getByText('Take 1').closest('.line-through')).toBeNull();
    fireEvent.click(within(line('Take 1')).getByRole('button', { name: 'Mark discarded' }));
    expect(onDiscardTake).toHaveBeenCalledWith(1);
  });
});
