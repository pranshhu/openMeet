import { Profiler, type ComponentProps } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import type { BackupTransfer } from '@/hooks/backup-return';
import { baseProps, takeSummary, doneProps, bobPeer, patPeer, guestFile, AT_1405, AT_1420, takeEntry } from './helpers/call-stage';
import { axe } from './helpers/axe';
import { notice } from './helpers/notices';

describe('CallStage layout', () => {
  it("puts the guest's recording hint above the stage, not over it", () => {
    render(
      <CallStage
        {...baseProps}
        role="guest"
        canRecord={false}
        recordUnavailableReason="The host starts the recording for everyone — you’ll be captured automatically."
      />
    );
    const hint = screen.getByText(/The host starts the recording/);
    const column = screen.getByTestId('stage-column');
    expect(column.contains(hint)).toBe(false);
    expect(hint.compareDocumentPosition(column) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('has its three columns from a width that grows with the text, or a line of large words has no room beside the badge', () => {
    render(<CallStage {...baseProps} />);
    // 861px at the usual text size.
    expect(screen.getByTestId('status-bar')).toHaveClass('min-[53.8125rem]:grid', 'min-[53.8125rem]:px-14');
  });

  it('keeps the width of the whole room name in its three columns, so that a long badge wraps beside it', () => {
    render(<CallStage {...baseProps} slug="the-long-name-of-a-weekly-show" role="producer" canRecord={false} />);
    expect(screen.getByTestId('status-bar')).toHaveClass('min-[53.8125rem]:grid-cols-[minmax(min-content,1fr)_auto_1fr]');
    // Without it the least width of a name is that of its longest part between two hyphens.
    expect(screen.getByText('the-long-name-of-a-weekly-show')).toHaveClass('whitespace-nowrap');
  });

  // A permanent pill between the status bar and the stage cost the guest a
  // row for the whole call and looked like the yellow warnings.
  it("puts the guest's recording hint in the status bar, not in a pill of its own", () => {
    render(
      <CallStage
        {...baseProps}
        role="guest"
        canRecord={false}
        recordUnavailableReason="The host starts the recording for everyone — you’ll be captured automatically."
      />
    );
    const hint = screen.getByText(/The host starts the recording/);
    expect(screen.getByTestId('status-bar').contains(hint)).toBe(true);
    expect(hint.className).not.toMatch(/rounded-full/);
  });
});

// The host can't tell who is actually being captured until it's too
// late (playback). This label is that warning, shown before Record is pressed.
describe('CallStage recording-capability labels', () => {
  // A take with no crash copy has to say so while it runs; one that has a copy,
  // or a call that is not recording, must stay quiet.
  it('tells the host when the running take has no crash copy', async () => {
    const { container } = render(<CallStage {...baseProps} phase="recording" unprotectedRecording />);
    const line = within(screen.getByTestId('status-bar')).getByText('This take isn’t protected if the browser crashes.');
    // The notice says it, and the bar is a live region.
    expect(line.closest('[aria-live], [role="status"]')).toHaveAttribute('aria-live', 'off');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows no crash-copy line for a protected take or outside a take', () => {
    const { rerender } = render(<CallStage {...baseProps} phase="recording" />);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(
      'protected if the browser crashes'
    );
    rerender(<CallStage {...baseProps} phase="in-call" unprotectedRecording />);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(
      'protected if the browser crashes'
    );
  });

  it('shows no crash-copy line when finalizing or done even if unprotected', () => {
    const { rerender } = render(
      <CallStage {...baseProps} phase="finalizing" unprotectedRecording />
    );
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(
      'protected if the browser crashes'
    );
    rerender(<CallStage {...baseProps} phase="done" unprotectedRecording />);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(
      'protected if the browser crashes'
    );
  });

  // The warning belongs after the marker count, so a marker and a lost crash
  // copy read in the order they matter, not the other way round.
  it('keeps the crash-copy line after the marker count', () => {
    render(<CallStage {...baseProps} phase="recording" markerCount={1} unprotectedRecording />);
    const bar = screen.getByTestId('status-bar');
    const markers = within(bar).getByText('1 marker');
    const line = within(bar).getByText(/protected if the browser crashes/);
    expect(markers.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows guest role-appropriate copy without host-only file count', () => {
    render(<CallStage {...baseProps} role="guest" phase="done" />);
    expect(screen.getByText('Your recording reached the host')).toBeInTheDocument();
    expect(screen.queryByText(/Saved — \d+ files/)).toBeNull();
    expect(screen.queryByText(/Saved — two files/)).toBeNull();
  });

  // A guest can't see the host's disk, and the drain can give up at its cap:
  // "Saved" there was a promise the app couldn't keep, and gave no reason to
  // send the backup that holds the rest.
  it('tells a guest whose last seconds may not have arrived to download their backup', () => {
    render(<CallStage {...baseProps} role="guest" phase="done" backupUnsent backupUrl="blob:backup" />);
    fireEvent.click(screen.getByRole('button', { name: 'Your recording may not have reached the host' }));
    expect(screen.queryByText(/recording reached the host/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Download your backup' })).toBeInTheDocument();
  });

  it('hides the Saved status line on a guest while roomRecording is still true', () => {
    render(<CallStage {...baseProps} role="guest" phase="done" roomRecording={true} />);
    expect(screen.getByText('Recording')).toBeInTheDocument();
    expect(screen.queryByText(/reached the host/)).toBeNull();
    expect(screen.queryByText(/Saved —/)).toBeNull();
  });
});

describe('CallStage initial device state from stream', () => {
  it('producer in-call copy says watching and not recorded, with no "you will be captured" claim', () => {
    render(<CallStage {...baseProps} role="producer" canRecord={false} />);
    expect(within(screen.getByTestId('status-bar')).getByText('You’re watching · camera and voice not recorded')).toBeInTheDocument();
    expect(screen.queryByText(/you.ll be captured automatically/i)).toBeNull();
  });

  it('shows WAV backup link only when wavBackupUrl is provided in done phase', () => {
    const { rerender } = render(
      <CallStage
        {...baseProps}
        phase="done"
        backupUrl="blob:backup"
        wavBackupUrl={null}
      />
    );
    expect(screen.getByText('Download your backup')).toBeInTheDocument();
    expect(screen.queryByText('Download your WAV backup')).toBeNull();

    rerender(
      <CallStage
        {...baseProps}
        phase="done"
        backupUrl="blob:backup"
        wavBackupUrl="blob:wav-backup"
      />
    );
    const wavLink = screen.getByText('Download your WAV backup').closest('a')!;
    expect(wavLink).toBeInTheDocument();
    expect(wavLink.getAttribute('href')).toBe('blob:wav-backup');
    // Named for the room and whose copy it is, so backups sent to the host
    // don't all arrive as backup.wav.
    expect(wavLink.getAttribute('download')).toBe('openmeet-abc-defg-hij-backup-alice.wav');
  });

  it('keeps a name written with combining marks whole in the download name', () => {
    render(
      <CallStage {...baseProps} phase="done" localName="प्रांशु" backupUrl="blob:backup" wavBackupUrl="blob:wav-backup" />
    );
    expect(screen.getByRole('link', { name: 'Download your WAV backup' }).getAttribute('download')).toBe(
      'openmeet-abc-defg-hij-backup-प्रांशु.wav'
    );
  });

  it('falls back to the role in the download name when the name has nothing usable', () => {
    render(
      <CallStage {...baseProps} phase="done" role="guest" localName="😀" backupUrl="blob:backup" wavBackupUrl="blob:wav-backup" />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Your recording/ }));
    expect(screen.getByRole('link', { name: 'Download your WAV backup' }).getAttribute('download')).toBe(
      'openmeet-abc-defg-hij-backup-guest.wav'
    );
  });
});

describe('CallStage after a take', () => {
  // A finalize that threw used to hold 'finalizing' for good, with Leave off.
  it('says saving did not finish, keeps the backup to hand, and lets the host leave', async () => {
    const onLeave = vi.fn();
    const props = {
      ...baseProps,
      phase: 'done' as const,
      recordingError: 'Saving didn’t finish (disk full). Some files in your recording folder may be incomplete.',
      recordingReason: 'save-failed' as const,
      backupUrl: 'blob:backup',
      onLeave,
    };
    const offer = { take: 2, canResume: false, failed: 'NotFoundError: The folder is gone', lengthMs: 751_000 };
    const { container, rerender } = render(<CallStage {...props} resumeOffer={offer} />);
    const bar = screen.getByTestId('status-bar');
    const line = () => within(bar).getByText('Not fully saved', { selector: 'summary *' });
    const details = () => line().closest('details')!;
    expect(bar).toHaveTextContent('Stopped00:12:31·Take 2');
    expect(bar).not.toHaveTextContent(/Saved/);
    expect(screen.queryByTestId('track-health')).toBeNull();
    fireEvent.click(line());
    expect(details().open).toBe(true);
    const reason = within(details()).getByText('NotFoundError: The folder is gone');
    expect(reason).toHaveClass('font-mono');
    expect(reason.parentElement).toHaveTextContent('Details');
    expect(reason.closest('[aria-live="off"]')).toHaveClass('absolute', 'z-60');
    expect(within(details()).getByRole('link', { name: 'Download your backup' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    // Left for later, or with nothing kept: nothing says how long the take was.
    rerender(<CallStage {...props} />);
    expect(details()).toHaveTextContent('disk full');
    expect(bar).not.toHaveTextContent('Stopped');

    // Saved from its crash copy.
    const whole = [{ take: 1, startedAt: 0, durationMs: 751_000, discarded: false, files: 2, verdict: 'saved' as const, trouble: [] }];
    rerender(<CallStage {...props} takes={whole} recordingError={null} recordingReason={null} takeNotice={{ take: 1, saved: 2, total: 2, missing: [], syncSaved: true }} />);
    expect(within(bar).queryByText('Not fully saved')).toBeNull();
    expect(within(bar).getByText('Take 1 saved', { selector: 'summary *' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download your backup' })).toBeInTheDocument();
    const leave = screen.getByRole('button', { name: 'Leave call' });
    expect(leave).not.toHaveAttribute('aria-disabled');
    fireEvent.click(leave);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('says after a reload that an interrupted take is not saved yet, with its number and no length', async () => {
    const { container, rerender } = render(<CallStage {...baseProps} resumeOffer={{ take: 3, canResume: false }} />);
    const bar = screen.getByTestId('status-bar');
    expect(bar).toHaveTextContent('Stopped·Take 3');
    expect(bar).not.toHaveTextContent('Ready to record');
    const line = within(bar).getByText('Not saved yet', { selector: 'summary *' });
    fireEvent.click(line);
    expect(within(line.closest('details')!).getByText('Take 3 is kept in this browser.')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...baseProps} resumeOffer={null} />);
    expect(bar).toHaveTextContent('Ready to record');
    expect(within(bar).queryByText('Not saved yet')).toBeNull();
  });

  // The panel holds the host's downloads; the bar only gives the verdict.
  it("keeps the host's status line to the verdict, with downloads named for the room and take", () => {
    render(<CallStage {...doneProps} sidecarFiles={null} />);
    const bar = screen.getByTestId('status-bar');
    expect(bar).toHaveTextContent('Take 2 needs attention');
    expect(bar.querySelector('a')).toBeNull();
    expect(screen.getByRole('link', { name: 'Download sync.json' }).getAttribute('download')).toBe(
      'openmeet-abc-defg-hij-take2-sync.json'
    );
    expect(screen.getByRole('link', { name: 'Download your backup' }).getAttribute('download')).toBe(
      'openmeet-abc-defg-hij-take2-backup-alice.mp4'
    );
  });

  it.each(['host', 'guest'] as const)('shows the %s how long the take has been running', async (role) => {
    vi.useFakeTimers();
    try {
      const { container } = render(<CallStage {...baseProps} role={role} phase="recording" />);
      expect(screen.getByRole('timer')).toHaveTextContent(/^00:00:00$/);
      act(() => {
        vi.advanceTimersByTime(65_000);
      });
      expect(screen.getByRole('timer')).toHaveTextContent(/^00:01:05$/);
      vi.useRealTimers();
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Elapsed', () => {
  it('counts from when the take began, also when it is drawn later, as after a resume', () => {
    vi.useFakeTimers();
    try {
      render(<CallStage {...baseProps} phase="recording" takeStartedAt={Date.now() - 754_000} />);
      expect(screen.getByRole('timer')).toHaveTextContent(/^00:12:34$/);
      act(() => void vi.advanceTimersByTime(2_000));
      expect(screen.getByRole('timer')).toHaveTextContent(/^00:12:36$/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('CallStage mic warning', () => {
  it('causes no extra render when a take starts with nothing dismissed', async () => {
    let commits = 0;
    const { rerender } = await act(async () =>
      render(
        <Profiler id="cs" onRender={() => { commits += 1; }}>
          <CallStage {...baseProps} phase="in-call" />
        </Profiler>
      )
    );
    commits = 0;
    await act(async () => {
      rerender(
        <Profiler id="cs" onRender={() => { commits += 1; }}>
          <CallStage {...baseProps} phase="recording" />
        </Profiler>
      );
    });
    expect(commits).toBe(1);
  });
});

describe('CallStage track panel', () => {
  const read = () => [{ key: 'own:camera', track: 'camera' as const, bytes: 1_500_000 }];

  // The screen's backup is fed by the recorder that writes its file, so it is no better than the file.
  it.each([
    ['your own camera', { key: 'own:camera', track: 'camera' as const }, 'Check your track', true],
    ['your own microphone', { key: 'own:wav', track: 'wav' as const }, 'Check your track', true],
    ['your own shared screen', { key: 'own:screen', track: 'screen' as const }, 'Check your track', false],
    ['a guest’s camera', { key: 'g:camera', track: 'camera' as const, who: 'Bob', peerId: 'p-bob' }, 'Check Bob’s track', false],
  ])('after “no data” on %s, tells the page of trouble only where the backup can be better', (_what, track, line, told) => {
    vi.useFakeTimers();
    try {
      const onTakeTrouble = vi.fn();
      const stalled = () => [{ ...track, bytes: 0 }];
      render(<CallStage {...baseProps} phase="recording" readTrackHealth={stalled} onTakeTrouble={onTakeTrouble} />);
      act(() => void vi.advanceTimersByTime(14_000));
      expect(onTakeTrouble).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(3_000));
      expect(screen.getByTestId('track-health')).toHaveTextContent(line);
      expect(onTakeTrouble.mock.calls.length > 0).toBe(told);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says in red who dropped, unless a file of the host’s own is bad', () => {
    vi.useFakeTimers();
    try {
      let bytes = 1;
      const own = () => [
        { key: 'own:camera', track: 'camera' as const, bytes: bytes++ },
        { key: 'own:wav', track: 'wav' as const, bytes: 0 },
        { key: 'g:camera', track: 'camera' as const, who: 'Ana', peerId: 'p-ana', bytes: 0 },
      ];
      render(
        <CallStage
          {...baseProps}
          phase="recording"
          remotePeers={[{ peerId: 'p-ana', name: 'Ana', stream: null, role: 'guest' }]}
          leftInTake={['Sam Rivera', 'Leo Park'].map((name) => ({ peerId: name, name, recorded: true, lost: true }))}
          readTrackHealth={own}
        />
      );
      const line = screen.getByTestId('track-health');
      expect(line).toHaveTextContent('Sam and Leo disconnected');
      expect(line.querySelector('.bg-rec')).not.toBeNull();
      act(() => void vi.advanceTimersByTime(16_000));
      expect(line).toHaveTextContent('Check your track');
    } finally {
      vi.useRealTimers();
    }
  });

  // Against the call screen the panel would be positioned against the whole
  // viewport and land off the bottom of it; the status bar is its anchor.
  it('mounts the track panel inside a status bar it is positioned against', () => {
    render(<CallStage {...baseProps} phase="recording" markerCount={2} readTrackHealth={read} />);
    const bar = screen.getByTestId('status-bar');
    expect(bar.contains(screen.getByTestId('track-health'))).toBe(true);
    expect(bar.className).toMatch(/\brelative\b/);
    expect(screen.getByText('2 markers').nextElementSibling).toBe(screen.getByTestId('track-health'));
  });

  it('mounts the track panel for a guest whose own capture is running', () => {
    render(<CallStage {...baseProps} role="guest" phase="recording" readTrackHealth={read} />);
    expect(screen.getByTestId('track-health')).toBeTruthy();
  });

  // The panel hangs from the status bar over the stage, so an alert wins only by its own layer.
  it('keeps an alert above an open track panel', async () => {
    const { container } = render(
      <CallStage
        {...baseProps}
        phase="recording"
        recordingError="The disk is full. Press End & save."
        readTrackHealth={read}
      />
    );
    expect(notice('alert')).toHaveTextContent('The disk is full. Press End & save.');
    expect(notice('alert').className).toMatch(/\bz-50\b/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('leaves the track panel unmounted while the room records and this browser does not', () => {
    render(<CallStage {...baseProps} phase="in-call" roomRecording readTrackHealth={read} />);
    expect(screen.queryByTestId('track-health')).toBeNull();
  });

  it.each(['in-call', 'finalizing', 'done'] as const)(
    'leaves the track panel unmounted outside a take (%s)',
    (phase) => {
      render(<CallStage {...baseProps} phase={phase} readTrackHealth={read} />);
      expect(screen.queryByTestId('track-health-panel')).toBeNull();
    }
  );

  // The element is absent either way (the panel itself skips a failed read), so
  // the only trace of a panel mounted without a reading is its armed timer.
  it('arms no timer for a panel that has nothing to read', () => {
    const spy = vi.spyOn(globalThis, 'setInterval');
    try {
      const bare = render(<CallStage {...baseProps} phase="recording" />);
      const elapsedOnly = spy.mock.calls.length;
      bare.unmount();
      spy.mockClear();

      const withRead = render(<CallStage {...baseProps} phase="recording" readTrackHealth={read} />);
      expect(spy.mock.calls.length).toBe(elapsedOnly + 1);
      withRead.unmount();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('CallStage status bar: the recording badge', () => {
  const bar = () => within(screen.getByTestId('status-bar'));
  const guest = {
    ...baseProps,
    role: 'guest' as const,
    canRecord: false,
    recordUnavailableReason: 'The host starts the recording — you’ll be captured automatically.',
  };
  const anyBadge = /Ready to record|record this call|records this call|\bREC\b/;

  it('tells a host who can record that the call is ready to record', async () => {
    const { container } = render(<CallStage {...baseProps} />);
    expect(bar().getByText('Ready to record')).toBeInTheDocument();
    expect(bar().queryByText('REC')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the host’s take running: REC, the clock and the take number', async () => {
    const { container } = render(<CallStage {...baseProps} phase="recording" roomRecording take={2} />);
    expect(bar().getByText('REC')).toBeInTheDocument();
    expect(bar().getByRole('timer')).toHaveTextContent(/^00:00:00$/);
    expect(bar().getByText('Take 2')).toBeInTheDocument();
    expect(bar().queryByText('Ready to record')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('tells a guest the host may record until a take has run, and that the host records from then on', async () => {
    const { container, rerender } = render(<CallStage {...guest} />);
    expect(bar().getByText('The host may record this call')).toBeInTheDocument();
    // The guest keeps the line that says how the recording starts.
    expect(bar().getByText(guest.recordUnavailableReason)).toBeInTheDocument();
    rerender(<CallStage {...guest} afterTake />);
    expect(bar().getByText('The host records this call')).toBeInTheDocument();
    expect(bar().queryByText('The host may record this call')).toBeNull();
    rerender(<CallStage {...guest} phase="done" afterTake />);
    expect(bar().getByText('The host records this call')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows a guest the take running with the clock and no take number', async () => {
    const { container } = render(<CallStage {...guest} phase="recording" roomRecording take={0} afterTake />);
    expect(bar().getByText('REC')).toBeInTheDocument();
    expect(bar().getByRole('timer')).toBeInTheDocument();
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(/Take|record this call|records this call/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the take running to a guest whose own browser does not record, without a clock', () => {
    render(<CallStage {...guest} roomRecording />);
    expect(bar().getByText('REC')).toBeInTheDocument();
    expect(bar().queryByRole('timer')).toBeNull();
  });

  it('counts down with the next Take number for the host, and keeps it after a Cancel', async () => {
    const endsAt = Date.now() + 3000;
    const { container, rerender } = render(<CallStage {...baseProps} countdownEndsAt={endsAt} />);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(/Recording starts in 3·Take 1/);
    expect(bar().getByText('3')).toHaveAttribute('aria-live', 'off');
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...baseProps} phase="done" summary={takeSummary} take={1} countdownEndsAt={endsAt} />);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(/Recording starts in 3·Take 2/);

    rerender(<CallStage {...baseProps} phase="done" summary={takeSummary} take={1} countdownEndsAt={null} />);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(/Recording starts in/);

    rerender(<CallStage {...baseProps} phase="done" summary={takeSummary} take={1} countdownEndsAt={endsAt} />);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(/Recording starts in 3·Take 2/);
  });

  it('hides Invite while counting down and brings it back when the count ends', async () => {
    const { container, rerender } = render(<CallStage {...baseProps} />);
    expect(bar().getByRole('button', { name: 'Invite' })).toBeInTheDocument();

    rerender(<CallStage {...baseProps} countdownEndsAt={Date.now() + 3000} />);
    expect(bar().queryByRole('button', { name: 'Invite' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...baseProps} countdownEndsAt={null} />);
    expect(bar().getByRole('button', { name: 'Invite' })).toBeInTheDocument();
  });

  it('counts down with no Take number for a guest, and keeps REC once a take runs', async () => {
    const endsAt = Date.now() + 3000;
    const { container, rerender } = render(<CallStage {...guest} countdownEndsAt={endsAt} />);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(/Recording starts in 3/);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(/Take/);
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...baseProps} phase="recording" take={1} countdownEndsAt={endsAt} />);
    expect(bar().getByText('REC')).toBeInTheDocument();
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(/Recording starts in/);
  });

  it('tells a producer that they are watching whenever no take runs, and shows them the take and the countdown', async () => {
    const WATCHING = 'You’re watching · camera and voice not recorded';
    const producer = { ...baseProps, role: 'producer' as const, canRecord: false, afterTake: true };
    const { container, rerender } = render(<CallStage {...producer} />);
    for (const phase of ['in-call', 'finalizing', 'done'] as const) {
      rerender(<CallStage {...producer} phase={phase} />);
      expect(bar().getByText(WATCHING)).toBeInTheDocument();
    }
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(/record this call|records this call|Saving/);
    expect(await axe(container)).toHaveNoViolations();
    rerender(<CallStage {...producer} countdownEndsAt={Date.now() + 3000} />);
    expect(screen.getByTestId('status-bar')).toHaveTextContent(/Recording starts in 3/);
    expect(bar().queryByText(WATCHING)).toBeNull();
    rerender(<CallStage {...producer} roomRecording />);
    expect(bar().getByText('REC')).toBeInTheDocument();
    expect(bar().queryByText(WATCHING)).toBeNull();
  });

  it('tells a Present-only device nothing of being captured', () => {
    const { rerender } = render(<CallStage {...guest} companion />);
    expect(screen.queryByText(/captured automatically/)).toBeNull();
    rerender(<CallStage {...guest} />);
    expect(screen.getByText(/captured automatically/)).toBeInTheDocument();
  });

  it('gives a Present-only device the guest’s words, a host’s second device too', async () => {
    const { container } = render(<CallStage {...baseProps} companion />);
    expect(bar().getByText('The host may record this call')).toBeInTheDocument();
    expect(bar().queryByText('Ready to record')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['a host who cannot record', { canRecord: false, recordBlocked: true, recordUnavailableReason: 'This browser can’t record MP4.' }],
  ])('draws no badge for %s', async (_who, props) => {
    const { container } = render(<CallStage {...baseProps} {...props} />);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(anyBadge);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['the host which take', { take: 2 }, 'Saving Take 2…'],
    ['a guest', { ...guest, take: 0 }, 'Saving…'],
  ])('tells %s is being saved, and to keep the tab open', async (_who, props, words) => {
    const { container, rerender } = render(<CallStage {...baseProps} {...props} phase="finalizing" />);
    expect(bar().getByText(words)).toBeInTheDocument();
    expect(bar().getByText('Keep this tab open')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    // Still saving while the room records the next take.
    rerender(<CallStage {...baseProps} {...props} phase="finalizing" roomRecording />);
    expect(bar().getByText('REC')).toBeInTheDocument();
    expect(bar().queryByText(words)).toBeNull();

    rerender(<CallStage {...baseProps} {...props} phase="done" />);
    expect(bar().queryByText('Keep this tab open')).toBeNull();
  });

  it('says Ready to record to a host after a take too, but not where the browser cannot record', async () => {
    const { container, rerender } = render(<CallStage {...doneProps} />);
    expect(bar().getByText('Ready to record')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    rerender(<CallStage {...doneProps} canRecord={false} />);
    expect(bar().queryByText('Ready to record')).toBeNull();
  });

  it('counts you and everyone else, but not a Present-only device', async () => {
    const cam = { peerId: 'p-cam', name: 'Bob', stream: null, role: 'guest' as const, companion: true };
    const { container, rerender } = render(<CallStage {...baseProps} />);
    expect(bar().getByText(/in the call$/).parentElement).toHaveTextContent(/^1 person in the call$/);
    rerender(<CallStage {...baseProps} remotePeers={[bobPeer, cam, patPeer]} />);
    expect(bar().getByText(/in the call$/).parentElement).toHaveTextContent(/^3 people in the call$/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says the saving copy and the script offer from the bar, out of sight, and leaves a raised hand to its notice', async () => {
    const raised = { ...bobPeer, presence: { micOn: true, camOn: true, screenSharing: false, handRaised: true } };
    const { container } = render(
      <CallStage {...guest} phase="finalizing" incomingScript="Hello" remotePeers={[raised]} />
    );
    for (const said of [
      'Saving your files. Keep this tab open.',
      'The host sent a script. Use it or ignore it in the teleprompter.',
    ]) {
      expect(bar().getByText(said)).toHaveClass('sr-only');
    }
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent('Bob');
    expect(screen.getByTestId('status-bar')).toHaveAttribute('aria-live', 'polite');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('CallStage: the backups a guest is offered after a take', () => {
  const guestDone = { ...baseProps, role: 'guest' as const, phase: 'done' as const };
  /** The links that a guest's line opens in a dialog, and a host's in the bar. */
  const links = () => {
    const bar = screen.getByTestId('status-bar');
    const line = within(bar).queryByRole('button', { name: /^Your recording/ });
    if (line) fireEvent.click(line);
    const dialog = screen.queryByRole('dialog', { name: 'Your safety copy' });
    return within(dialog ?? bar)
      .queryAllByRole('link')
      .map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('download')]);
  };

  it('offers each shared screen of the last take, numbered from the second on', async () => {
    const { container } = render(
      <CallStage
        {...guestDone}
        backupUrl="blob:camera"
        lastTakeBackups={[
          guestFile({ url: 'blob:camera', kind: 'camera' }),
          guestFile({ url: 'blob:s1' }),
          guestFile({ url: 'blob:s2' }),
        ]}
      />
    );
    expect(links()).toEqual([
      ['Download your backup', 'blob:camera', 'openmeet-abc-defg-hij-backup-alice.mp4'],
      ['Download your screen backup', 'blob:s1', 'openmeet-abc-defg-hij-backup-screen-alice.mp4'],
      ['Download your screen backup (2)', 'blob:s2', 'openmeet-abc-defg-hij-backup-screen-alice-2.mp4'],
    ]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('offers the files of an earlier take, also when the last one left none', () => {
    render(
      <CallStage
        {...guestDone}
        earlierTakeBackups={[
          guestFile({ url: 'blob:c', kind: 'camera' }),
          guestFile({ url: 'blob:w', kind: 'wav' }),
          guestFile({ url: 'blob:s1' }),
          guestFile({ url: 'blob:s2' }),
        ]}
      />
    );
    expect(links()).toEqual([
      ['Download your backup of the earlier take', 'blob:c', 'openmeet-abc-defg-hij-backup-alice-1405.mp4'],
      ['Download your WAV backup of the earlier take', 'blob:w', 'openmeet-abc-defg-hij-backup-alice-1405.wav'],
      ['Download your screen backup of the earlier take', 'blob:s1', 'openmeet-abc-defg-hij-backup-screen-alice-1405.mp4'],
      ['Download your screen backup of the earlier take (2)', 'blob:s2', 'openmeet-abc-defg-hij-backup-screen-alice-2-1405.mp4'],
    ]);
  });

  it('names a host’s file of an earlier take by its time, not by the number of the last take', () => {
    render(
      <CallStage
        {...guestDone}
        role="host"
        takes={[takeEntry({ take: 2, verdict: 'failed' })]}
        earlierTakeBackups={[guestFile({ url: 'blob:c', kind: 'camera' }), guestFile({ url: 'blob:s1' })]}
      />
    );
    expect(links().map(([, , name]) => name)).toEqual([
      'openmeet-abc-defg-hij-backup-alice-1405.mp4',
      'openmeet-abc-defg-hij-backup-screen-alice-1405.mp4',
    ]);
  });

  it('says when each earlier take started once there are two of them, the oldest first', () => {
    render(
      <CallStage
        {...guestDone}
        earlierTakeBackups={[
          guestFile({ url: 'blob:late', startedAtMs: AT_1420 }),
          guestFile({ url: 'blob:early', startedAtMs: AT_1405 }),
          guestFile({ url: 'blob:early-camera', kind: 'camera', startedAtMs: AT_1405 }),
        ]}
      />
    );
    expect(links().map(([label, href]) => [label, href])).toEqual([
      ['Download your screen backup of the earlier take, 14:05', 'blob:early'],
      ['Download your backup of the earlier take, 14:05', 'blob:early-camera'],
      ['Download your screen backup of the earlier take, 14:20', 'blob:late'],
    ]);
  });

  it('no longer offers an earlier take’s file that the host saved, nor counts it as a take', () => {
    const id = 'openmeet-backup-1700000000000-abc-defg-hij.mp4';
    render(
      <CallStage
        {...guestDone}
        earlierTakeBackups={[
          guestFile({ url: 'blob:saved', kind: 'camera', transferId: id, startedAtMs: AT_1405 }),
          guestFile({ url: 'blob:left', kind: 'wav', startedAtMs: AT_1420 }),
        ]}
        backupTransfers={[
          { id, kind: 'camera', size: 4, status: 'failed', percent: 0 },
          { id, kind: 'camera', size: 4, status: 'saved', percent: 100 },
        ]}
      />
    );
    expect(links().map(([label, href]) => [label, href])).toEqual([
      ['Download your WAV backup of the earlier take', 'blob:left'],
    ]);
  });

  it('keeps the number of an earlier take’s second screen once the host saved the first one', () => {
    const id = 'openmeet-backup-screen-1700000000002-abc-defg-hij.mp4';
    render(
      <CallStage
        {...guestDone}
        earlierTakeBackups={[guestFile({ url: 'blob:s1', transferId: id }), guestFile({ url: 'blob:s2' })]}
        backupTransfers={[{ id, kind: 'screen', size: 4, status: 'saved', percent: 100 }]}
      />
    );
    expect(links()).toEqual([
      ['Download your screen backup of the earlier take (2)', 'blob:s2', 'openmeet-abc-defg-hij-backup-screen-alice-2-1405.mp4'],
    ]);
  });

  it('tells the page which file was downloaded', () => {
    const onBackupDownloaded = vi.fn();
    render(
      <CallStage
        {...guestDone}
        backupUrl="blob:camera"
        wavBackupUrl="blob:wav"
        lastTakeBackups={[guestFile({ url: 'blob:s1' })]}
        earlierTakeBackups={[guestFile({ url: 'blob:earlier' })]}
        onBackupDownloaded={onBackupDownloaded}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Your recording/ }));
    for (const link of within(screen.getByRole('dialog')).getAllByRole('link')) {
      link.addEventListener('click', (e) => e.preventDefault());
      fireEvent.click(link);
    }
    expect(onBackupDownloaded.mock.calls).toEqual([['blob:camera'], ['blob:wav'], ['blob:s1'], ['blob:earlier']]);
  });

  it('offers a host its shared screens in the panel, and here when the save failed and left no summary', () => {
    const shared = ['Download your screen backup', 'blob:s1', 'openmeet-abc-defg-hij-take2-backup-screen-alice.mp4'];
    const host = {
      ...guestDone,
      role: 'host' as const,
      takes: [takeEntry()],
      lastTakeBackups: [guestFile({ url: 'blob:s1' })],
    };
    const { rerender } = render(<CallStage {...host} />);
    expect(links()).toEqual([shared]);
    rerender(<CallStage {...host} summary={takeSummary} />);
    expect(links()).toEqual([]);
    const link = within(screen.getByTestId('summary-column')).getByRole('link', { name: shared[0]! });
    expect([link.textContent, link.getAttribute('href'), link.getAttribute('download')]).toEqual(shared);
  });
});

describe('CallStage: what a guest whose take was sent is told', () => {
  const SENT = 'Your recording reached the host';
  const UNCONFIRMED = 'Your recording may not have reached the host';
  const said = (props: Partial<ComponentProps<typeof CallStage>>) => {
    render(<CallStage {...baseProps} role="guest" phase="done" {...props} />);
    const bar = screen.getByTestId('status-bar').textContent!;
    return [SENT, UNCONFIRMED].filter((line) => bar.includes(line));
  };
  const send = (status: BackupTransfer['status'], over: Partial<BackupTransfer> = {}): BackupTransfer => ({
    id: 'openmeet-backup-1700000000000-abc-defg-hij.mp4',
    kind: 'camera',
    size: 4,
    status,
    percent: 0,
    ...over,
  });

  it('does not read that it was sent while something of this visit is unconfirmed', () => {
    expect(said({ backupUnsent: true })).toEqual([UNCONFIRMED]);
  });

  it.each(['offered', 'active', 'stalled', 'failed'] as const)(
    'does not read that it was sent while the backup of an earlier take is %s',
    (status) => {
      expect(said({ backupTransfers: [send(status)] })).toEqual([UNCONFIRMED]);
    }
  );

  it.each([
    ['every backup was saved', [send('saved')]],
    ['a backup that failed was sent again and saved', [send('failed'), send('saved')]],
    ['all that waits is a picked file', [send('offered', { id: 'file-1', kind: 'file', name: 'notes.pdf' })]],
  ])('reads that it was sent when %s', (_when, backupTransfers) => {
    expect(said({ backupTransfers })).toEqual([SENT]);
  });

  it('reads neither when this device recorded nothing in the take', () => {
    expect(said({ lastTakeRecorded: false })).toEqual([]);
  });

  it('reads no verdict on a take it was left out of, but still what the one before owes, with its download', () => {
    const leftOut = { lastTakeRecorded: false, backupUrl: 'blob:b' };
    expect(said(leftOut)).toEqual([]);
    cleanup();
    expect(said({ ...leftOut, backupUnsent: true })).toEqual([UNCONFIRMED]);
    fireEvent.click(screen.getByRole('button', { name: UNCONFIRMED }));
    expect(screen.getByRole('link', { name: 'Download your backup' })).toHaveAttribute('href', 'blob:b');
    cleanup();
    expect(said({ ...leftOut, backupTransfers: [send('offered')] })).toEqual([UNCONFIRMED]);
  });

  it('reads what is unconfirmed also when this device recorded nothing in the last take', () => {
    expect(said({ lastTakeRecorded: false, backupUnsent: true })).toEqual([UNCONFIRMED]);
  });
});
