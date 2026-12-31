import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, within } from '@testing-library/react';
import { RoomView } from '@/components/RoomView';
import { CallStage } from '@/components/CallStage';
import { Icon, type IconName } from '@/components/Icon';
import { clearHostToken, storeHostToken } from '@/lib/host-token';
import { fakeBoard } from './board-fakes';
import { axe } from './helpers/axe';
import { AT_1405, AT_1420, baseProps, guestFile, moreRow, pressMore, remoteMsg, takeEntry } from './helpers/call-stage';
import { notice, notices } from './helpers/notices';

/**
 * RoomView's screens for states that are slow to reach through the real hook
 * (a finished take, a present-only device, a connection in trouble). The hook
 * is replaced by a fixed state.
 */

let state: Record<string, unknown>;
let hook: Record<string, unknown>;

vi.mock('@/hooks/useRoom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useRoom')>()),
  useRoom: () => ({ state, join: vi.fn(), leave: vi.fn(), setMic: vi.fn(), setCam: vi.fn(), ...hook }),
}));

const empty = Object.assign(new EventTarget(), { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] }) as unknown as MediaStream;

/** True when closing or reloading the tab would ask "Leave site?" first. */
function unloadAsks(): boolean {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
}

const IN_BROWSER =
  'Your backup copies are in this browser, which can delete them. Download them now, or soon from the lobby of a normal room link.';

const ONLY_HERE = 'Download these before you close this tab — they exist only here.';

/** Every button and link of the screen in order, with its look. */
const choices = () =>
  [...document.querySelectorAll('main button, main a')].map((el) => {
    const look = el.classList.contains('bg-primary') ? 'primary' : el.classList.contains('underline') ? 'link' : 'ghost';
    return `${look}: ${el.textContent}`;
  });

/** True when the mark over the heading is this icon. */
function showsIcon(name: IconName): boolean {
  const { container, unmount } = render(<Icon name={name} />);
  const drawing = container.querySelector('svg')!.innerHTML;
  unmount();
  return document.querySelector('main svg')?.innerHTML === drawing;
}

beforeEach(() => {
  hook = {};
  state = {
    phase: 'left',
    role: 'host',
    companion: false,
    localStream: null,
    localName: 'Ana',
    connectionWarning: null,
    links: {},
    syncReportUrl: null,
    chaptersUrl: null,
    backupBlobUrl: null,
    wavBackupBlobUrl: null,
    backupBytes: null,
    wavBackupBytes: null,
    takes: [],
    diskFullTakes: [],
    sidecarFiles: null,
    lastTakeBackups: [],
    earlierTakeBackups: [],
    backupTransfers: [],
    backupUnsent: false,
    recordedHere: false,
  };
});

describe('left', () => {
  it('offers the finished take’s files, which exist only in this tab', () => {
    Object.assign(state, { syncReportUrl: 'blob:sync', backupBlobUrl: 'blob:backup', heldInTab: true });
    render(<RoomView slug="abc-defg-hij" />);

    expect(screen.getByRole('heading', { name: 'Download your files before you close this tab' })).toBeInTheDocument();
    expect(screen.getByText('They exist only here.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'sync.json' })).toHaveAttribute('href', 'blob:sync');
    expect(screen.getByRole('link', { name: 'sync.json' })).toHaveAttribute('download', 'openmeet-abc-defg-hij-sync.json');
    expect(screen.getByRole('link', { name: 'Download recording' })).toHaveAttribute(
      'download',
      'openmeet-abc-defg-hij-backup-ana.mp4'
    );
    expect(screen.queryByRole('link', { name: 'chapters.txt' })).not.toBeInTheDocument();
    expect(screen.queryByText(/You can close this tab/)).not.toBeInTheDocument();
  });

  // The take is in the folder, so a copy that goes with the tab is only a second one.
  it.each([
    ['in the browser too', false],
    ['only in this tab', true],
  ])('tells a host after a good save that it is saved, over the copies, one of them %s', (_what, tabOnly) => {
    Object.assign(state, {
      takes: [takeEntry({ take: 1 })],
      sidecarFiles: { sync: 'sync.json', chapters: null },
      backupBlobUrl: 'blob:backup',
      backupBytes: 4_000_000,
      heldInTab: false,
      lastTakeBackups: [guestFile({ url: 'blob:s1', tabOnly, notArrived: false })],
    });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Your recording is saved' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/exist only/);
    expect(screen.getByRole('link', { name: 'Download recording (4 MB)' })).toHaveAttribute('href', 'blob:backup');
  });

  // Rejoin reloads the page, which would drop those in-memory links.
  it('asks before the page unloads while a file of the last take lives only in this tab', () => {
    Object.assign(state, { syncReportUrl: 'blob:sync', heldInTab: true });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(true);
  });

  it('does not ask when nothing is held, the sidecars having been saved on disk', () => {
    Object.assign(state, { syncReportUrl: 'blob:sync', sidecarFiles: { sync: 'sync.json', chapters: null }, heldInTab: false });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(false);
  });

  // A guest's backups are listed in the lobby of the room link for as long as the browser keeps them.
  it('tells a guest whose recording arrived by the host’s name, once the host is gone, and does not hold the page', () => {
    const maya = { peerId: 'p-maya', ordinal: 1, role: 'host', name: 'Maya Chen', stream: null };
    Object.assign(state, inCall, { phase: 'done', remotePeers: [maya], recordedHere: true, backupBlobUrl: 'blob:backup' });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    Object.assign(state, { phase: 'left', remotePeers: [] });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Your recording reached Maya' })).toHaveFocus();
    expect(document.body.textContent).toContain('A safety copy stays in this browser. You need it only if Maya asks.');
    expect(screen.getByRole('link', { name: 'Download recording' }).className).toMatch(/(^|\s)underline(\s|$)/);
    expect(unloadAsks()).toBe(false);
  });

  it('holds a guest’s page too while its memory-only backup did not all reach the host', () => {
    Object.assign(state, { role: 'guest', backupBlobUrl: 'blob:backup', heldInTab: true, backupUnsent: true, recordedHere: true });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(true);
  });

  it('names them for the room, the last take and the person, like the links in the call', () => {
    Object.assign(state, {
      syncReportUrl: 'blob:sync',
      chaptersUrl: 'blob:chapters',
      wavBackupBlobUrl: 'blob:wav',
      localName: 'Ana María',
      takes: [takeEntry({ take: 1 }), takeEntry()],
    });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('link', { name: 'sync.json' })).toHaveAttribute(
      'download',
      'openmeet-abc-defg-hij-take2-sync.json'
    );
    expect(screen.getByRole('link', { name: 'chapters.txt' })).toHaveAttribute(
      'download',
      'openmeet-abc-defg-hij-take2-chapters.txt'
    );
    expect(screen.getByRole('link', { name: 'Download studio audio' })).toHaveAttribute(
      'download',
      'openmeet-abc-defg-hij-take2-backup-ana-maría.wav'
    );
  });

  it('names the sync file and the chapters for the take they belong to, when a later one failed', () => {
    Object.assign(state, {
      role: 'host',
      syncReportUrl: 'blob:sync',
      chaptersUrl: 'blob:chapters',
      reportTake: 1,
      backupBlobUrl: 'blob:backup',
      takes: [takeEntry({ take: 1 }), takeEntry({ take: 2, verdict: 'failed', files: 0 })],
    });
    render(<RoomView slug="abc-defg-hij" />);
    const names = [...document.querySelectorAll('a[download]')].map((a) => a.getAttribute('download'));
    expect(names).toEqual(expect.arrayContaining(['openmeet-abc-defg-hij-take1-sync.json', 'openmeet-abc-defg-hij-take1-chapters.txt']));
    expect(names.filter((n) => n!.includes('-backup-')).every((n) => n!.includes('-take2-'))).toBe(true);
  });

  it('falls back to the role when the name has nothing usable', () => {
    Object.assign(state, { role: 'guest', backupBlobUrl: 'blob:backup', localName: '😀' });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('link', { name: 'Download recording' })).toHaveAttribute(
      'download',
      'openmeet-abc-defg-hij-backup-guest.mp4'
    );
  });

  it('gives a guest, who is not told the take number, names without one', () => {
    Object.assign(state, { role: 'guest', backupBlobUrl: 'blob:backup', localName: 'Sam Lee' });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('link', { name: 'Download recording' })).toHaveAttribute(
      'download',
      'openmeet-abc-defg-hij-backup-sam-lee.mp4'
    );
  });
});

