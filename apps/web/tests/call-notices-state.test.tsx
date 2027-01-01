import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { Announcer } from '@/components/Announcer';
import { drawnProblem } from '@/components/CallNotices';
import { CallStage } from '@/components/CallStage';
import type { BackupTransfer } from '@/hooks/backup-return';
import type { QuietProblems } from '@/lib/problem';
import { laterTick, spoken } from './helpers/announce';
import { axe } from './helpers/axe';
import { baseProps, bobPeer } from './helpers/call-stage';
import { notice, notices } from './helpers/notices';

type Props = Partial<ComponentProps<typeof CallStage>>;
const Call = (props: Props) => <CallStage {...baseProps} {...props} />;
const guest: Props = { role: 'guest', canRecord: false, hostName: 'Maya' };
const words = () => notices().map((n) => n.textContent);
const dismiss = (of: HTMLElement) => fireEvent.click(within(of).getByRole('button', { name: 'Dismiss' }));

describe('a take that no crash copy protects', () => {
  const TITLE = 'This take isn’t protected if the browser crashes';

  it.each<[string, Props, string]>([
    ['the host', {}, 'Keep this tab open until the take ends.'],
    ['a guest', guest, 'Keep this tab open until Maya has your recording.'],
    ['a guest whose host has no name', { ...guest, hostName: null }, 'Keep this tab open until the host has your recording.'],
  ])('warns %s in amber, while it records and is saved', async (_who, props, text) => {
    const lost: Props = { ...props, unprotectedRecording: true, recordingError: 'Memory only.', recordingReason: 'no-crash-copy' };
    const { container, rerender } = render(<Call {...lost} phase="recording" />);
    expect(notices('alert')).toEqual([]);
    expect(notice('warn').textContent).toBe(`${TITLE}${text}Dismiss`);
    expect(await axe(container)).toHaveNoViolations();
    rerender(<Call {...lost} phase="finalizing" />);
    expect(notice('warn')).toHaveTextContent(TITLE);
    rerender(<Call {...lost} phase="done" />);
    expect(notices('warn')).toEqual([]);
    expect(notices('alert')).toEqual([]);
  });

  it('says so with no error at all, and is sent away for this take only, while the status bar goes on saying it', () => {
    const { rerender } = render(<Call phase="recording" unprotectedRecording />);
    dismiss(notice('warn'));
    expect(notices('warn')).toEqual([]);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(/crash/);
    rerender(<Call phase="done" unprotectedRecording={false} />);
    rerender(<Call phase="recording" unprotectedRecording />);
    expect(notice('warn')).toHaveTextContent(TITLE);
  });
});

describe('a guest whose recording waits for the connection to the host', () => {
  const waiting: Props = { ...guest, roomRecording: true, unprotectedRecording: true };

  it.each(['in-call', 'done'] as const)('reads that nothing protects it, while the page still says %s', (phase) => {
    render(<Call {...waiting} phase={phase} />);
    expect(notice('warn')).toHaveTextContent('This take isn’t protected if the browser crashes');
  });

  it.each<[string, Props]>([
    ['outside a take', { roomRecording: false }],
    ['when the guest is left out of it', { notRecorded: true }],
    ['on the host’s page', { role: 'host' }],
  ])('reads nothing of it %s', (_when, props) => {
    render(<Call {...waiting} {...props} />);
    expect(words().join()).not.toContain('protected');
  });
});

