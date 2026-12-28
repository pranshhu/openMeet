import { Profiler } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { baseProps, remoteMsg, takeSummary, doneProps, bobPeer, patPeer } from './helpers/call-stage';
import { axe } from './helpers/axe';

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
    const line = within(screen.getByTestId('status-bar')).getByRole('status');
    expect(line).toHaveTextContent('This take isn’t protected if the browser crashes.');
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
    const line = within(bar).getByRole('status');
    expect(markers.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows host the real count of saved files in the status line', () => {
    const summary4 = {
      files: { host: 'host_1.mp4', guest: 'guest_1.mp4' },
      fileList: [
        { name: 'host_1.mp4', kind: 'video' as const },
        { name: 'guest_1.mp4', kind: 'video' as const },
        { name: 'host_1.wav', kind: 'audio' as const },
        { name: 'guest_1.wav', kind: 'audio' as const },
      ],
      audioMasters: { host: 'host_1.wav', guest: 'guest_1.wav' },
      screenFiles: [],
      alignment: '',
      backupNote: '',
      integrity: { ok: true, text: 'Integrity verified' },
      warnings: [],
      markers: [],
      commands: [],
    };

    const { rerender } = render(
      <CallStage {...baseProps} role="host" phase="done" summary={summary4} />
    );
    expect(screen.getByText(/Saved — 4 files in your recording folder\./)).toBeInTheDocument();

    const summary6 = {
      ...summary4,
      fileList: [
        ...summary4.fileList,
        { name: 'guest2_1.mp4', kind: 'video' as const },
        { name: 'guest2_1.wav', kind: 'audio' as const },
      ],
    };

    rerender(<CallStage {...baseProps} role="host" phase="done" summary={summary6} />);
    expect(screen.getByText(/Saved — 6 files in your recording folder\./)).toBeInTheDocument();
  });

  it('shows guest role-appropriate copy without host-only file count', () => {
    render(<CallStage {...baseProps} role="guest" phase="done" />);
    expect(screen.getByText(/Sent to the host\./)).toBeInTheDocument();
    expect(screen.queryByText(/Saved — \d+ files/)).toBeNull();
    expect(screen.queryByText(/Saved — two files/)).toBeNull();
  });

  // A guest can't see the host's disk, and the drain can give up at its cap:
  // "Saved" there was a promise the app couldn't keep, and gave no reason to
  // send the backup that holds the rest.
  it('tells a guest whose last seconds may not have arrived to rejoin and send their backup', () => {
    render(<CallStage {...baseProps} role="guest" phase="done" drained={false} backupUrl="blob:backup" />);
    expect(
      screen.getByText(/may not have reached the host — rejoin and press Send to host on your backup, or download it/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Sent to the host/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Download your backup' })).toBeInTheDocument();
  });

  it('hides the Saved status line on a guest while roomRecording is still true', () => {
    render(<CallStage {...baseProps} role="guest" phase="done" roomRecording={true} />);
    expect(screen.getByText('Recording')).toBeInTheDocument();
    expect(screen.queryByText(/Sent to the host/)).toBeNull();
    expect(screen.queryByText(/Saved —/)).toBeNull();
  });
});

describe('CallStage initial device state from stream', () => {
  it('producer in-call copy says watching and not recorded, with no "you will be captured" claim', () => {
    render(
      <CallStage
        {...baseProps}
        role="producer"
        canRecord={false}
        recordUnavailableReason="You’re a producer — you are watching and are not recorded."
      />
    );
    expect(screen.getByText(/you are watching and are not recorded/i)).toBeInTheDocument();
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
    const wavLink = screen.getByText('Download your WAV backup');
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
    expect(screen.getByText('Download your WAV backup').getAttribute('download')).toBe(
      'openmeet-abc-defg-hij-backup-प्रांशु.wav'
    );
  });

  it('falls back to the role in the download name when the name has nothing usable', () => {
    render(
      <CallStage {...baseProps} phase="done" role="guest" localName="😀" backupUrl="blob:backup" wavBackupUrl="blob:wav-backup" />
    );
    expect(screen.getByText('Download your WAV backup').getAttribute('download')).toBe(
      'openmeet-abc-defg-hij-backup-guest.wav'
    );
  });
});