describe('removed', () => {
  it('offers the backups this tab holds, named for the room and the person', async () => {
    Object.assign(state, {
      phase: 'removed',
      role: 'guest',
      localName: 'Sam Lee',
      backupBlobUrl: 'blob:backup',
      wavBackupBlobUrl: 'blob:wav',
      // Left over from the call screen; none of it belongs on this one.
      peerRecording: true,
      connectionWarning: 'Connection unstable — reconnecting…',
    });
    render(<RoomView slug="abc-defg-hij" />);

    expect(screen.getByRole('heading', { name: 'The host removed you from this call' })).toBeInTheDocument();
    expect(screen.getByText('This tab can’t rejoin until the call has ended.')).toBeInTheDocument();
    expect(screen.getByText(IN_BROWSER)).toBeInTheDocument();
    const mp4 = screen.getByRole('link', { name: 'Download my copy' });
    expect(mp4).toHaveAttribute('href', 'blob:backup');
    expect(mp4).toHaveAttribute('download', 'openmeet-abc-defg-hij-backup-sam-lee.mp4');
    expect(mp4).toHaveClass('min-h-12', 'bg-primary', 'text-primary-fg');
    const wav = screen.getByRole('link', { name: 'Download your WAV backup' });
    expect(wav).toHaveAttribute('href', 'blob:wav');
    expect(wav).toHaveAttribute('download', 'openmeet-abc-defg-hij-backup-sam-lee.wav');
    expect(wav.className).toMatch(/(^|\s)min-h-11(\s|$)/);
    expect(choices()).toEqual([
      'primary: Download my copy',
      'ghost: Back to home',
      'link: Download your WAV backup',
      'link: Back to the lobby',
    ]);
    expect(document.body.textContent).not.toMatch(/Recording|reconnecting|Can’t connect/);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('offers only the copy there is', async () => {
    Object.assign(state, { phase: 'removed', role: 'guest', backupBlobUrl: 'blob:backup' });
    render(<RoomView slug="abc-defg-hij" />);
    expect(choices()).toEqual(['primary: Download my copy', 'ghost: Back to home', 'link: Back to the lobby']);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  // Without the word to the page, "Leave site?" goes on asking about a file that was saved.
  it('tells the page that my copy was downloaded', async () => {
    hook.markBackupDownloaded = vi.fn();
    Object.assign(state, { phase: 'removed', role: 'guest', backupBlobUrl: 'blob:backup', wavBackupBlobUrl: 'blob:wav' });
    render(<RoomView slug="abc-defg-hij" />);
    const link = screen.getByRole('link', { name: 'Download my copy' });
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(vi.mocked(hook.markBackupDownloaded as () => void).mock.calls).toEqual([['blob:backup']]);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('says that sending failed, without what the browser said of it, along with the download links', async () => {
    Object.assign(state, {
      phase: 'removed',
      role: 'guest',
      localName: 'Sam Lee',
      backupBlobUrl: 'blob:backup',
      recordingError: 'Sending your recording didn’t finish (disk full).',
      recordingReason: 'send-failed',
    });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'The host removed you from this call' })).toBeInTheDocument();
    expect(screen.getByText('Part of your recording may not have reached the host.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('disk full');
    expect(screen.getByRole('link', { name: 'Download my copy' })).toHaveAttribute('href', 'blob:backup');
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('ends the line about a recording with one full stop', () => {
    const recordingError = 'Local storage is unavailable — backup lives in memory only.';
    Object.assign(state, { phase: 'removed', role: 'guest', backupBlobUrl: 'blob:backup', recordingError, recordingReason: 'no-crash-copy' });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText(recordingError)).toBeInTheDocument();
  });

  it('with no backup in this tab, draws no link and says where one would be', async () => {
    Object.assign(state, { phase: 'removed', role: 'guest' });
    render(<RoomView slug="abc-defg-hij" />);
    expect(
      screen.getByText('If you were being recorded, your safety copy stays in this browser. The lobby lists it.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/download them now/)).toBeNull();
    expect(choices()).toEqual(['primary: Back to the lobby', 'link: Back to home']);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('tells a present-only device that the lobby of the normal link lists a backup of its screen', () => {
    Object.assign(state, { phase: 'removed', role: 'guest', companion: true });
    render(<RoomView slug="abc-defg-hij" />);
    expect(document.body.textContent).toContain(
      'If your screen was recorded, its backup may be in this browser. The normal room link’s lobby lists it.'
    );
    expect(document.body.textContent).not.toContain('If you were being recorded');
  });
});

it('offers a host who left the backup of a shared screen, under the number of its take', () => {
  Object.assign(state, {
    phase: 'left',
    role: 'host',
    localName: 'Ana',
    takes: [takeEntry({ take: 1 }), takeEntry()],
    lastTakeBackups: [guestFile({ url: 'blob:s1', tabOnly: false, notArrived: false })],
  });
  render(<RoomView slug="abc-defg-hij" />);
  const link = screen.getByRole('link', { name: 'Backup shared screen' });
  expect(link).toHaveAttribute('href', 'blob:s1');
  expect(link).toHaveAttribute('download', 'openmeet-abc-defg-hij-take2-backup-screen-ana.mp4');
});

/** The label, the address and the file name of every download link on the page. */
const downloads = () =>
  [...document.querySelectorAll('a[download]')].map((a) => [
    a.textContent,
    a.getAttribute('href'),
    a.getAttribute('download'),
  ]);

describe('a guest’s other backups after the call', () => {
  const IN_TAB = 'Your recording is only in this tab. Download it before you close it.';
  const unsent = { backupUnsent: true, recordedHere: true };
  const files = {
    ...unsent,
    role: 'guest',
    localName: 'Sam Lee',
    backupBlobUrl: 'blob:backup',
    wavBackupBlobUrl: 'blob:wav',
    lastTakeBackups: [
      guestFile({ url: 'blob:backup', kind: 'camera', tabOnly: false }),
      guestFile({ url: 'blob:wav', kind: 'wav', tabOnly: false }),
      guestFile({ url: 'blob:s1', startedAtMs: AT_1420 }),
      guestFile({ url: 'blob:s2', startedAtMs: AT_1420 }),
    ],
    earlierTakeBackups: [
      guestFile({ url: 'blob:ec', kind: 'camera' }),
      guestFile({ url: 'blob:ew', kind: 'wav' }),
      guestFile({ url: 'blob:es' }),
    ],
  };

  it.each([
    [
      'left',
      [
        ['Download recording', 'blob:backup', 'openmeet-abc-defg-hij-backup-sam-lee.mp4'],
        ['Download studio audio', 'blob:wav', 'openmeet-abc-defg-hij-backup-sam-lee.wav'],
        ['Backup shared screen', 'blob:s1', 'openmeet-abc-defg-hij-backup-screen-sam-lee.mp4'],
        ['Backup shared screen (2)', 'blob:s2', 'openmeet-abc-defg-hij-backup-screen-sam-lee-2.mp4'],
        ['Backup video of the earlier take', 'blob:ec', 'openmeet-abc-defg-hij-backup-sam-lee-1405.mp4'],
        ['Backup audio (WAV) of the earlier take', 'blob:ew', 'openmeet-abc-defg-hij-backup-sam-lee-1405.wav'],
        ['Backup shared screen of the earlier take', 'blob:es', 'openmeet-abc-defg-hij-backup-screen-sam-lee-1405.mp4'],
      ],
    ],
    [
      'removed',
      [
        ['Download my copy', 'blob:backup', 'openmeet-abc-defg-hij-backup-sam-lee.mp4'],
        ['Download your WAV backup', 'blob:wav', 'openmeet-abc-defg-hij-backup-sam-lee.wav'],
        ['Download your screen backup', 'blob:s1', 'openmeet-abc-defg-hij-backup-screen-sam-lee.mp4'],
        ['Download your screen backup (2)', 'blob:s2', 'openmeet-abc-defg-hij-backup-screen-sam-lee-2.mp4'],
        ['Download your backup of the earlier take', 'blob:ec', 'openmeet-abc-defg-hij-backup-sam-lee-1405.mp4'],
        ['Download your WAV backup of the earlier take', 'blob:ew', 'openmeet-abc-defg-hij-backup-sam-lee-1405.wav'],
        ['Download your screen backup of the earlier take', 'blob:es', 'openmeet-abc-defg-hij-backup-screen-sam-lee-1405.mp4'],
      ],
    ],
  ])('are offered on the %s screen, each under its own label', async (phase, expected) => {
    Object.assign(state, files, { phase });
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    expect(downloads()).toEqual(expected);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['left', IN_TAB],
    ['removed', ONLY_HERE],
  ])('say on the %s screen that a file is only in this tab, also after it was downloaded', (phase, words) => {
    hook.markBackupDownloaded = vi.fn();
    Object.assign(state, unsent, { phase, role: 'guest', heldInTab: false, earlierTakeBackups: [guestFile({ kind: 'camera' })] });
    render(<RoomView slug="abc-defg-hij" />);
    expect(document.body.textContent).toContain(words);
    const link = document.querySelector('a[download]')!;
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(hook.markBackupDownloaded).toHaveBeenCalledWith('blob:screen');
    expect(document.body.textContent).toContain(words);
  });

  it.each([
    ['left', IN_TAB],
    ['removed', ONLY_HERE],
  ])('say that this tab’s copy is the only one for a file of the last take too, on the %s screen', (phase, words) => {
    // The camera is drawn from its own link, so only the list says that it is nowhere else.
    Object.assign(state, unsent, {
      phase,
      role: 'guest',
      heldInTab: false,
      backupBlobUrl: 'blob:backup',
      lastTakeBackups: [guestFile({ url: 'blob:backup', kind: 'camera' })],
    });
    render(<RoomView slug="abc-defg-hij" />);
    expect(document.body.textContent).toContain(words);
  });

  it('leave out an earlier one that the host saved, and the warning with it', () => {
    const id = 'openmeet-backup-1700000000000-abc-defg-hij.mp4';
    Object.assign(state, {
      role: 'guest',
      backupBlobUrl: 'blob:backup',
      earlierTakeBackups: [guestFile({ url: 'blob:ec', kind: 'camera', transferId: id })],
      backupTransfers: [{ id, kind: 'camera', size: 1, status: 'saved', percent: 100 }],
    });
    render(<RoomView slug="abc-defg-hij" />);
    expect(downloads().map(([label]) => label)).toEqual(['Download recording']);
    expect(document.body.textContent).not.toContain('only in this tab');
  });

  it('are drawn once each, also when two of them have the same file name', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      Object.assign(state, {
        role: 'guest',
        earlierTakeBackups: [
          guestFile({ url: 'blob:a', kind: 'camera', startedAtMs: AT_1405 }),
          guestFile({ url: 'blob:b', kind: 'camera', startedAtMs: AT_1405 + 20_000 }),
        ],
      });
      render(<RoomView slug="abc-defg-hij" />);
      expect(downloads().map(([, href]) => href)).toEqual(['blob:a', 'blob:b']);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });
});

describe.each([
  ['not-found', null],
  ['full', null],
  ['replaced', null],
  ['refused', 'locked'],
  ['refused', 'passcode'],
])('the files this tab holds, on the %s screen (%s)', (phase, refusal) => {
  const MAYBE_ONLY_HERE = 'Some of these files may exist only in this tab. Download them before you leave.';
  const YOU_CAN = 'You can download these before you leave.';
  const open = (over: Record<string, unknown>) => {
    Object.assign(state, { phase, refusal, role: 'guest', localName: 'Sam Lee', heldInTab: false }, over);
    return render(<RoomView slug="abc-defg-hij" />);
  };
  const said = () => [MAYBE_ONLY_HERE, YOU_CAN, IN_BROWSER].filter((line) => document.body.textContent!.includes(line));

  it('are offered, with a warning while one of them may be nowhere else', async () => {
    const { container } = open({ backupBlobUrl: 'blob:backup', heldInTab: true });
    expect(said()).toEqual([MAYBE_ONLY_HERE]);
    expect(downloads()).toEqual([['Backup video', 'blob:backup', 'openmeet-abc-defg-hij-backup-sam-lee.mp4']]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['a guest', 'guest', IN_BROWSER],
    ['a page that was given no role', null, IN_BROWSER],
    ['a producer', 'producer', IN_BROWSER],
    ['the host', 'host', YOU_CAN],
  ])('are offered to %s in other words when none is only here', (_who, role, line) => {
    const file = guestFile({ url: 'blob:backup', kind: 'camera', tabOnly: false });
    open({ role, backupBlobUrl: 'blob:backup', lastTakeBackups: [file] });
    expect(said()).toEqual([line]);
    expect(downloads()).toHaveLength(1);
  });

  it('include shared screens and earlier takes, and a press is told to the page', () => {
    hook.markBackupDownloaded = vi.fn();
    open({
      lastTakeBackups: [guestFile({ url: 'blob:s1' })],
      earlierTakeBackups: [guestFile({ url: 'blob:s0', startedAtMs: AT_1405 - 60_000 })],
    });
    expect(said()).toEqual([MAYBE_ONLY_HERE]);
    expect(downloads().map(([label]) => label)).toEqual([
      'Backup shared screen',
      'Backup shared screen of the earlier take',
    ]);
    const link = document.querySelector('a[download]')!;
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(hook.markBackupDownloaded).toHaveBeenCalledWith('blob:s1');
  });

  it('are not spoken of when there are none', () => {
    open({ heldInTab: true });
    expect(said()).toEqual([]);
    expect(downloads()).toEqual([]);
  });
});

describe('a closed door', () => {
  const LINK = `${location.origin}/r/abc-defg-hij/`;
  const cases: [string, string | null, IconName, string, string, string][] = [
    ['refused', 'refused', 'person_off', 'The host didn’t let you in', 'You asked to join as Sam Lee.', `Hi, I’m Sam Lee at the door of ${LINK}. Could you let me in?`],
    ['refused', 'locked', 'lock', 'This room is locked', 'The host isn’t letting anyone new in right now. Ask them to unlock it, then try again.', `Hi, I’m Sam Lee. ${LINK} is locked. Could you unlock it so I can join?`],
    ['refused', 'busy', 'hourglass_empty', 'Too many people are waiting', 'The room’s waiting list is full. Try again in a minute.', `Hi, I’m Sam Lee at the door of ${LINK}. Could you let me in?`],
    ['refused', null, 'error', 'You can’t join this room right now', 'Ask the host, then try again.', `Hi, I’m Sam Lee at the door of ${LINK}. Could you let me in?`],
    ['full', null, 'people', 'The room is full right now', 'Ask the host to make space, then try again.', `Hi, I’m Sam Lee. ${LINK} is full. Could you make space so I can join?`],
  ];
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
    window.history.replaceState({}, '', '/');
  });

  it.each(cases)('%s (%s): the reason, and a message for the host that never holds the query', async (phase, refusal, icon, title, text, message) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    window.history.replaceState({}, '', '/r/abc-defg-hij/?producer=1');
    Object.assign(state, { phase, refusal, role: null, localName: 'Sam Lee' });
    const { container } = render(<RoomView slug="abc-defg-hij" />);

    expect(screen.getByRole('heading', { level: 1, name: title })).toHaveFocus();
    expect(screen.getByRole('main')).toHaveTextContent(text);
    expect(showsIcon(icon)).toBe(true);
    expect(choices()).toEqual(['primary: Copy a message for the host', 'ghost: Try again', 'link: Leave']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy a message for the host' }));
    });
    expect(writeText.mock.calls).toEqual([[message]]);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    // The first words stay in the row, unseen and unsaid, so neither button moves under the finger.
    expect(screen.getByText('Copy a message for the host').closest('[aria-hidden="true"]')).toHaveClass('invisible');
    expect(screen.queryByRole('button', { name: 'Copy a message for the host' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says of a broken link what may be wrong with it, with one way on', async () => {
    Object.assign(state, { phase: 'not-found', role: null });
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'This room link doesn’t work' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'It may have expired after 30 days without use, or part of the link is missing. Check you copied the whole link, or ask for a new one.'
      )
    ).toBeInTheDocument();
    expect(showsIcon('link_off')).toBe(true);
    expect(choices()).toEqual(['primary: Go to openMeet']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('leaving at the door', () => {
  const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
  afterEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('says so to a guest who never got into the call, and offers to join again', async () => {
    Object.assign(state, { phase: 'waiting', role: null, door: 'waiting', localStream: empty });
    const { container, rerender } = render(<RoomView slug="abc-defg-hij" />);
    Object.assign(state, { phase: 'left', localStream: null });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(heading()).toBe('You left the waiting room');
    expect(screen.getByText('Your camera and microphone are off.')).toBeInTheDocument();
    expect(showsIcon('meeting_room')).toBe(true);
    expect(choices()).toEqual(['primary: Join again', 'ghost: Back to home']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['a producer', { role: 'producer' }, ''],
    ['a producer link at the door, which has no role yet', { role: null, door: 'waiting' }, '?producer=1'],
    ['a present-only device', { role: 'guest', companion: true }, '?present=1'],
  ])('says nothing of a camera or a microphone to %s', async (_who, over, search) => {
    window.history.replaceState({}, '', `/r/abc-defg-hij/${search}`);
    Object.assign(state, over);
    render(<RoomView slug="abc-defg-hij" />);
    expect(heading()).toBe('You left the waiting room');
    expect(screen.getByText('You can close this tab.')).toBeInTheDocument();
    expect(screen.queryByText(/camera and microphone/)).toBeNull();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('keeps the words of the call for a host the room had not seated yet', async () => {
    storeHostToken('abc-defg-hij', 'host-token');
    Object.assign(state, { role: null, door: null });
    render(<RoomView slug="abc-defg-hij" />);
    expect(heading()).toBe('You left the call');
    expect(choices()).toEqual(['primary: Back to home', 'ghost: Rejoin']);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it.each(['in-call', 'recording', 'finalizing', 'done'])('keeps the words of the call for a guest who was at %s', async (phase) => {
    Object.assign(state, inCall, { phase });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    Object.assign(state, { phase: 'left' });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(heading()).toBe('You left the call');
    expect(screen.getByText('Your camera and microphone are off. You can close this tab.')).toBeInTheDocument();
    expect(choices()).toEqual(['primary: Back to home', 'ghost: Rejoin']);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  // Join again reloads the page, which drops a file that is only in this tab.
  it.each([
    ['was recorded before the call connected', ['connecting', 'finalizing', 'done']],
    ['was never seen recording', ['connecting']],
  ])('never offers to join again to a guest whose tab holds a file: one who %s', async (_what, phases) => {
    Object.assign(state, inCall, { phase: 'connecting', localStream: empty, heldInTab: true, backupUnsent: true, recordedHere: true });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    for (const phase of [...phases, 'left']) {
      Object.assign(state, { phase, backupBlobUrl: phase === 'connecting' ? null : 'blob:backup' });
      rerender(<RoomView slug="abc-defg-hij" />);
    }
    expect(heading()).toBe('Part of your recording may not have reached the host');
    expect(screen.getByText('Your recording is only in this tab. Download it before you close it.')).toBeInTheDocument();
    expect(downloads().map(([label, href]) => [label, href])).toEqual([['Download recording', 'blob:backup']]);
    expect(screen.queryByRole('button', { name: 'Join again' })).toBeNull();
    expect(await axe(document.body)).toHaveNoViolations();
  });
});

describe('a call that somebody else ended', () => {
  const said = () => [...screen.getByRole('alert').children].map((p) => p.textContent);
  const LAST = 'Using this tab instead disconnects the other one. If it’s recording, press End & save there first.';

  // The heading takes the focus and is read already: inside the alert it would be read twice.
  it.each<[string, IconName, string, string[], string[]]>([
    ['removed', 'person_remove', 'The host removed you from this call',
      ['This tab can’t rejoin until the call has ended.', 'If you were being recorded, your safety copy stays in this browser. The lobby lists it.'],
      ['primary: Back to the lobby', 'link: Back to home']],
    ['replaced', 'tab', 'This call is open in another tab or device',
      ['You can close this tab.', LAST],
      ['primary: Back to home', 'ghost: Use this tab instead']],
    ['error', 'cloud_off', 'Can’t reach openMeet',
      ['Check your connection. If it’s working, openMeet may be down for a moment.'],
      ['primary: Try again']],
  ])('%s: reads its paragraphs out, and not the heading', async (phase, icon, title, words, buttons) => {
    Object.assign(state, { phase, role: 'guest', error: 'socket closed (1006)' });
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    const heading = screen.getByRole('heading', { level: 1, name: title });
    expect(heading).toHaveFocus();
    expect(screen.getByRole('alert')).not.toContainElement(heading);
    expect(said()).toEqual(words);
    expect(showsIcon(icon)).toBe(true);
    expect(choices()).toEqual(buttons);
    expect(screen.queryByText(/socket closed/)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('another tab: never says to close a tab that holds a file', async () => {
    Object.assign(state, { phase: 'replaced', role: 'guest', backupBlobUrl: 'blob:backup', heldInTab: true });
    render(<RoomView slug="abc-defg-hij" />);
    expect(said()).toEqual(['Some of these files may exist only in this tab. Download them before you leave.', LAST]);
    expect(downloads().map(([label]) => label)).toEqual(['Backup video']);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('removed: keeps the line about a recording that did not finish', async () => {
    Object.assign(state, {
      phase: 'removed',
      role: 'guest',
      recordingError: 'Sending your recording didn’t finish (disk full).',
      recordingReason: 'send-failed',
    });
    render(<RoomView slug="abc-defg-hij" />);
    expect(said()).toContain('Part of your recording may not have reached the host.');
    expect(await axe(document.body)).toHaveNoViolations();
  });
});

describe('present-only device', () => {
  it('waiting: confirms its screen is being presented', () => {
    Object.assign(state, { phase: 'waiting', role: 'guest', companion: true, screenSharing: true, localStream: empty });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText(/You’re presenting from this device/)).toBeInTheDocument();
  });

  it('waiting: stops saying so once the device stopped sharing', () => {
    Object.assign(state, { phase: 'waiting', role: 'guest', companion: true, screenSharing: false, localStream: empty });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByText(/You’re presenting from this device/)).not.toBeInTheDocument();
  });

  it('connecting: a connection warning takes precedence over the presenting note', async () => {
    Object.assign(state, {
      phase: 'connecting',
      role: 'guest',
      companion: true,
      screenSharing: true,
      localStream: empty,
      connectionWarning: 'Connection lost — retrying…',
    });
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Connecting to abc-defg-hij…' })).toBeInTheDocument();
    expect(screen.getByText('Still trying. This is taking longer than usual.')).toBeInTheDocument();
    expect(screen.queryByText('Connection lost — retrying…')).not.toBeInTheDocument();
    expect(screen.queryByText(/You’re presenting from this device/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('connecting: confirms its screen is being presented while nothing is wrong', async () => {
    Object.assign(state, { phase: 'connecting', role: 'guest', companion: true, screenSharing: true, localStream: empty });
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText(/You’re presenting from this device/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('a guest who cannot be connected', () => {
  it('reads, during a take, that the page is still trying, under the REC badge', async () => {
    Object.assign(state, {
      phase: 'connecting',
      role: 'guest',
      localStream: empty,
      peerRecording: true,
      connectionWarning: 'Connection lost — retrying…',
    });
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Connecting to abc-defg-hij…' })).toBeInTheDocument();
    expect(screen.getByText('Still trying. This is taking longer than usual.')).toBeInTheDocument();
    expect(within(screen.getByRole('banner')).getByText('REC')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('is told what often helps, with the reason in closed details, a way to try again and a way out', async () => {
    const reason = 'Can’t connect to the other person. A firewall may be blocking the call.';
    Object.assign(state, { phase: 'error', connectFailed: true, error: reason, role: 'guest', localStream: empty });
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'We couldn’t connect you to the call' })).toHaveFocus();
    expect(screen.getByText(/This often happens on work or school Wi-Fi\./)).toHaveTextContent(
      'This often happens on work or school Wi-Fi. Try a phone hotspot or another network.'
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Leave' })).toHaveAttribute('href', '/');
    const details = screen.getByText(reason).closest('details');
    expect(details).not.toHaveAttribute('open');
    expect(within(details!).getByText('Details')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('guest waiting with an offered backup', () => {
  const offered = [
    { id: 'backup_asha_camera_20231114T221320000Z.mp4', kind: 'camera', size: 1, status: 'offered', percent: 0, from: 'Asha' },
  ];

  it('says the backup is offered as soon as the host joins', () => {
    Object.assign(state, { phase: 'waiting', role: 'guest', localStream: empty, backupTransfers: offered });
    render(<RoomView slug="abc-defg-hij" />);
    expect(
      screen.getByText('Your backup is offered to the host as soon as they join. Keep this tab open.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/You’ll join as soon as they arrive/)).toBeNull();
  });

  it('keeps the usual waiting copy without an offered backup', () => {
    Object.assign(state, { phase: 'waiting', role: 'guest', localStream: empty, backupTransfers: [] });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('You’ll join as soon as they arrive. Keep this tab open.')).toBeInTheDocument();
    expect(screen.queryByText(/Your backup is offered/)).toBeNull();
  });

  it('keeps it off the host, whose own device holds no guest backup', () => {
    Object.assign(state, { phase: 'waiting', role: 'host', localStream: empty, backupTransfers: offered });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByText(/Your backup is offered/)).toBeNull();
    expect(screen.getByText('They appear here as soon as they join.')).toBeInTheDocument();
  });

  it('keeps the note off the connecting screen', () => {
    Object.assign(state, { phase: 'connecting', role: 'guest', localStream: empty, backupTransfers: offered });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('Joining the call. This usually takes a few seconds.')).toBeInTheDocument();
    expect(screen.queryByText(/Your backup is offered/)).toBeNull();
  });

  it('leaves the presenting note in front of it', () => {
    Object.assign(state, {
      phase: 'waiting',
      role: 'guest',
      companion: true,
      screenSharing: true,
      localStream: empty,
      backupTransfers: offered,
    });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText(/You’re presenting from this device/)).toBeInTheDocument();
    expect(screen.queryByText(/Your backup is offered/)).toBeNull();
  });
});

describe('recording', () => {
  it('hands the call the room’s load reading', async () => {
    Object.assign(state, {
      phase: 'recording',
      role: 'host',
      peerRecording: true,
      remoteStream: null,
      remotePeers: [],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: false,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      drained: true,
      sidecarFiles: null,
    });
    let lost = 0;
    hook.readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
    vi.useFakeTimers();
    try {
      const { rerender } = render(<RoomView slug="abc-defg-hij" />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000);
      });
      rerender(<RoomView slug="abc-defg-hij" />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
      expect(
        screen.getByText(
          'This device is struggling'
        )
      ).toBeInTheDocument();
      rerender(<RoomView slug="abc-defg-hij" />);
      expect(
        screen.getByText(
          'This device is struggling'
        )
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // The arrow lives in CallStage; the send it triggers is the hook's, so this
  // is the wiring between them.
  it('sets who is recorded through the hook', () => {
    Object.assign(state, {
      phase: 'in-call',
      role: 'host',
      peerRecording: false,
      notRecorded: false,
      remoteStream: new EventTarget() as MediaStream,
      remotePeers: [{ peerId: 'p-carol', name: 'Carol', stream: null, role: 'guest' }],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: false,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      drained: true,
      sidecarFiles: null,
    });
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('showDirectoryPicker', () => {});
    hook.setPeerRecorded = vi.fn();
    try {
      render(<RoomView slug="abc-defg-hij" />);

      fireEvent.click(screen.getByRole('button', { name: 'Choose who is recorded' }));
      fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Carol' }));

      expect(hook.setPeerRecorded).toHaveBeenCalledWith('p-carol', false);
    } finally {
      Reflect.deleteProperty(globalThis, 'MediaRecorder');
      Reflect.deleteProperty(globalThis, 'showDirectoryPicker');
    }
  });

  // The panel lives in CallStage, but the reading is the hook's: this is the
  // wiring between them, so a broken pass-through leaves the panel unmounted.
  it('hands the call the room’s track readings', () => {
    Object.assign(state, {
      phase: 'recording',
      role: 'host',
      peerRecording: true,
      remoteStream: null,
      remotePeers: [],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: false,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      drained: true,
    });
    const stalled = [{ key: 'own:camera', track: 'camera', bytes: 1 }];
    hook.readTrackHealth = () => stalled;
    const trouble = (hook.markTakeTrouble = vi.fn());
    vi.useFakeTimers();
    try {
      render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByTestId('track-health')).toBeInTheDocument();
      expect(trouble).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(17_000));
      expect(trouble).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('hands the call what the recorder knows of this person’s own share', () => {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    Object.assign(state, {
      phase: 'recording',
      role: 'guest',
      peerRecording: true,
      remoteStream: null,
      remotePeers: [{ peerId: 'p-maya', name: 'Maya Chen', stream: null, role: 'host' }],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: true,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      drained: true,
    });
    hook.readOwnShare = () => null;
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('You’re sharing your screen')).toBeInTheDocument();
    expect(screen.queryByText(/is saved on/)).toBeNull();
    vi.unstubAllGlobals();
  });

  // Same wiring as the track panel: the flag the hook derives from the handles
  // only reaches the screen through RoomView.
  it('hands the call the unprotected flag for the status line', () => {
    Object.assign(state, {
      phase: 'recording',
      role: 'host',
      peerRecording: true,
      remoteStream: null,
      remotePeers: [],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: false,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      unprotectedRecording: true,
    });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(
      'This take isn’t protected if the browser crashes.'
    );
  });

  /** A guest who is recorded, with these parts of the hook's state. */
  const recordedGuest = (over: Record<string, unknown>) => {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    Object.assign(state, {
      phase: 'recording',
      role: 'guest',
      peerRecording: true,
      remoteStream: null,
      remotePeers: [],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: false,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      recordingReason: null,
      recordingWho: null,
      unrecordedScreens: [],
      ...over,
    });
    render(<RoomView slug="abc-defg-hij" />);
    vi.unstubAllGlobals();
    return screen.queryByRole('button', { name: 'Stop and save my recording' });
  };

  it('hands the call the reason of a problem, and whose screen share is not recorded', () => {
    const recordingError = 'The connection to the room ended. Press Stop and save my recording to keep this recording.';
    expect(recordedGuest({ recordingError, recordingReason: 'disconnected', unrecordedScreens: ['Sam'] })).not.toBeNull();
    expect(notices('alert').map((n) => n.textContent)).toEqual([
      expect.stringMatching(/^You were disconnected from the room/),
      'Sam’s screen isn’t being recordedAsk Sam to stop sharing, then share again.',
    ]);
  });

  // It counts as trouble and is said while connecting. The call goes by the link of each person.
  it('hands the call the links, and no warning about the connection', () => {
    const remotePeers = [{ peerId: 'p-maya', name: 'Maya', stream: null, role: 'host' }];
    const links = { 'p-maya': { up: false, lostAt: Date.now() } };
    expect(recordedGuest({ connectionWarning: 'Connection lost — retrying…', remotePeers, links })).toBeNull();
    expect(notices('alert')).toEqual([]);
    expect(notices('warn').map((n) => n.querySelector('.font-semibold')!.textContent)).toEqual(['Connection unstable. Reconnecting…']);
  });

  it('passes low-power mode and its switch to the call', () => {
    Object.assign(state, {
      phase: 'in-call',
      role: 'host',
      peerRecording: false,
      lowPower: true,
      remoteStream: null,
      remotePeers: [],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: false,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      drained: true,
      sidecarFiles: null,
    });
    hook.setLowPower = vi.fn();
    render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off low-power mode' }));
    expect(hook.setLowPower).toHaveBeenCalledWith(false);
  });

  it('turns low-power mode on from the call', async () => {
    Object.assign(state, {
      phase: 'recording',
      role: 'host',
      peerRecording: true,
      lowPower: false,
      remoteStream: null,
      remotePeers: [],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: false,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      drained: true,
      sidecarFiles: null,
    });
    let lost = 0;
    hook.readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
    hook.setLowPower = vi.fn();
    vi.useFakeTimers();
    try {
      render(<RoomView slug="abc-defg-hij" />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Turn on low-power mode' }));
      expect(hook.setLowPower).toHaveBeenCalledWith(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes the incoming-video switch and its state to the call', () => {
    Object.assign(state, {
      phase: 'in-call',
      role: 'guest',
      peerRecording: false,
      incomingVideoOff: true,
      remoteStream: null,
      remotePeers: [],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: false,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      drained: true,
      sidecarFiles: null,
    });
    hook.setIncomingVideoOff = vi.fn();
    render(<RoomView slug="abc-defg-hij" />);
    const item = moreRow('Stop incoming video');
    expect(item).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(item);
    expect(hook.setIncomingVideoOff).toHaveBeenCalledWith(false);
  });

  // The room moved this viewer out of the take. The status bar says so, and it
  // must not also promise that the viewer will be captured.
  it('tells a guest the host set as not recorded what is left out', async () => {
    const guest = {
      phase: 'in-call',
      role: 'guest',
      peerRecording: false,
      notRecorded: true,
      remoteStream: null,
      remotePeers: [],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: false,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      drained: true,
      sidecarFiles: null,
    };
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = { isTypeSupported: () => true };
    try {
      Object.assign(state, guest);
      const { container, unmount } = render(<RoomView slug="abc-defg-hij" />);
      expect(await axe(container)).toHaveNoViolations();
      expect(
        screen.getByText(
          'The host set you as not recorded. Your camera, microphone, screen and chat are left out.'
        )
      ).toBeInTheDocument();
      expect(screen.queryByText(/captured automatically/)).toBeNull();
      unmount();

      // The control: with the same stub, an ordinary guest IS told it will be
      // captured, so the absence above is the room's setting, not the stub.
      Object.assign(state, guest, { notRecorded: false });
      render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByText(/captured automatically/)).toBeInTheDocument();
    } finally {
      delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    }
  });
});

const inCall = {
  phase: 'in-call',
  role: 'guest',
  remoteStream: null,
  remotePeers: [],
  remoteScreenStream: null,
  localScreenStream: null,
  screenSharing: false,
  peerRecording: false,
  capabilities: {},
  finalizingGuests: [],
  messages: [],
  markers: [],
  takes: [],
  summary: null,
  recordingError: null,
};
const copy = 'Your microphone has been silent for 10 seconds';

describe('closing the tab in a call', () => {
  it.each(['host', 'guest'])('asks while a %s records', (role) => {
    Object.assign(state, inCall, { phase: 'recording', role, peerRecording: true, heldInTab: false });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(true);
  });

  it.each(['host', 'guest'])('asks while a %s saves', (role) => {
    Object.assign(state, inCall, { phase: 'finalizing', role, heldInTab: false });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(true);
  });

  it.each(['in-call', 'done'])('asks at %s while a file of the last take lives only in this tab', (phase) => {
    Object.assign(state, inCall, { phase, role: 'host', heldInTab: true });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(true);
  });

  it.each(['in-call', 'done'])('asks nothing at %s once nothing is held', (phase) => {
    Object.assign(state, inCall, { phase, role: 'host', heldInTab: false });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(false);
  });

  it('stops asking when what was held is gone', () => {
    Object.assign(state, inCall, { phase: 'done', role: 'host', heldInTab: true });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(true);

    state = { ...state, heldInTab: false };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(false);
  });
});

describe('closing the tab while a backup waits for the host', () => {
  const backup = (over: Record<string, unknown> = {}) => ({
    id: 'openmeet-backup-1700000000000-abc-defg-hij.mp4',
    kind: 'camera',
    size: 1,
    status: 'offered',
    percent: 0,
    ...over,
  });

  it('asks a guest whose backup is offered', () => {
    Object.assign(state, inCall, { heldInTab: false, backupTransfers: [backup()] });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(true);
  });

  it('asks on the waiting screen too, while the page has no role yet', () => {
    Object.assign(state, { phase: 'waiting', role: null, localStream: empty, heldInTab: false, backupTransfers: [backup()] });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(true);
  });

  it.each([
    ['is being sent', true, { status: 'active' }],
    ['waits for the connection to come back', true, { status: 'stalled' }],
    ['was saved', false, { status: 'saved' }],
    ['was turned down', false, { status: 'failed' }],
    ['is a picked file and no backup', false, { kind: 'file', id: 'file-1', name: 'notes.pdf' }],
  ])('when it %s: %s', (_what, asks, over) => {
    Object.assign(state, inCall, { heldInTab: false, backupTransfers: [backup(over)] });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(asks);
  });

  it('does not ask the host, whose list is what others offer', () => {
    Object.assign(state, inCall, { role: 'host', heldInTab: false, backupTransfers: [backup({ from: 'Asha' })] });
    render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(false);
  });

  it.each([true, false])('after Not now, with the file only in this tab: %s', (heldInTab) => {
    Object.assign(state, inCall, { heldInTab, backupTransfers: [backup()] });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(true);
    state = { ...state, backupTransfers: [backup({ status: 'failed' })] };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(unloadAsks()).toBe(heldInTab);
  });

  it('still asks after the guest sent the notice away', () => {
    Object.assign(state, inCall, { heldInTab: false, backupTransfers: [backup({ status: 'stalled', percent: 30 })] });
    render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(within(notice('warn')).getByRole('button', { name: /dismiss/i }));
    expect(notices('warn')).toEqual([]);
    expect(unloadAsks()).toBe(true);
  });
});

describe('a guest’s call screen after a take', () => {
  const bar = () => within(screen.getByTestId('status-bar'));

  it('offers what the tab holds of the last take and of an earlier one, and says that a turned-down file is only here', () => {
    const id = 'openmeet-backup-1700000000000-abc-defg-hij.mp4';
    hook.markBackupDownloaded = vi.fn();
    Object.assign(state, inCall, {
      phase: 'done',
      drained: true,
      lastTakeRecorded: true,
      lastTakeBackups: [guestFile({ url: 'blob:s1', startedAtMs: AT_1420 })],
      earlierTakeBackups: [guestFile({ url: 'blob:ec', kind: 'camera', transferId: id })],
      backupTransfers: [{ id, kind: 'camera', size: 1, status: 'failed', percent: 0 }],
    });
    render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(bar().getByRole('button', { name: /^Your recording may not have reached/ }));
    const links = within(screen.getByRole('dialog', { name: 'Your safety copy' })).getAllByRole('link');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Download your screen backup', 'blob:s1'],
      ['Download your backup of the earlier take', 'blob:ec'],
    ]);
    links.push(within(notice('alert')).getByRole('link', { name: 'Download my copy' }));
    expect(links[2]).toHaveAttribute('href', 'blob:ec');
    for (const link of links) {
      link.addEventListener('click', (e) => e.preventDefault());
      fireEvent.click(link);
    }
    expect(vi.mocked(hook.markBackupDownloaded as () => void).mock.calls).toEqual([['blob:s1'], ['blob:ec'], ['blob:ec']]);
    expect(notice('alert')).toHaveTextContent('It exists only in this tab. Download it before you close the tab.');
  });

  it.each([
    [true, 1],
    [false, 0],
  ])('says that the take was sent only when this device recorded in it (%s)', (lastTakeRecorded, times) => {
    Object.assign(state, inCall, { phase: 'done', drained: true, lastTakeRecorded, backupTransfers: [] });
    render(<RoomView slug="abc-defg-hij" />);
    expect(bar().queryAllByText(/^Your recording reached/)).toHaveLength(times);
  });

  it('goes on naming the host once the host is gone, and names a new one', () => {
    Object.assign(state, inCall, { phase: 'done', lastTakeRecorded: true, backupTransfers: [], remotePeers: [{ peerId: 'h', name: '  Maya Chen ', role: 'host' }] });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    const line = () => bar().getByText(/^Your recording reached/).textContent;
    expect(line()).toBe('Your recording reached Maya');
    state = { ...state, remotePeers: [] };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(line()).toBe('Your recording reached Maya');
    for (const [name, said] of [['Priya', 'Priya'], ['', 'the host'], [null, 'the host']]) {
      state = { ...state, remotePeers: [{ peerId: 'h2', name, role: 'host' }] };
      rerender(<RoomView slug="abc-defg-hij" />);
      expect(line()).toBe(`Your recording reached ${said}`);
    }
  });
});

describe('the recording badge across screens', () => {
  const inCall = {
    phase: 'in-call',
    role: 'guest',
    peerRecording: false,
    notRecorded: false,
    localStream: empty,
    remoteStream: new EventTarget() as MediaStream,
    remotePeers: [{ peerId: 'p-host', name: 'Hana', stream: null, role: 'host' }],
    remoteScreenStream: null,
    localScreenStream: null,
    screenSharing: false,
    capabilities: {},
    finalizingGuests: [],
    messages: [],
    markers: [],
    takes: [],
    summary: null,
    recordingError: null,
    drained: true,
    sidecarFiles: null,
  };
  const bar = () => within(screen.getByTestId('status-bar'));

  it('tells a guest the host records this call from the first take on, also after the call screen came back', async () => {
    Object.assign(state, inCall);
    const { container, rerender } = render(<RoomView slug="abc-defg-hij" />);
    expect(bar().getByText('The host may record this call')).toBeInTheDocument();

    Object.assign(state, { phase: 'recording', peerRecording: true });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(bar().getByText('REC')).toBeInTheDocument();

    Object.assign(state, { phase: 'done', peerRecording: false });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(bar().getByText('The host records this call')).toBeInTheDocument();

    // The host left: the waiting screen replaces the call, and the call comes back when the host does.
    Object.assign(state, { phase: 'peer-left' });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByTestId('status-bar')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Everyone else left' })).toBeInTheDocument();
    expect(within(screen.getByRole('banner')).getByText('The host records this call')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    Object.assign(state, { phase: 'in-call' });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(bar().getByText('The host records this call')).toBeInTheDocument();
    expect(bar().queryByText('The host may record this call')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('counts a take the room ran that this guest did not record', () => {
    Object.assign(state, inCall, { peerRecording: true });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    Object.assign(state, { peerRecording: false });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(bar().getByText('The host records this call')).toBeInTheDocument();
  });

  it('says "Recording started." again for a new take while the mark stays on', () => {
    Object.assign(state, inCall, { phase: 'recording', peerRecording: true, peerRecordingSeq: 0 });
    vi.useFakeTimers();
    try {
      const started = () => notices('toast').filter((n) => n.textContent?.startsWith('Recording started.'));
      const { rerender } = render(<RoomView slug="abc-defg-hij" />);
      expect(started()).toHaveLength(1);
      act(() => void vi.advanceTimersByTime(8000));
      expect(started()).toHaveLength(0);

      state = { ...state, peerRecordingSeq: 1 };
      rerender(<RoomView slug="abc-defg-hij" />);
      expect(started()).toHaveLength(1);
      expect(bar().getByText('REC')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('hands the host’s take number to the badge', () => {
    Object.assign(state, inCall, { role: 'host', phase: 'recording', peerRecording: true, take: 3 });
    render(<RoomView slug="abc-defg-hij" />);
    expect(bar().getByText('Take 3')).toBeInTheDocument();
  });

  it('gives the waiting screens a role while the role is not given yet: the badge for a guest, none for a producer link', async () => {
    Object.assign(state, { phase: 'connecting', role: null, localStream: empty });
    const { container, unmount } = render(<RoomView slug="abc-defg-hij" />);
    expect(within(screen.getByRole('banner')).getByText('The host may record this call')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    unmount();

    window.history.replaceState({}, '', '/r/abc-defg-hij/?producer=1');
    try {
      render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByRole('heading', { name: 'Connecting to abc-defg-hij…' })).toBeInTheDocument();
      expect(screen.queryByText(/The host (may record|records) this call/)).toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  describe('in a browser that holds the host’s key to the room', () => {
    const connecting = { phase: 'connecting', role: null, door: null, companion: false, localStream: empty };
    beforeEach(() => void storeHostToken('abc-defg-hij', 'host-token'));
    afterEach(() => {
      localStorage.clear();
      window.history.replaceState({}, '', '/');
    });

    it('draws the host’s own connecting screen, with the invite card and no guest badge', async () => {
      Object.assign(state, connecting);
      const { container } = render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByRole('heading', { name: 'Connecting to abc-defg-hij…' })).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
      expect(screen.queryByText('The host may record this call')).toBeNull();
      expect(screen.getByRole('button', { name: 'Copy invite message' })).toBeInTheDocument();
    });

    it.each([
      ['a present-only page', { companion: true }],
      ['a page the host has to let in', { door: 'waiting' }],
      ['a page that is asked for the passcode', { door: 'passcode' }],
    ])('keeps the badge on %s, which joins as a guest', (_what, over) => {
      Object.assign(state, connecting, over);
      render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByText('The host may record this call')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Copy invite message' })).toBeNull();
    });

    it('keeps a producer link a producer', () => {
      window.history.replaceState({}, '', '/r/abc-defg-hij/?producer=1');
      Object.assign(state, connecting);
      render(<RoomView slug="abc-defg-hij" />);
      expect(screen.queryByText('The host may record this call')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Copy invite message' })).toBeNull();
    });

    it('keeps the badge on a page with no key of its own', () => {
      clearHostToken('abc-defg-hij');
      Object.assign(state, connecting);
      render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByText('The host may record this call')).toBeInTheDocument();
    });
  });

  it.each([
    ['the passcode field', { phase: 'waiting', door: 'passcode' }],
    ['waiting to be let in', { phase: 'waiting', door: 'waiting' }],
    ['waiting for the host', { phase: 'waiting' }],
    ['connecting', { phase: 'connecting' }],
    ['everyone else left', { phase: 'peer-left' }],
  ])('%s: shows a guest REC while a take runs, and takes it away when the take stops', (_, over) => {
    Object.assign(state, { role: 'guest', localStream: empty, peerRecording: true }, over);
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    const bar = within(screen.getByRole('banner'));
    expect(bar.getByText('REC')).toBeInTheDocument();
    expect(bar.queryByText('The host records this call')).toBeNull();
    state = { ...state, peerRecording: false };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(bar.queryByText('REC')).toBeNull();
    expect(bar.getByText('The host records this call')).toBeInTheDocument();
  });

  it('draws no badge on a host’s own waiting screen, nor after everyone left', () => {
    Object.assign(state, { phase: 'waiting', role: 'host', localStream: empty });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Invite your guests' })).toBeInTheDocument();
    expect(screen.queryByText(/The host (may record|records) this call/)).toBeNull();
    Object.assign(state, { phase: 'peer-left' });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Everyone else left' })).toBeInTheDocument();
    expect(screen.queryByText(/The host (may record|records) this call/)).toBeNull();
  });
});

describe('the first person’s tile', () => {
  it('takes its name and badges from that person, not from a present-only device listed first', () => {
    const bob = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
    Object.assign(state, inCall, {
      remoteStream: bob,
      remotePeers: [
        {
          peerId: 'p-deck',
          name: 'Deck',
          stream: null,
          role: 'guest',
          companion: true,
          presence: { micOn: false, camOn: false, screenSharing: false },
        },
        { peerId: 'p-bob', name: null, stream: bob, role: 'host' },
      ],
    });
    render(<RoomView slug="abc-defg-hij" />);

    expect(screen.getByTitle('Host')).toBeInTheDocument();
    expect(screen.queryByTitle('Deck')).toBeNull();
    expect(screen.queryByRole('img', { name: 'Muted' })).toBeNull();
    expect(screen.queryByRole('img', { name: 'Camera off' })).toBeNull();
  });
});

describe('two people present', () => {
  it('hands the call the screens, so the first one is named for its presenter', () => {
    const presenting = { micOn: true, camOn: true, screenSharing: true };
    const first = new EventTarget() as unknown as MediaStream;
    const second = new EventTarget() as unknown as MediaStream;
    Object.assign(state, inCall, {
      remoteScreenStream: second,
      remoteScreens: [
        { peerId: 'p-cara', stream: second },
        { peerId: 'p-bob', stream: first },
      ],
      remotePeers: [
        { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest', presence: presenting },
        { peerId: 'p-cara', name: 'Cara', stream: null, role: 'guest', presence: presenting },
      ],
    });
    render(<RoomView slug="abc-defg-hij" />);

    expect(screen.getByText('Cara’s screen')).toBeInTheDocument();
  });
});

describe('mic warning', () => {
  it('hands the warning to the call screen for guest and host', async () => {
    Object.assign(state, inCall, { micWarning: 'silent' });
    const { container, unmount } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText(copy)).toBeInTheDocument();
    const silent = screen.getByText(copy).closest<HTMLElement>('[data-kind="alert"]')!;
    expect(within(silent).getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    unmount();

    Object.assign(state, { role: 'host' });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText(copy)).toBeInTheDocument();
  });

  it('shows no mic warning when state.micWarning is null', () => {
    Object.assign(state, inCall, { micWarning: null });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByText(/Your microphone has been silent/)).toBeNull();
  });

  it('does not show the mic warning on other screens', () => {
    for (const otherPhase of ['left', 'waiting', 'connecting', 'error', 'full'] as const) {
      Object.assign(state, {
        phase: otherPhase,
        role: 'guest',
        micWarning: 'silent',
      });
      const { unmount } = render(<RoomView slug="abc-defg-hij" />);
      expect(
        screen.queryByText(/Your microphone has been silent/)
      ).toBeNull();
      unmount();
    }
  });
});

describe('returned backups', () => {
  const offered = [
    {
      id: 'backup_asha_camera_20231114T221320000Z.mp4',
      kind: 'camera',
      size: 1_500_000_000,
      status: 'offered',
      percent: 0,
      from: 'Asha',
    },
  ];

  it('saves an offered backup through the hook when the host presses the button', () => {
    const acceptBackups = vi.fn();
    hook.acceptBackups = acceptBackups;
    hook.declineBackups = vi.fn();
    Object.assign(state, inCall, { role: 'host', backupTransfers: offered });
    render(<RoomView slug="abc-defg-hij" />);

    fireEvent.click(screen.getByRole('button', { name: 'Save to folder' }));
    expect(acceptBackups).toHaveBeenCalledTimes(1);
  });

  it('declines an offered backup through the hook when the host presses Not now', () => {
    const declineBackups = vi.fn();
    hook.acceptBackups = vi.fn();
    hook.declineBackups = declineBackups;
    Object.assign(state, inCall, { role: 'host', backupTransfers: offered });
    render(<RoomView slug="abc-defg-hij" />);

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(declineBackups).toHaveBeenCalledTimes(1);
  });

  it('dismisses a stalled backup through the hook', () => {
    const dismissBackup = vi.fn();
    hook.dismissBackup = dismissBackup;
    hook.acceptBackups = vi.fn();
    hook.declineBackups = vi.fn();
    const stalled = offered.map((t) => ({ ...t, status: 'stalled', percent: 30 }));
    Object.assign(state, inCall, { role: 'host', backupTransfers: stalled });
    render(<RoomView slug="abc-defg-hij" />);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(dismissBackup).toHaveBeenCalledWith(stalled[0]!.id);
  });

  it('stops a running backup through the hook', () => {
    const stopBackup = vi.fn();
    hook.stopBackup = stopBackup;
    hook.acceptBackups = vi.fn();
    hook.declineBackups = vi.fn();
    const active = offered.map((t) => ({ ...t, status: 'active', percent: 30 }));
    Object.assign(state, inCall, { role: 'host', backupTransfers: active });
    render(<RoomView slug="abc-defg-hij" />);

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stopBackup).toHaveBeenCalledWith(active[0]!.id);
  });
});

describe('interrupted take', () => {
  it('hands the resume offer and its two actions to the call screen', () => {
    const resumeRecording = vi.fn();
    const saveRecordingFromCall = vi.fn();
    Object.assign(hook, { resumeRecording, saveRecordingFromCall });
    Object.assign(state, inCall, {
      role: 'host',
      resumeOffer: { take: 1, canResume: true },
      takeNotice: null,
    });
    render(<RoomView slug="abc-defg-hij" />);

    fireEvent.click(screen.getByRole('button', { name: 'Resume recording' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save what was recorded' }));

    expect(resumeRecording).toHaveBeenCalledTimes(1);
    expect(saveRecordingFromCall).toHaveBeenCalledTimes(1);
  });

  it('hands a save that failed to the call screen, with the folder it was for and the way to leave it', () => {
    const leaveRecordingForLater = vi.fn();
    Object.assign(hook, { leaveRecordingForLater });
    Object.assign(state, inCall, {
      role: 'host',
      phase: 'done',
      folderName: 'Podcast',
      recordingError: 'Saving didn’t finish (gone).',
      recordingReason: 'save-failed',
      resumeOffer: { take: 1, canResume: false, failed: 'Error: gone', lengthMs: 5000 },
    });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: 'Leave it for later' }));
    expect(leaveRecordingForLater).toHaveBeenCalledTimes(1);
    state = { ...state, resumeOffer: null };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('Some files in Podcast may be incomplete.')).toBeInTheDocument();
  });

  it('tells the call screen while a resume or a save runs', () => {
    Object.assign(state, inCall, {
      role: 'host',
      resumeOffer: { take: 1, canResume: true },
      takeNotice: null,
      recoveryBusy: true,
    });
    render(<RoomView slug="abc-defg-hij" />);

    expect(screen.getByRole('button', { name: 'Resume recording' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Save what was recorded' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('hands the saved line to the call screen', () => {
    Object.assign(state, inCall, {
      role: 'host',
      resumeOffer: null,
      takeNotice: { take: 1, saved: 1, total: 1, missing: [], syncSaved: true },
    });
    render(<RoomView slug="abc-defg-hij" />);

    expect(screen.getByText('Saved 1 file to your folder.')).toBeInTheDocument();
  });
});

describe('countdown', () => {
  it('counts down from Record through the hook, and hands the call the countdown it reports', () => {
    Object.assign(state, inCall, {
      role: 'host',
      remoteStream: new EventTarget() as MediaStream,
      remotePeers: [{ peerId: 'p-carol', name: 'Carol', stream: null, role: 'guest' }],
      countdownEndsAt: null,
    });
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('showDirectoryPicker', () => {});
    hook.recordWithCountdown = vi.fn();
    hook.startRecording = vi.fn();
    try {
      const { rerender } = render(<RoomView slug="abc-defg-hij" />);
      fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
      expect(hook.recordWithCountdown).toHaveBeenCalledTimes(1);
      expect(hook.startRecording).not.toHaveBeenCalled();

      state = { ...state, countdownEndsAt: Date.now() + 3000 };
      rerender(<RoomView slug="abc-defg-hij" />);
      const record = screen.getByRole('button', { name: 'Start recording' });
      expect(record).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(record);
      record.click();
      expect(hook.recordWithCountdown).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(globalThis, 'MediaRecorder');
      Reflect.deleteProperty(globalThis, 'showDirectoryPicker');
    }
  });

  it('asks for the folder first when the hook holds none, then counts down', async () => {
    Object.assign(state, inCall, {
      role: 'host',
      remoteStream: new EventTarget() as MediaStream,
      remotePeers: [{ peerId: 'p-carol', name: 'Carol', stream: null, role: 'guest' }],
      folderName: null,
    });
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('showDirectoryPicker', () => {});
    const recordWithCountdown = vi.fn();
    const chooseFolder = vi.fn(async () => {});
    Object.assign(hook, { recordWithCountdown, chooseFolder });
    try {
      const { container } = render(<RoomView slug="abc-defg-hij" />);
      fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
      const dialog = screen.getByRole('alertdialog', { name: 'Choose where to save this recording' });
      expect(await axe(container)).toHaveNoViolations();
      expect(recordWithCountdown).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Choose folder' }));
      });
      expect(chooseFolder).toHaveBeenCalledTimes(1);
      expect(recordWithCountdown).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(globalThis, 'MediaRecorder');
      Reflect.deleteProperty(globalThis, 'showDirectoryPicker');
    }
  });

  it('shows the call the count the hook reports', () => {
    Object.assign(state, inCall, {
      role: 'guest',
      remotePeers: [{ peerId: 'h1', role: 'host', name: 'Maya Chen', stream: null }],
      countdownEndsAt: Date.now() + 3000,
    });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(/Recording starts in 3/);
    expect(screen.getByRole('alert')).toHaveTextContent('Maya is starting the recording');
  });

  it('cancels the host’s countdown through the hook', async () => {
    const cancelCountdown = vi.fn();
    Object.assign(hook, { cancelCountdown });
    Object.assign(state, inCall, {
      role: 'host',
      remoteStream: new EventTarget() as MediaStream,
      remotePeers: [{ peerId: 'p-carol', name: 'Carol', stream: null, role: 'guest' }],
      countdownEndsAt: Date.now() + 3000,
    });
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('showDirectoryPicker', () => {});
    try {
      const { container } = render(<RoomView slug="abc-defg-hij" />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(cancelCountdown).toHaveBeenCalledTimes(1);
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      Reflect.deleteProperty(globalThis, 'MediaRecorder');
      Reflect.deleteProperty(globalThis, 'showDirectoryPicker');
    }
  });
});

describe('picked files', () => {
  const offered = [
    {
      id: 'file-3f2b8c1e-9a4d-4c6b-8f1e-2d7a9b0c5e4f',
      kind: 'file',
      size: 1_200_000,
      status: 'offered',
      percent: 0,
      from: 'Asha',
      name: 'shared_asha_headshot.jpg',
    },
  ];

  it('asks the host about an offered file and saves it through the hook, with the files on screen', () => {
    const acceptBackups = vi.fn();
    Object.assign(hook, { acceptBackups, declineBackups: vi.fn(), declineFiles: vi.fn() });
    Object.assign(state, inCall, { role: 'host', backupTransfers: offered });
    render(<RoomView slug="abc-defg-hij" />);

    expect(notice('offer')).toHaveTextContent('Asha wants to send you a fileshared_asha_headshot.jpg · 1 MB');
    fireEvent.click(screen.getByRole('button', { name: 'Save to folder' }));
    expect(acceptBackups.mock.calls).toEqual([[offered]]);
  });

  it('turns an offered file down through the hook, and leaves the backups’ answer alone', () => {
    const declineFiles = vi.fn();
    const declineBackups = vi.fn();
    Object.assign(hook, { acceptBackups: vi.fn(), declineBackups, declineFiles });
    Object.assign(state, inCall, { role: 'host', backupTransfers: offered });
    render(<RoomView slug="abc-defg-hij" />);

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(declineFiles.mock.calls).toEqual([[offered]]);
    expect(declineBackups).not.toHaveBeenCalled();
  });

  it('does not ask the host while a take records, and asks once it has ended', () => {
    Object.assign(hook, { acceptBackups: vi.fn(), declineBackups: vi.fn(), declineFiles: vi.fn() });
    Object.assign(state, inCall, { phase: 'recording', role: 'host', backupTransfers: offered });
    const { unmount } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByRole('button', { name: 'Save to folder' })).toBeNull();
    unmount();

    Object.assign(state, { phase: 'in-call' });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('button', { name: 'Save to folder' })).toBeInTheDocument();
  });

  it.each([
    [false, 1],
    [true, 0],
  ])('tells a guest the backup may be deleted only when none was left unsent (%s)', (backupUnsent, times) => {
    const saved = [{ id: 'b.mp4', kind: 'camera', size: 1, status: 'saved', percent: 100 }];
    Object.assign(state, inCall, { role: 'guest', backupTransfers: saved, backupUnsent });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryAllByText(/You can delete it from this device/)).toHaveLength(times);
  });

  it('stops a picked file that is arriving, and dismisses one that stopped, through the hook', () => {
    const stopBackup = vi.fn();
    const dismissBackup = vi.fn();
    Object.assign(hook, { acceptBackups: vi.fn(), declineBackups: vi.fn(), declineFiles: vi.fn(), stopBackup, dismissBackup });
    const arriving = { ...offered[0]!, status: 'active', percent: 30 };
    const stalled = { ...offered[0]!, id: 'file-9c1d0e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f', status: 'stalled', percent: 10 };
    Object.assign(state, inCall, { role: 'host', backupTransfers: [arriving, stalled] });
    render(<RoomView slug="abc-defg-hij" />);

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stopBackup.mock.calls).toEqual([[arriving.id]]);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(dismissBackup.mock.calls).toEqual([[stalled.id]]);
  });
});

describe('sending the host a file', () => {
  it('lets anyone but the host send one from chat, through the hook', () => {
    const sendFile = vi.fn();
    hook.sendFile = sendFile;
    Object.assign(state, inCall);
    const { unmount } = render(<RoomView slug="abc-defg-hij" />);

    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    const file = new File(['x'], 'bio.txt');
    fireEvent.change(screen.getByLabelText('Send a file to the host'), { target: { files: [file] } });
    expect(sendFile.mock.calls).toEqual([[file]]);
    unmount();

    Object.assign(state, { role: 'host' });
    render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByLabelText('Message')).toBeInTheDocument();
    expect(screen.queryByLabelText('Send a file to the host')).toBeNull();
  });

  // The waiting screen's line is about a backup from an earlier take.
  it('does not call an offered file a backup on the waiting screen', () => {
    const offered = [
      { id: 'file-3f2b8c1e-9a4d-4c6b-8f1e-2d7a9b0c5e4f', kind: 'file', size: 1, status: 'offered', percent: 0, name: 'bio.txt' },
    ];
    Object.assign(state, { phase: 'waiting', role: 'guest', localStream: empty, backupTransfers: offered });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByText(/Your backup is offered/)).toBeNull();
    expect(screen.getByText('You’ll join as soon as they arrive. Keep this tab open.')).toBeInTheDocument();
  });
});

describe('chat', () => {
  it('hands the hook the person a message was written to, with its text', () => {
    Object.assign(state, inCall, {
      remotePeers: [
        { peerId: 'p-carol', name: 'Carol', stream: null, role: 'guest' },
        { peerId: 'p-dan', name: 'Dan', stream: null, role: 'guest' },
      ],
    });
    hook.sendChat = vi.fn();
    render(<RoomView slug="abc-defg-hij" />);

    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'p-dan' } });
    fireEvent.change(screen.getByLabelText('Message Dan privately'), { target: { value: 'psst' } });
    fireEvent.submit(screen.getByTestId('chat-form'));

    expect(hook.sendChat).toHaveBeenCalledTimes(1);
    expect(hook.sendChat).toHaveBeenCalledWith('psst', 'p-dan');
  });

  it('keeps a number with its person after everyone else left and others joined', () => {
    const options = () =>
      Array.from((screen.getByLabelText('To') as HTMLSelectElement).options).map((o) => o.textContent);
    const mark = () => document.querySelector('[data-private-mark]')?.textContent;
    Object.assign(state, inCall, {
      role: 'host',
      localStream: empty,
      remotePeers: [
        { peerId: 'p-ana', name: 'Ana', stream: null, role: 'guest' },
        { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' },
      ],
      messages: [{ from: 'host', text: 'for Ana', ts: 1, self: true, private: true, toPeerId: 'p-ana', toRole: 'guest' }],
    });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    expect(options()).toEqual(['Everyone', 'Guest 1: Ana', 'Guest 2: Bob']);
    expect(mark()).toBe('Private · to Guest 1');

    Object.assign(state, { phase: 'peer-left', remotePeers: [] });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('Everyone else left')).toBeInTheDocument();

    Object.assign(state, {
      phase: 'in-call',
      remotePeers: [
        { peerId: 'p-mal', name: 'Ana', stream: null, role: 'guest' },
        { peerId: 'p-ned', name: 'Ned', stream: null, role: 'guest' },
      ],
    });
    rerender(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    expect(options()).toEqual(['Everyone', 'Guest 3: Ana', 'Guest 4: Ned']);
    expect(mark()).toBe('Private · to Guest 1');
  });

  it('keeps the person chosen under To after everyone else left, and sends nothing to everyone in their place', () => {
    const guests = (ids: [string, string][]) =>
      ids.map(([peerId, name]) => ({ peerId, name, stream: null, role: 'guest' }));
    Object.assign(state, inCall, {
      role: 'host',
      localStream: empty,
      remotePeers: guests([['p-ana', 'Ana'], ['p-bob', 'Bob']]),
    });
    hook.sendChat = vi.fn();
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'p-ana' } });

    Object.assign(state, { phase: 'peer-left', remotePeers: [] });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('Everyone else left')).toBeInTheDocument();

    Object.assign(state, { phase: 'in-call', remotePeers: guests([['p-bob-2', 'Bob']]) });
    rerender(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    const to = screen.getByLabelText('To') as HTMLSelectElement;
    expect(to.selectedOptions[0]?.textContent).toBe('Not available');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'That person left the call or reconnected. Choose who to send to.'
    );
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'the number is 4411' } });
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(hook.sendChat).not.toHaveBeenCalled();

    fireEvent.change(to, { target: { value: '' } });
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(hook.sendChat).toHaveBeenCalledTimes(1);
    expect(hook.sendChat).toHaveBeenCalledWith('the number is 4411');
  });

  it('keeps a message typed and not sent after everyone else left, with the person it is for', async () => {
    const ana = { peerId: 'p-ana', name: 'Ana', stream: null, role: 'guest' };
    const bob = { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' };
    Object.assign(state, inCall, { role: 'host', localStream: empty, remotePeers: [ana, bob] });
    hook.sendChat = vi.fn();
    const { container, rerender } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'p-ana' } });
    fireEvent.change(screen.getByLabelText('Message Ana privately'), { target: { value: 'hello' } });

    Object.assign(state, { phase: 'peer-left', remotePeers: [] });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('Everyone else left')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Message/)).toBeNull();

    Object.assign(state, { phase: 'in-call', remotePeers: [ana, bob] });
    rerender(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    expect(screen.getByLabelText('Message Ana privately')).toHaveValue('hello');
    expect(screen.getByLabelText('To')).toHaveValue('p-ana');
    expect(hook.sendChat).not.toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(vi.mocked(hook.sendChat as () => void).mock.calls).toEqual([['hello', 'p-ana']]);
    expect(screen.getByLabelText('Message Ana privately')).toHaveValue('');
  });

  it('holds a half-typed message when the only other person leaves before someone else joins', () => {
    const ana = { peerId: 'p-ana', name: 'Ana', stream: null, role: 'guest' };
    const bob = { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' };
    Object.assign(state, inCall, { role: 'host', localStream: empty, remotePeers: [ana] });
    hook.sendChat = vi.fn();
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'for Ana' } });

    Object.assign(state, { phase: 'peer-left', remotePeers: [] });
    rerender(<RoomView slug="abc-defg-hij" />);
    Object.assign(state, { phase: 'in-call', remotePeers: [bob] });
    rerender(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));

    const to = screen.getByLabelText('To') as HTMLSelectElement;
    expect(screen.getByLabelText('Message')).toHaveValue('for Ana');
    expect(to.selectedOptions[0]?.textContent).toBe('Not available');
    expect(Array.from(to.options).map((o) => o.textContent)).toEqual(['Everyone', 'Not available', 'Guest 2: Bob']);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'That person left the call or reconnected. Choose who to send to.'
    );
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(hook.sendChat).not.toHaveBeenCalled();

    fireEvent.change(to, { target: { value: 'p-bob' } });
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(hook.sendChat).toHaveBeenCalledTimes(1);
    expect(hook.sendChat).toHaveBeenCalledWith('for Ana', 'p-bob');
  });

  it('holds a message typed for the only other person when another joins and the first then leaves', () => {
    const ana = { peerId: 'p-ana', name: 'Ana', stream: null, role: 'guest' };
    const bob = { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' };
    Object.assign(state, inCall, { role: 'host', localStream: empty, remotePeers: [ana] });
    hook.sendChat = vi.fn();
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'for Ana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));

    Object.assign(state, { remotePeers: [ana, bob] });
    rerender(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    expect((screen.getByLabelText('To') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Everyone');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));

    Object.assign(state, { remotePeers: [bob] });
    rerender(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    expect((screen.getByLabelText('To') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Not available');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    fireEvent.submit(screen.getByTestId('chat-form'));
    expect(hook.sendChat).not.toHaveBeenCalled();
  });

  it('does not count a present-only device as a second person when holding a half-typed message', () => {
    const ana = { peerId: 'p-ana', name: 'Ana', stream: null, role: 'guest' };
    const screenPeer = { peerId: 'p-screen', name: 'Slides', stream: null, role: 'guest', companion: true };
    Object.assign(state, inCall, { role: 'host', localStream: empty, remotePeers: [ana, screenPeer] });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'for Ana' } });

    // Straight from two to the device alone: a render with only Ana would remember her without the filter.
    Object.assign(state, { remotePeers: [screenPeer] });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect((screen.getByLabelText('To') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Not available');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  });

  it.each(['', '   ', 'sent'])('does not hold when the draft is %j before the only other person leaves', (kind) => {
    const ana = { peerId: 'p-ana', name: 'Ana', stream: null, role: 'guest' };
    const bob = { peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' };
    Object.assign(state, inCall, { role: 'host', localStream: empty, remotePeers: [ana] });
    hook.sendChat = vi.fn();
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: kind } });
    if (kind === 'sent') fireEvent.submit(screen.getByTestId('chat-form'));

    Object.assign(state, { phase: 'peer-left', remotePeers: [] });
    rerender(<RoomView slug="abc-defg-hij" />);
    Object.assign(state, { phase: 'in-call', remotePeers: [bob] });
    rerender(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: /^Chat/ }));

    expect(screen.queryByLabelText('To')).toBeNull();
    expect(screen.getByLabelText('Message')).toHaveValue(kind === 'sent' ? '' : kind);
  });

  it('keeps the media board it made after everyone else left, so showing it in the next take is not making it', () => {
    const board = fakeBoard();
    hook.openMediaBoard = vi.fn(() => board);
    Object.assign(state, inCall, { role: 'host', localStream: empty });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    pressMore('Sounds');
    expect(hook.openMediaBoard).toHaveBeenCalledTimes(1);

    Object.assign(state, { phase: 'peer-left' });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('Everyone else left')).toBeInTheDocument();

    Object.assign(state, { phase: 'recording' });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByText(/^Sounds mix into your video’s audio/)).toBeNull();
    pressMore('Sounds');

    expect(screen.getByText(/^Sounds mix into your video’s audio/)).toBeInTheDocument();
    expect(hook.openMediaBoard).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/This take keeps your mic only/)).toBeNull();
  });
});

describe('the tab title', () => {
  let hidden = false;
  beforeEach(() => {
    hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    document.title = 'Join the call · openMeet';
  });
  afterEach(() => {
    Reflect.deleteProperty(document, 'hidden');
  });

  const phases: [string, string][] = [
    ['checking', 'openMeet'],
    ['not-found', 'openMeet'],
    ['full', 'openMeet'],
    ['replaced', 'openMeet'],
    ['removed', 'openMeet'],
    ['refused', 'openMeet'],
    ['error', 'openMeet'],
    ['left', 'openMeet'],
    ['waiting', 'Waiting · my-show · openMeet'],
    ['connecting', 'Waiting · my-show · openMeet'],
    ['peer-left', 'Waiting · my-show · openMeet'],
    ['in-call', 'In my-show · openMeet'],
    ['recording', 'In my-show · openMeet'],
    ['finalizing', 'In my-show · openMeet'],
    ['done', 'In my-show · openMeet'],
  ];

  it.each(phases)('says where you are on the %s screen, and gives the title back when the room goes', (phase, title) => {
    Object.assign(state, inCall, { phase, localStream: empty });
    const { unmount } = render(<RoomView slug="my-show" />);
    expect(document.title).toBe(title);
    unmount();
    expect(document.title).toBe('Join the call · openMeet');
  });

  it('leaves a random slug out, the lobby too', async () => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(empty), enumerateDevices: vi.fn().mockResolvedValue([]) },
    });
    try {
      Object.assign(state, { phase: 'lobby' });
      const { unmount } = render(<RoomView slug="abc-defg-hij" />);
      await act(async () => {});
      expect(document.title).toBe('Get ready · openMeet');
      unmount();

      render(<RoomView slug="my-show" />);
      await act(async () => {});
      expect(document.title).toBe('Get ready · my-show · openMeet');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('marks a take while the tab is hidden, and the unread messages the call counts', () => {
    hidden = true;
    const messages = [
      { from: 'guest', text: 'One', ts: 1 },
      { from: 'guest', text: 'Two', ts: 2 },
    ];
    Object.assign(state, inCall, { role: 'host', localStream: empty, messages });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    expect(document.title).toBe('(2) In a call · openMeet');

    Object.assign(state, { phase: 'recording' });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(document.title).toBe('● REC (2) In a call · openMeet');

    Object.assign(state, { phase: 'finalizing' });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(document.title).toBe('● REC (2) In a call · openMeet');

    act(() => {
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(document.title).toBe('In a call · openMeet');
  });

  // The waiting screen replaces the call while everyone is away; its messages are not on it.
  it('drops the unread count when the call screen goes', () => {
    hidden = true;
    const messages = [
      { from: 'guest', text: 'One', ts: 1 },
      { from: 'guest', text: 'Two', ts: 2 },
    ];
    Object.assign(state, inCall, { role: 'host', localStream: empty, messages });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    expect(document.title).toBe('(2) In a call · openMeet');

    Object.assign(state, { phase: 'peer-left' });
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('Everyone else left')).toBeInTheDocument();
    expect(document.title).toBe('Waiting · openMeet');
  });

  // The Room's last list of people at the door outlives the connection.
  it.each([
    ['waiting', '(1) Wanda Lee wants to join'],
    ['not-found', 'openMeet'],
    ['full', 'openMeet'],
    ['replaced', 'openMeet'],
    ['removed', 'openMeet'],
    ['refused', 'openMeet'],
    ['error', 'openMeet'],
    ['left', 'openMeet'],
  ])('with a guest at the door and the tab hidden, the %s screen reads "%s"', (phase, title) => {
    hidden = true;
    const waiting = [{ peerId: 'p1', displayName: 'Wanda Lee', role: 'guest' }];
    Object.assign(state, { phase, access: { locked: false, waitingRoom: true, passcode: false, waiting } });
    render(<RoomView slug="abc-defg-hij" />);
    expect(document.title).toBe(title);
  });
});

describe('CallStage reports its unread count', () => {
  it('as it changes, and 0 when it unmounts', () => {
    const onUnread = vi.fn();
    const { rerender, unmount } = render(<CallStage {...baseProps} onUnread={onUnread} />);
    expect(onUnread).toHaveBeenLastCalledWith(0);
    rerender(<CallStage {...baseProps} messages={[remoteMsg('One')]} onUnread={onUnread} />);
    expect(onUnread).toHaveBeenLastCalledWith(1);
    unmount();
    expect(onUnread).toHaveBeenLastCalledWith(0);
  });
});