describe('what the red notice and the alarm leave out', () => {
  const take = { phase: 'recording' as const, role: 'guest' as const, safeCopy: true, hostName: 'Maya', recordingWho: null };
  it.each(['no-crash-copy', 'no-wav', 'send-later-refused'] as const)('%s', (recordingReason) => {
    const facts = { ...take, recordingError: 'Something.', recordingReason, recording: true, guestInTake: false, ownCopy: null, who: null, folderName: null, backupUnsent: false, backupTransfers: [] };
    expect(drawnProblem(facts)).toBeNull();
    expect(drawnProblem({ ...facts, recordingReason: 'guest-part' })).not.toBeNull();
  });

  const RAW = 'The uncompressed audio channel did not open — recording video only.';
  it.each<[string, Props, string]>([
    ['a guest', guest, 'Studio audio isn’t reaching MayaYour video is still recording, without the separate studio audio file.Dismiss'],
    ['a guest whose host has no name', { ...guest, hostName: null }, 'Studio audio isn’t reaching the hostYour video is still recording, without the separate studio audio file.Dismiss'],
    ['the host', {}, `${RAW}Dismiss`],
  ])('warns %s in amber of a studio audio file that is missing', async (_who, props, text) => {
    const page = { ...props, phase: 'recording' as const, recordingError: RAW, recordingReason: 'no-wav' as const, quietProblems: { 'no-wav': RAW } };
    const { container, rerender } = render(<Call {...page} />);
    expect(words()).toEqual([text]);
    expect(await axe(container)).toHaveNoViolations();
    dismiss(notice('warn'));
    expect(words()).toEqual([]);
    rerender(<Call {...page} recordingError={null} recordingReason={null} quietProblems={{}} />);
    rerender(<Call {...page} />);
    expect(words()).toEqual([text]);
    // "Still recording" is over with the take.
    rerender(<Call {...page} phase="finalizing" />);
    expect(notices('warn')).toEqual([]);
  });

  it('shows a lost crash copy and a missing audio file beside each other, and beside a red problem', () => {
    const both: Props = { phase: 'recording', unprotectedRecording: true, quietProblems: { 'no-wav': RAW } };
    const { rerender } = render(<Call {...both} recordingError="Memory only." recordingReason="no-crash-copy" />);
    const amber = ['This take isn’t protected if the browser crashesKeep this tab open until the take ends.Dismiss', `${RAW}Dismiss`];
    expect(words()).toEqual(amber);
    rerender(<Call {...both} recordingError="Disk full." recordingReason="disk-full" />);
    expect(notices('warn').map((n) => n.textContent)).toEqual(amber);
    expect(notice('alert')).toHaveTextContent('Disk full');
  });

  it('says quietly that this browser cannot send later, each time it is refused', async () => {
    const REFUSED = 'This browser can’t send later. It sends your recording while it records.';
    const sentAway = vi.fn();
    const page = (quietProblems: QuietProblems) => (
      <>
        <Announcer />
        <Call {...guest} quietProblems={quietProblems} onDismissSendLaterRefused={sentAway} />
      </>
    );
    const { rerender } = render(page({}));
    const said = spoken();
    for (const times of [1, 2]) {
      rerender(page({ 'send-later-refused': REFUSED }));
      await laterTick();
      expect(notice('toast').textContent).toBe(`${REFUSED}Dismiss`);
      expect(notices('alert')).toEqual([]);
      expect(said().map((words) => words.trim())).toEqual(Array(times).fill(REFUSED));
      dismiss(notice('toast'));
      expect(sentAway).toHaveBeenCalledTimes(times);
      rerender(page({}));
      await laterTick();
      expect(words()).toEqual([]);
    }
  });
});

