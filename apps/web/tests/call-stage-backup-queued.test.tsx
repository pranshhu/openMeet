import type { ComponentProps } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import type { BackupTransfer } from '@/hooks/backup-return';
import { Announcer } from '@/components/Announcer';
import { liveRegion } from './helpers/announce';
import { axe } from './helpers/axe';
import { guestFile, takeEntry, takeSummary } from './helpers/call-stage';
import { notice, notices } from './helpers/notices';

const baseProps = {
  role: 'guest' as const,
  phase: 'done' as const,
  localStream: null,
  remoteStream: null,
  remotePeers: [],
  remoteScreenStream: null,
  localScreenStream: null,
  localName: 'Gita',
  peerName: 'Hana',
  hostName: 'Hana',
  screenSharing: false,
  canRecord: false,
  roomRecording: false,
  recordBlocked: false,
  messages: [],
  peerPresence: null,
  screenShareSupported: true,
  backupUrl: 'blob:backup',
  wavBackupUrl: null,
  syncReportUrl: null,
  recordingError: null,
  recordingReason: null,
  recordingWho: null,
  recordUnavailableReason: null,
  onToggleMic: vi.fn(),
  onToggleCam: vi.fn(),
  onRecord: vi.fn(),
  onEnd: vi.fn(),
  onLeave: vi.fn(),
  onSendChat: vi.fn(),
  slug: 'abc-defg-hij',
  onMark: vi.fn(),
  markerCount: 0,
  chaptersUrl: null,
  summary: null,
  takes: [],
  onNewTake: vi.fn(),
  onDiscardTake: vi.fn(),
  onOpenMediaBoard: vi.fn(() => null),
  onToggleScreen: vi.fn(),
  capabilities: {},
};

type Props = Partial<ComponentProps<typeof CallStage>>;
const GOOD = 'Your recording reached Hana';
const MAYBE = 'Your recording may not have reached Hana';
const PART = 'Part of your recording may not have reached Hana';
const TOAST = 'The take ended. Your recording reached Hana.';
const id = 'openmeet-backup-1700000000000-abc-defg-hij.mp4';
const sending = (status: BackupTransfer['status'], over: Partial<BackupTransfer> = {}): BackupTransfer[] => [
  { id, kind: 'camera', size: 4_000_000, status, percent: 0, ...over },
];
const bar = () => within(screen.getByTestId('status-bar'));
const line = () => bar().queryByText(/^Your recording/)?.textContent ?? null;
const dialog = () => screen.queryByRole('dialog', { name: 'Your safety copy' });
const told = () => notices().map((n) => n.textContent);