describe('CallStage chat preview pop-up and title updates', () => {
  it('prefixes document.title with the unread count while hidden and loses it when visible', () => {
    document.title = 'openMeet';
    const originalHidden = document.hidden;
    try {
      Object.defineProperty(document, 'hidden', { value: true, writable: true, configurable: true });
      const { rerender } = render(<CallStage {...baseProps} />);
      rerender(<CallStage {...baseProps} messages={[remoteMsg('One'), remoteMsg('Two')]} />);

      expect(document.title).toBe('(2) openMeet');

      Object.defineProperty(document, 'hidden', { value: false, writable: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));

      expect(document.title).toBe('openMeet');
    } finally {
      Object.defineProperty(document, 'hidden', { value: originalHidden, writable: true, configurable: true });
      document.title = 'openMeet';
    }
  });

  it('prefixes document.title with ● REC while hidden during a take, including unread count', () => {
    document.title = 'openMeet';
    const originalHidden = document.hidden;
    try {
      Object.defineProperty(document, 'hidden', { value: true, writable: true, configurable: true });
      const { rerender, unmount } = render(<CallStage {...baseProps} phase="recording" />);

      expect(document.title).toBe('● REC openMeet');

      rerender(
        <CallStage
          {...baseProps}
          phase="recording"
          messages={[remoteMsg('One'), remoteMsg('Two'), remoteMsg('Three')]}
        />
      );
      expect(document.title).toBe('● REC (3) openMeet');

      Object.defineProperty(document, 'hidden', { value: false, writable: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(document.title).toBe('openMeet');

      Object.defineProperty(document, 'hidden', { value: true, writable: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(document.title).toBe('● REC (3) openMeet');

      unmount();
      expect(document.title).toBe('openMeet');
    } finally {
      Object.defineProperty(document, 'hidden', { value: originalHidden, writable: true, configurable: true });
      document.title = 'openMeet';
    }
  });
});

describe('CallStage after a take', () => {
  // A finalize that threw used to hold 'finalizing' for good, with Leave off.
  // Without a summary the host's line said "Saved — 0 files".
  it('says saving did not finish, keeps the backup to hand, and lets the host leave', () => {
    const onLeave = vi.fn();
    render(
      <CallStage
        {...baseProps}
        phase="done"
        recordingError="Saving didn’t finish (disk full). Some files in your recording folder may be incomplete."
        backupUrl="blob:backup"
        onLeave={onLeave}
      />
    );
    const bar = screen.getByTestId('status-bar');
    expect(bar).toHaveTextContent('Saving didn’t finish.');
    expect(bar).not.toHaveTextContent(/Saved/);
    expect(screen.getByRole('link', { name: 'Download your backup' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/disk full/);
    const leave = screen.getByRole('button', { name: 'Leave call' });
    expect(leave).toBeEnabled();
    fireEvent.click(leave);
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  // The summary holds the host's downloads; the bar only gives the verdict.
  it("keeps the host's status line to the verdict, with downloads named for the room and take", () => {
    render(<CallStage {...doneProps} />);
    const bar = screen.getByTestId('status-bar');
    expect(bar).toHaveTextContent('Saved — 2 files in your recording folder.');
    expect(bar.querySelector('a')).toBeNull();
    expect(screen.getByRole('link', { name: 'Download sync.json' }).getAttribute('download')).toBe(
      'openmeet-abc-defg-hij-take2-sync.json'
    );
    expect(screen.getByRole('link', { name: 'Download your backup' }).getAttribute('download')).toBe(
      'openmeet-abc-defg-hij-take2-backup-alice.mp4'
    );
  });

  it('says saved with warnings when the take has any', () => {
    render(<CallStage {...doneProps} summary={{ ...takeSummary, warnings: ['Bob: no WAV master'] }} />);
    expect(screen.getByTestId('status-bar')).toHaveTextContent('Saved with warnings — 2 files in your recording folder.');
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

  // The panel is positioned against the status bar and paints over the
  // in-flow notices, so a banner only wins the stack by its own positioning.
  it('keeps an alert banner above an open track panel', () => {
    render(
      <CallStage
        {...baseProps}
        phase="recording"
        recordingError="The disk is full. Press End & save."
        readTrackHealth={read}
      />
    );
    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('The disk is full. Press End & save.');
    expect(banner.className).toMatch(/\brelative\b/);
    expect(banner.className).toMatch(/\bz-50\b/);
  });

  it('leaves the track panel unmounted while the room records and this browser does not', () => {
    render(<CallStage {...baseProps} phase="in-call" roomRecording readTrackHealth={read} />);
    expect(screen.queryByTestId('track-health')).toBeNull();
  });

  it.each(['in-call', 'finalizing', 'done'] as const)(
    'leaves the track panel unmounted outside a take (%s)',
    (phase) => {
      render(<CallStage {...baseProps} phase={phase} readTrackHealth={read} />);
      expect(screen.queryByTestId('track-health')).toBeNull();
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

  it('gives a Present-only device the guest’s words, a host’s second device too', async () => {
    const { container } = render(<CallStage {...baseProps} companion />);
    expect(bar().getByText('The host may record this call')).toBeInTheDocument();
    expect(bar().queryByText('Ready to record')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    ['a producer', { role: 'producer' as const, canRecord: false, recordUnavailableReason: 'You’re a producer — you are watching and are not recorded.' }],
    ['a host who cannot record', { canRecord: false, recordBlocked: true, recordUnavailableReason: 'This browser can’t record MP4.' }],
    ['a host while the take saves', { phase: 'finalizing' as const }],
    ['a host after the take', { phase: 'done' as const, summary: takeSummary }],
    ['a guest while the take saves', { ...guest, phase: 'finalizing' as const }],
  ])('draws no badge for %s', async (_who, props) => {
    const { container } = render(<CallStage {...baseProps} {...props} />);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(anyBadge);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('counts you and everyone else, but not a Present-only device', async () => {
    const cam = { peerId: 'p-cam', name: 'Bob', stream: null, role: 'guest' as const, companion: true };
    const { container, rerender } = render(<CallStage {...baseProps} />);
    expect(bar().getByText(/in the call$/).parentElement).toHaveTextContent(/^1 person in the call$/);
    rerender(<CallStage {...baseProps} remotePeers={[bobPeer, cam, patPeer]} />);
    expect(bar().getByText(/in the call$/).parentElement).toHaveTextContent(/^3 people in the call$/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says the saving copy, the script offer and the raised hands from the bar, out of sight', async () => {
    const raised = { ...bobPeer, presence: { micOn: true, camOn: true, screenSharing: false, handRaised: true } };
    const { container } = render(
      <CallStage {...guest} phase="finalizing" incomingScript="Hello" remotePeers={[raised]} />
    );
    for (const said of [
      'Sending your last few seconds to the host. Keep this tab open.',
      'The host sent a script. Use it or ignore it in the teleprompter.',
      'Hand raised: Bob',
    ]) {
      expect(bar().getByText(said)).toHaveClass('sr-only');
    }
    expect(screen.getByTestId('status-bar')).toHaveAttribute('aria-live', 'polite');
    expect(await axe(container)).toHaveNoViolations();
  });
});