describe('a person the host muted', () => {
  it('turns the microphone back on from the notice, as the key does', () => {
    const onToggleMic = vi.fn();
    const { rerender } = render(<Call {...guest} onToggleMic={onToggleMic} />);
    rerender(<Call {...guest} hostMuted onToggleMic={onToggleMic} />);
    expect(screen.getByRole('button', { name: 'Muted, turn on microphone' })).toBeInTheDocument();
    expect(notice('warn').querySelector('bdi')).toHaveTextContent('Maya');
    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(onToggleMic.mock.calls).toEqual([[true]]);
    expect(screen.getByRole('button', { name: 'Mic, turn off microphone' })).toBeInTheDocument();
    rerender(<Call {...guest} onToggleMic={onToggleMic} />);
    expect(notices('warn')).toEqual([]);
  });

  it.each<[string, Props, string]>([
    ['recorded in a take', { phase: 'recording', roomRecording: true }, 'Your recording is silent until you unmute.'],
    ['in the call', {}, 'Unmute when you want to speak.'],
    ['left out of a take', { roomRecording: true, notRecorded: true }, 'Unmute when you want to speak.'],
  ])('reads what it means: %s', (_when, props, text) => {
    render(<Call {...guest} hostMuted {...props} />);
    expect(notice('warn').textContent).toBe(`Maya muted your microphone${text}UnmuteDismiss`);
  });

  it('gives the focus to the microphone key when the pressed button goes, and takes it from nothing else', () => {
    const { rerender } = render(<Call {...guest} hostMuted />);
    const unmute = screen.getByRole('button', { name: 'Unmute' });
    unmute.focus();
    fireEvent.click(unmute);
    rerender(<Call {...guest} />);
    expect(screen.getByRole('button', { name: 'Mic, turn off microphone' })).toHaveFocus();

    rerender(<Call {...guest} hostMuted />);
    const chat = screen.getByRole('button', { name: 'Chat' });
    chat.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(chat).toHaveFocus();
  });

  it('gives it to the stage where the bar is hidden', () => {
    const { rerender } = render(<Call {...guest} hostMuted />);
    vi.spyOn(screen.getByRole('button', { name: 'Muted, turn on microphone' }), 'focus').mockImplementation(() => {});
    const unmute = screen.getByRole('button', { name: 'Unmute' });
    unmute.focus();
    fireEvent.click(unmute);
    rerender(<Call {...guest} />);
    expect(screen.getByTestId('stage-main')).toHaveFocus();
  });

  it('sends the notice away until the next time', () => {
    const { rerender } = render(<Call {...guest} hostMuted />);
    dismiss(notice('warn'));
    rerender(<Call {...guest} hostMuted phase="recording" />);
    expect(notices('warn')).toEqual([]);
    rerender(<Call {...guest} />);
    rerender(<Call {...guest} hostMuted />);
    expect(notice('warn')).toHaveTextContent('Maya muted your microphone');
  });
});

describe('incoming video that is off', () => {
  it.each<[string, Props, string]>([
    ['a host who records', {}, 'Your recording isn’t affected.'],
    ['a host whose browser cannot', { canRecord: false }, 'You still hear everyone.'],
    ['a guest', guest, 'Your recording isn’t affected.'],
    ['a guest set as not recorded', { ...guest, notRecorded: true }, 'You still hear everyone.'],
    ['a guest whose browser cannot record', { ...guest, recordBlocked: true }, 'You still hear everyone.'],
    ['a producer', { ...guest, role: 'producer' }, 'You still hear everyone.'],
  ])('speaks of a recording only to one who is recorded: %s', (_who, props, text) => {
    render(<Call {...props} incomingVideoOff />);
    expect(words()).toContain(`Incoming video is off. ${text}Show video`);
  });
});