describe('CallStage: a guest’s line after a take', () => {
  it.each<[string, Props, string | null]>([
    ['all of it was confirmed', {}, GOOD],
    ['something of this visit is unsent', { backupUnsent: true }, MAYBE],
    ['its backup was offered, and the host has not answered', { backupTransfers: sending('offered') }, MAYBE],
    ['the host saved the backup it was offered', { backupTransfers: sending('saved') }, GOOD],
    ['the host is gone while an offer waits', { backupTransfers: sending('stalled'), remotePeers: [] }, MAYBE],
    ['the host put the backup off', { backupTransfers: sending('failed', { declined: true }) }, MAYBE],
    ['this device recorded nothing in it, and nothing is owed', { lastTakeRecorded: false }, null],
    ['this device recorded nothing in it, and an earlier one is owed', { lastTakeRecorded: false, backupUnsent: true }, MAYBE],
    ['the next one runs without this guest', { roomRecording: true }, null],
  ])('when %s', (_when, props, words) => {
    render(<CallStage {...baseProps} {...props} />);
    expect(line()).toBe(words);
  });

  it('says the host where nobody knows the name', () => {
    render(<CallStage {...baseProps} hostName={null} />);
    expect(line()).toBe('Your recording reached the host');
    expect(notice('toast')).toHaveTextContent('Your recording reached the host.A safety copy stays in this browser. You need it only if the host asks.');
  });

  // The notice speaks, so the bar, a live region, does not.
  it('is not read out by the bar, and opens the downloads', async () => {
    const onBackupDownloaded = vi.fn();
    const { container } = render(<CallStage {...baseProps} wavBackupUrl="blob:wav" onBackupDownloaded={onBackupDownloaded} />);
    const key = bar().getByRole('button', { name: GOOD });
    expect(key.closest('[aria-live]')).toHaveAttribute('aria-live', 'off');
    expect(key).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryAllByRole('link')).toEqual([]);
    key.focus();
    fireEvent.click(key);
    expect(key).toHaveAttribute('aria-expanded', 'true');
    const links = within(dialog()!).getAllByRole('link');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Download your backup', 'blob:backup'],
      ['Download your WAV backup', 'blob:wav'],
    ]);
    links[0]!.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(links[0]!);
    expect(onBackupDownloaded.mock.calls).toEqual([['blob:backup']]);
    expect(await axe(container)).toHaveNoViolations();
    // jsdom lays nothing out, so these read the classes: 44 px on a phone, as in a notice.
    expect(links[0]!.closest('ul')).toHaveClass('max-sm:[&_a]:min-h-11');
    const close = within(dialog()!).getByRole('button', { name: 'Close' });
    expect(close.parentElement).toHaveClass('max-sm:[&_button]:min-h-11', 'max-sm:[&_button]:min-w-11');
    fireEvent.click(close);
    expect(dialog()).toBeNull();
    expect(key).toHaveFocus();
  });

  it('is plain text without a download', () => {
    render(<CallStage {...baseProps} backupUrl={null} />);
    expect(line()).toBe(GOOD);
    expect(bar().queryByRole('button', { name: GOOD })).toBeNull();
  });

  it('opens them on a device that only presents too', () => {
    render(<CallStage {...baseProps} companion backupUrl={null} lastTakeBackups={[guestFile()]} />);
    fireEvent.click(bar().getByRole('button', { name: GOOD }));
    expect(within(dialog()!).getByRole('link', { name: 'Download your screen backup' })).toBeInTheDocument();
  });

  it.each<[string, Props]>([
    ['a countdown', { countdownEndsAt: Date.now() + 3000 }],
    ['a take', { phase: 'recording', roomRecording: true }],
    ['a take without this guest', { roomRecording: true, lastTakeRecorded: false }],
  ])('closes the downloads when %s starts, and does not leave the focus on the page', (_what, next) => {
    const { rerender } = render(<CallStage {...baseProps} />);
    const key = bar().getByRole('button', { name: GOOD });
    key.focus();
    fireEvent.click(key);
    rerender(<CallStage {...baseProps} {...next} />);
    expect(dialog()).toBeNull();
    expect(document.body).not.toHaveFocus();
    // During the count the key is there and opens nothing.
    const still = bar().queryByRole('button', { name: GOOD });
    if (still) fireEvent.click(still);
    expect(dialog()).toBeNull();
  });
});

