import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { StatusLine } from '@/components/StatusLine';
import type { SyncReportData } from '@/lib/sync-report';
import { takeCheck } from '@/lib/take-words';
import { axe } from './helpers/axe';
import { baseProps, doneProps, guestFile, takeEntry, takeLine, takeSummary } from './helpers/call-stage';

afterEach(() => vi.unstubAllGlobals());

const bar = () => screen.getByTestId('status-bar');
const failed = takeEntry({ verdict: 'failed', files: 0 });
const failedSave = { ...baseProps, phase: 'done' as const, take: 2, takes: [takeEntry({ take: 1 }), failed] };
const downloads = () =>
  within(bar())
    .getAllByRole('link')
    .map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('download')]);

describe('StatusLine that a press opens something with', () => {
  it('is one button that says whether that is open', async () => {
    const onPress = vi.fn();
    const line = (open: boolean) => <StatusLine dot="rec" text="Take 4 needs attention" press={{ open, onPress }} />;
    const { container, rerender } = render(line(false));
    const button = screen.getByRole('button', { name: 'Take 4 needs attention' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    // Red with a mark in it, so that it is not told by colour alone.
    expect(button.querySelector('.bg-rec')).toHaveTextContent('!');
    // 44 px to tap on a phone.
    expect(button).toHaveClass('min-h-11');
    fireEvent.click(button);
    expect(onPress).toHaveBeenCalledTimes(1);
    rerender(line(true));
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('CallStage: the host’s line after a take', () => {
  it('opens and closes the panel, and says how the take went', () => {
    render(<CallStage {...doneProps} />);
    expect(takeLine()).toHaveTextContent('Take 2 saved');
    expect(takeLine().querySelector('.bg-ok')).not.toBeNull();
    expect(takeLine()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(takeLine());
    expect(screen.queryByTestId('summary-column')).toBeNull();
    expect(takeLine()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(takeLine());
    expect(screen.getByTestId('summary-column')).toBeInTheDocument();
  });

  it('is green for files that are only not verified, and red for one that is not whole', () => {
    const { rerender } = render(<CallStage {...doneProps} takes={[takeEntry({ verdict: 'saved' })]} />);
    expect(takeLine()).toHaveTextContent('Take 2 saved');
    rerender(<CallStage {...doneProps} takes={[takeEntry({ verdict: 'attention' })]} />);
    expect(takeLine()).toHaveTextContent('Take 2 needs attention');
    expect(takeLine().querySelector('.bg-rec')).not.toBeNull();
  });

  // The last copy of sync.json can live in this tab.
  it('is red while the sync file is only in this tab, and leads to its download with the panel closed', () => {
    render(<CallStage {...doneProps} sidecarFiles={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(takeLine()).toHaveTextContent('Take 2 needs attention');
    expect(screen.queryByRole('link', { name: 'Download sync.json' })).toBeNull();
    fireEvent.click(takeLine());
    expect(screen.getByRole('link', { name: 'Download sync.json' })).toHaveAttribute('href', 'blob:sync');
  });

  it('goes while somebody in the room records', () => {
    render(<CallStage {...doneProps} roomRecording />);
    expect(bar()).not.toHaveTextContent(/saved/);
  });

  it('copies the plain room link, whatever else is in the address', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: 'test', clipboard: { writeText } });
    const before = location.href;
    history.replaceState(null, '', '/r/my-show/?as=host#passcode=1234');
    try {
      const summary: SyncReportData = {
        ...takeSummary,
        fileList: [{ name: 'guest_1.mp4', kind: 'video', participant: 'Bob', verdict: { status: 'incomplete', text: 'Incomplete.' } }],
      };
      render(<CallStage {...doneProps} summary={summary} takes={[takeEntry(takeCheck(summary, false))]} />);
      await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Copy a message for Bob' })));
      expect(writeText.mock.calls[0]![0]).toContain(`Open ${location.origin}/r/my-show/ in the same browser`);
      expect(writeText.mock.calls[0]![0]).not.toMatch(/1234|passcode|\?/);
    } finally {
      history.replaceState(null, '', before);
    }
  });
});

describe('CallStage: a take whose save failed', () => {
  const held = {
    backupUrl: 'blob:backup',
    wavBackupUrl: 'blob:wav',
    lastTakeBackups: [guestFile({ url: 'blob:s1' })],
  };

  it('keeps every download behind the line, under this take’s number, and tells which was pressed', async () => {
    const onBackupDownloaded = vi.fn();
    const { container } = render(<CallStage {...failedSave} {...held} onBackupDownloaded={onBackupDownloaded} />);
    const list = within(bar()).getByText('Not fully saved', { selector: 'summary *' }).closest('details')!;
    expect(list.open).toBe(false);
    expect(list).toHaveTextContent('Saving didn’t finish.');
    expect(list.querySelector('ul')).toHaveClass('max-sm:[&_a]:min-h-11');
    expect(screen.queryByTestId('summary-column')).toBeNull();
    expect(downloads()).toEqual([
      ['Download your backup', 'blob:backup', 'openmeet-abc-defg-hij-take2-backup-alice.mp4'],
      ['Download your WAV backup', 'blob:wav', 'openmeet-abc-defg-hij-take2-backup-alice.wav'],
      ['Download your screen backup', 'blob:s1', 'openmeet-abc-defg-hij-take2-backup-screen-alice.mp4'],
    ]);
    for (const link of within(list).getAllByRole('link')) {
      link.addEventListener('click', (e) => e.preventDefault());
      fireEvent.click(link);
    }
    expect(onBackupDownloaded.mock.calls).toEqual([['blob:backup'], ['blob:wav'], ['blob:s1']]);
    list.open = true;
    expect(await axe(container)).toHaveNoViolations();
  });

  it('is green once the take was saved after all, and keeps the links', () => {
    const saved = [takeEntry({ take: 1 }), takeEntry({ verdict: 'saved' })];
    const { rerender } = render(<CallStage {...failedSave} {...held} takes={saved} />);
    expect(within(bar()).getByText('Take 2 saved', { selector: 'summary *' })).toBeInTheDocument();
    expect(bar()).not.toHaveTextContent('Saving didn’t finish.');
    expect(downloads()).toHaveLength(3);
    rerender(<CallStage {...failedSave} takes={saved} />);
    expect(within(bar()).getByText('Take 2 saved').closest('details')).toBeNull();
  });

  it('does not say the take before it instead, when the failed one has no entry', () => {
    render(<CallStage {...failedSave} takes={[takeEntry({ take: 1 })]} />);
    expect(bar()).toHaveTextContent('Not fully saved');
    expect(bar()).not.toHaveTextContent('Take 1');
  });
});

describe('CallStage: the take’s panel with each outcome', () => {
  it.each([false, true])('has nothing for axe to find, in a sheet: %s', async (narrow) => {
    vi.stubGlobal('matchMedia', (q: string) =>
      Object.assign(new EventTarget(), { matches: narrow && q === '(max-width: 639px)' })
    );
    const verdict = (status: 'complete' | 'unverified' | 'incomplete') => ({ status, text: `${status}.` });
    for (const status of ['complete', 'unverified', 'incomplete'] as const) {
      const summary: SyncReportData = {
        ...takeSummary,
        fileList: [
          { name: 'host_1.mp4', kind: 'video', verdict: verdict('complete') },
          { name: 'guest_1.mp4', kind: 'video', participant: 'Bob', verdict: verdict(status) },
        ],
        warnings: ['Bob: no WAV master'],
        commands: [{ label: 'Make it seekable', cmd: 'ffmpeg' }],
      };
      const { container, unmount } = render(
        <CallStage
          {...doneProps}
          summary={summary}
          takes={[takeEntry({ take: 1, verdict: 'failed' }), takeEntry(takeCheck(summary, false))]}
          sidecarFiles={status === 'complete' ? doneProps.sidecarFiles : null}
        />
      );
      expect(screen.queryAllByRole('dialog', { name: 'Take' })).toHaveLength(narrow ? 1 : 0);
      for (const d of container.querySelectorAll('details')) d.open = true;
      expect(await axe(container)).toHaveNoViolations();
      unmount();
    }
  });
});