describe('notices that come and go', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it('takes "Saved" away after 8 seconds, and tells the page', () => {
    const onDismissTakeNotice = vi.fn();
    const saved = { take: 1, saved: 4, total: 4, missing: [], syncSaved: true };
    const { rerender } = render(<Call takeNotice={saved} onDismissTakeNotice={onDismissTakeNotice} />);
    expect(words()).toEqual(['Saved 4 files to your folder.']);
    pass(7999);
    expect(onDismissTakeNotice).not.toHaveBeenCalled();
    pass(1);
    expect(onDismissTakeNotice).toHaveBeenCalledTimes(1);

    // What is missing stays.
    rerender(<Call takeNotice={{ ...saved, missing: ['a.mp4'], saved: 3 }} onDismissTakeNotice={onDismissTakeNotice} />);
    pass(20_000);
    expect(notice('alert')).toHaveTextContent('Saved 3 of 4 files');
    expect(onDismissTakeNotice).toHaveBeenCalledTimes(1);
  });

  const hand = (peerId: string, name: string | null, handRaised = true) => ({
    ...bobPeer,
    peerId,
    name,
    presence: { micOn: true, camOn: true, screenSharing: false, handRaised },
  });

  it.each(['host', 'guest', 'producer'] as const)('shows a %s each hand that goes up for 8 seconds, by first name', (role) => {
    const { rerender } = render(<Call role={role} remotePeers={[hand('p-ana', 'Ana Lee'), hand('p-sam', 'Sam', false)]} />);
    expect(words()).toEqual(['Ana raised a hand']);
    expect(notice('toast').querySelector('bdi')).toHaveTextContent('Ana');
    pass(5000);
    rerender(<Call role={role} remotePeers={[hand('p-ana', 'Ana Lee'), hand('p-sam', 'Sam')]} />);
    pass(3000);
    expect(words()).toEqual(['Sam raised a hand']);
    pass(5000);
    expect(words()).toEqual([]);

    // Down and up again is a new hand.
    rerender(<Call role={role} remotePeers={[hand('p-ana', 'Ana Lee', false), hand('p-sam', 'Sam')]} />);
    rerender(<Call role={role} remotePeers={[hand('p-ana', 'Ana Lee'), hand('p-sam', 'Sam')]} />);
    expect(words()).toEqual(['Ana raised a hand']);
    rerender(<Call role={role} remotePeers={[hand('p-ana', 'Ana Lee', false), hand('p-sam', 'Sam')]} />);
    expect(words()).toEqual([]);
  });

  it('tells two people of one name apart, and shows none for this person’s own hand', () => {
    const { rerender } = render(<Call handRaised remotePeers={[hand('p-1', 'Sam')]} />);
    pass(8000);
    expect(words()).toEqual([]);
    rerender(<Call handRaised remotePeers={[hand('p-1', 'Sam'), hand('p-2', 'Sam')]} />);
    expect(words()).toEqual(['Sam raised a hand']);
  });

  it('says a hand once, in one live region', async () => {
    const page = (props: Props) => (
      <>
        <Announcer />
        <Call {...props} />
      </>
    );
    const { rerender } = render(page({ remotePeers: [hand('p-ana', 'Ana', false)] }));
    const said = spoken();
    rerender(page({ remotePeers: [hand('p-ana', 'Ana')] }));
    await laterTick();
    rerender(page({ remotePeers: [hand('p-ana', 'Ana')], messages: [] }));
    await laterTick();
    expect(said()).toEqual(['Ana raised a hand']);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent('Ana');
  });
});

describe('a device that struggles', () => {
  it('can send the warning away, and then reads only what is on', async () => {
    vi.useFakeTimers();
    try {
      let lost = 0;
      const readLoad = vi.fn(async () => ({ audioDroppedMs: (lost += 150), cpuLimited: false }));
      const { rerender } = render(<Call phase="recording" readLoad={readLoad} />);
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
      dismiss(notice('warn'));
      expect(words()).toEqual([]);
      // The mode starts the watch again, so what is still wrong is said again.
      rerender(<Call phase="recording" readLoad={readLoad} lowPower />);
      expect(words()).toEqual(['Low-power mode is on. Others see you in lower quality.Turn off']);
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
      expect(notice('warn')).toHaveTextContent('This device is still struggling');
      dismiss(notice('warn'));
      expect(words()).toEqual(['Low-power mode is on. Others see you in lower quality.Turn off']);
    } finally {
      vi.useRealTimers();
    }
  });
});

it('passes axe with an amber, a quiet, a waiting and a red notice in the tray at once', async () => {
  const file: BackupTransfer = { id: 'f', kind: 'file', size: 2_000_000, status: 'offered', percent: 0, name: 'notes.pdf' };
  const { container } = render(
    <Call
      {...guest}
      phase="recording"
      hostMuted
      unprotectedRecording
      incomingVideoOff
      recordingError="Something else"
      recordingReason="failed"
      backupTransfers={[file]}
    />
  );
  expect(new Set(notices().map((n) => n.dataset.kind))).toEqual(new Set(['alert', 'warn', 'toast']));
  expect(await axe(container)).toHaveNoViolations();
});