describe('CallStage: the notices after a guest’s take', () => {
  const guest = { ...baseProps, roomRecording: false };
  const recording = { ...guest, phase: 'recording' as const, roomRecording: true };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('says that the recording reached the host, on the screen and out loud', async () => {
    const page = (props: ComponentProps<typeof CallStage>) => (
      <>
        <Announcer />
        <CallStage {...props} />
      </>
    );
    const { container, rerender } = render(page(recording));
    expect(notices('toast').map((n) => n.textContent).join()).not.toContain(TOAST);
    rerender(page(guest));
    act(() => void vi.advanceTimersByTime(1000));
    expect(told()).toEqual([`${TOAST}A safety copy stays in this browser. You need it only if Hana asks.`]);
    expect(notice('toast')).toHaveTextContent(TOAST);
    vi.useRealTimers();
    expect(liveRegion().textContent).toContain(TOAST);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('takes it away by itself, and does not say it again until the next take ended', () => {
    const { rerender } = render(<CallStage {...recording} />);
    rerender(<CallStage {...guest} />);
    act(() => void vi.advanceTimersByTime(8000));
    expect(told()).toEqual([]);
    expect(line()).toBe(GOOD);
    rerender(<CallStage {...guest} remotePeers={[]} />);
    expect(told()).toEqual([]);

    rerender(<CallStage {...recording} />);
    rerender(<CallStage {...guest} />);
    expect(notice('toast')).toHaveTextContent(TOAST);
    rerender(<CallStage {...recording} />);
    expect(notices('toast').map((n) => n.textContent).join()).not.toContain(TOAST);
  });

  it('waits for the host’s word, warns until then, and says it once when it comes', async () => {
    const { container, rerender } = render(<CallStage {...recording} />);
    rerender(<CallStage {...guest} backupUnsent />);
    expect(told()).toEqual([`${PART}Your safety copy is in this browser.Download my copyDismiss`]);
    expect(line()).toBe(MAYBE);
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
    vi.useFakeTimers();
    rerender(<CallStage {...guest} />);
    expect(notice('toast')).toHaveTextContent(TOAST);
    expect(notices('warn')).toEqual([]);
    expect(line()).toBe(GOOD);
  });

  it('opens the downloads from the warning, which can be sent away while the line stays', () => {
    const { rerender } = render(<CallStage {...guest} backupUnsent />);
    fireEvent.click(screen.getByRole('button', { name: 'Download my copy' }));
    fireEvent.click(within(dialog()!).getByRole('button', { name: 'Close' }));
    fireEvent.click(within(notice('warn')).getByRole('button', { name: 'Dismiss' }));
    expect(told()).toEqual([]);
    expect(line()).toBe(MAYBE);
    rerender(<CallStage {...recording} backupUnsent />);
    rerender(<CallStage {...guest} backupUnsent />);
    expect(notice('warn')).toHaveTextContent(PART);
  });

  const elsewhere = guestFile({ url: 'blob:backup', kind: 'camera' });
  it.each<[string, Props, string, string]>([
    [
      'is only in this tab',
      { lastTakeBackups: [elsewhere] },
      'A safety copy is in this tab until you close it. You need it only if Hana asks.',
      'Your safety copy is only in this tab. Download it before you close it.Download my copyDismiss',
    ],
    ['does not exist', { backupUrl: null }, '', 'Dismiss'],
  ])('claims no copy in this browser when it %s', (_how, props, afterGood, afterBad) => {
    const { rerender } = render(<CallStage {...guest} {...props} />);
    expect(told()).toEqual([`${TOAST}${afterGood}`]);
    rerender(<CallStage {...guest} {...props} backupUnsent />);
    expect(told()).toEqual([`${PART}${afterBad}`]);
  });

  it('leaves the word to the lines about the copy while there are any', () => {
    const { rerender } = render(<CallStage {...recording} />);
    rerender(<CallStage {...guest} backupTransfers={sending('offered')} />);
    expect(told()).toEqual([expect.stringMatching(/^Waiting for Hana to accept your safety copy\./)]);
    // The host saved it: its own line says so, and the toast does not say it again.
    const saved = sending('saved');
    rerender(<CallStage {...guest} backupTransfers={saved} />);
    expect(told()).toEqual([expect.stringMatching(/^Hana saved your safety copy and checked it\./)]);
    expect(line()).toBe(GOOD);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(told()).toEqual([]);
    // The next take has a toast of its own.
    rerender(<CallStage {...recording} backupTransfers={saved} />);
    rerender(<CallStage {...guest} backupTransfers={saved} />);
    expect(told()).toEqual([expect.stringContaining(TOAST)]);
  });

  it.each<[string, BackupTransfer['status'], Partial<BackupTransfer>, boolean]>([
    ['until the host answers', 'offered', {}, true],
    ['while it is sent', 'active', { percent: 40 }, true],
    ['not once the host saved it', 'saved', {}, false],
    ['not once the host turned it down', 'failed', { declined: true }, false],
  ])('says that the copy offered after the take holds all of it: %s', async (_when, status, over, there) => {
    const words = 'Your safety copy holds the whole take and was offered to Hana.';
    const has = () => told().includes(`${words}Dismiss`);
    const { container, rerender } = render(<CallStage {...guest} backupQueued backupTransfers={sending(status, over)} />);
    expect(has()).toBe(there);
    expect(bar().queryByText(words)).toBeNull();
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
    if (!there) return;
    rerender(<CallStage {...guest} backupTransfers={sending(status, over)} />);
    expect(has()).toBe(false);
    rerender(<CallStage {...guest} backupQueued backupTransfers={sending(status, over)} />);
    fireEvent.click(within(notices('toast').find((n) => n.textContent?.startsWith(words))!).getByRole('button', { name: 'Dismiss' }));
    expect(has()).toBe(false);
  });

  it.each<[string, Props]>([
    ['a part of it was left out of the offer', { backupUnsent: true }],
    ['the next take runs', { phase: 'recording', roomRecording: true }],
    ['the next take waits for the connection to the host, or runs without this guest', { roomRecording: true }],
  ])('does not say so when %s', (_when, props) => {
    render(<CallStage {...guest} backupQueued backupTransfers={sending('offered')} {...props} />);
    expect(told().join()).not.toContain('holds the whole take');
  });

  it.each<[string, Partial<BackupTransfer>, RegExp]>([
    ['was put off', { declined: true }, /^Hana will take it later/],
    ['failed', {}, /^Your safety copy wasn’t saved on Hana’s computer/],
  ])('does not warn after the line about a copy that %s is sent away, until the next take', (_how, over, words) => {
    const backupTransfers = sending('failed', over);
    const { rerender } = render(<CallStage {...guest} backupTransfers={backupTransfers} />);
    expect(told()).toEqual([expect.stringMatching(words)]);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(told()).toEqual([]);
    expect(line()).toBe(MAYBE);
    rerender(<CallStage {...recording} backupTransfers={backupTransfers} />);
    rerender(<CallStage {...guest} backupTransfers={backupTransfers} />);
    expect(told()).toEqual([expect.stringContaining(PART)]);
  });

  const camera = guestFile({ url: 'blob:backup', kind: 'camera', transferId: id, tabOnly: false, notArrived: false });
  const missing = guestFile({ tabOnly: false });
  it.each<[string, Props]>([
    ['beside a camera that arrived', { lastTakeBackups: [camera, missing] }],
    ['on a device that only presents', { companion: true, backupUrl: null, lastTakeBackups: [missing] }],
    ['of an earlier take', { lastTakeBackups: [camera], earlierTakeBackups: [missing] }],
    ['beside a camera that is only in this tab and arrived', { lastTakeBackups: [{ ...camera, tabOnly: true }, missing] }],
  ])('leads to a shared screen that did not arrive and is in this browser: %s', (_which, props) => {
    render(<CallStage {...guest} {...props} backupUnsent />);
    expect(told()).toEqual([`${PART}Your safety copy is in this browser.Download my copyDismiss`]);
    fireEvent.click(screen.getByRole('button', { name: 'Download my copy' }));
    expect(within(dialog()!).getAllByRole('link').map((a) => a.getAttribute('href'))).toContain('blob:screen');
  });

  it.each<[string, Props]>([
    ['the copy here arrived', { lastTakeBackups: [camera] }],
    ['the host saved the copy here', { lastTakeBackups: [{ ...camera, notArrived: true }], backupTransfers: sending('saved') }],
  ])('offers no copy when the missing part has none: %s', (_why, props) => {
    render(<CallStage {...guest} {...props} backupUnsent />);
    expect(told()).toEqual([`${PART}Dismiss`]);
    // The line still opens what this tab has.
    fireEvent.click(bar().getByRole('button', { name: MAYBE }));
    expect(within(dialog()!).getAllByRole('link')).toHaveLength(1);
  });

  it('says nothing about a take this guest was left out of', () => {
    render(<CallStage {...guest} lastTakeRecorded={false} />);
    expect(told()).toEqual([]);
  });

  it('says nothing to the host', () => {
    render(<CallStage {...guest} role="host" canRecord summary={takeSummary} takes={[takeEntry()]} />);
    expect(told()).toEqual([]);
  });
});

describe('CallStage: a take whose cut file a guest sent again', () => {
  const START = 1_700_000_000_000;
  const cut = takeEntry({
    take: 4,
    startedAt: START - 100,
    verdict: 'attention',
    trouble: [{ who: 'Sam Rivera', own: false, kind: 'video', endedEarly: true }],
  });
  const host = {
    ...baseProps,
    role: 'host' as const,
    canRecord: true,
    hostName: null,
    summary: takeSummary,
    takes: [cut],
    sidecarFiles: { sync: 'sync.json', chapters: null },
  };
  const copy = (status: BackupTransfer['status']) => sending(status, { from: 'Sam Rivera', folderName: 'Podcast' });

  it('reads as saved with that copy, while the panel goes on saying what was wrong', () => {
    const { rerender } = render(<CallStage {...host} backupTransfers={copy('active')} />);
    expect(bar().getByRole('button', { name: 'Take 4 needs attention' })).toBeInTheDocument();
    rerender(<CallStage {...host} backupTransfers={copy('saved')} />);
    expect(bar().getByRole('button', { name: 'Take 4 saved · Sam’s copy added' })).toBeInTheDocument();
    const panel = within(screen.getByTestId('summary-column'));
    expect(panel.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Take 4 saved · Sam Rivera’s recording stopped early · Sam’s copy added'
    );
    expect(panel.getByText('Take 4').closest('li')).toHaveTextContent('Take 4 1:00 Sam’s video cut short · Sam’s copy added');
  });

  it('needs attention all the same while the sync file is only in this tab', () => {
    render(<CallStage {...host} sidecarFiles={null} syncReportUrl="blob:sync" backupTransfers={copy('saved')} />);
    expect(bar().getByRole('button', { name: 'Take 4 needs attention' })).toBeInTheDocument();
  });
});
