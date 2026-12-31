import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { MAX_RUNDOWN_LENGTH, loadRundown, parseRundown, saveRundown } from '@/lib/rundown';
import { axe } from './helpers/axe';
import { moreRow, openMore, pressMore } from './helpers/call-stage';

const onMark = vi.fn();

// A host who can record, in the call between takes: where a rundown is written.
const props = {
  role: 'host' as const,
  phase: 'in-call' as const,
  localStream: null,
  remoteStream: null,
  remotePeers: [],
  remoteScreenStream: null,
  localScreenStream: null,
  localName: 'Alice',
  hostName: null,
  peerName: 'Bob',
  screenSharing: false,
  canRecord: true,
  roomRecording: false,
  recordBlocked: false,
  messages: [],
  peerPresence: null,
  screenShareSupported: true,
  backupUrl: null,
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
  onMark,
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

const KEY = 'om_rundown_abc-defg-hij';
const togglePanel = () => pressMore('Rundown');
const noRow = () => {
  openMore();
  expect(screen.queryByRole('menuitemcheckbox', { name: 'Rundown' })).toBeNull();
};
const panel = () => screen.getByRole('tabpanel', { name: 'Show' });
const editor = () => screen.queryByRole('textbox', { name: 'Rundown segments' });
const current = () => within(panel()).getByRole('list', { name: 'Rundown segments' }).querySelector('[aria-current="true"]');
const next = () => within(panel()).getByRole('status');
const start = () => within(panel()).getByRole('button', { name: 'Start segment' });
const off = () => start().getAttribute('aria-disabled') === 'true';

beforeEach(() => {
  onMark.mockClear();
  localStorage.clear();
});

describe('parseRundown', () => {
  it('reads one segment per line that has text', () => {
    expect(parseRundown('  Intro \r\n\n\tInterview\n   \nQuestions').map((s) => s.name)).toEqual([
      'Intro',
      'Interview',
      'Questions',
    ]);
    expect(parseRundown('')).toEqual([]);
  });
});

describe('CallStage: the rundown', () => {
  it('is offered to a host who can record, and to nobody else', async () => {
    const { container, rerender } = render(<CallStage {...props} />);
    togglePanel();
    expect(moreRow('Rundown')).toHaveAttribute('aria-checked', 'true');
    expect(editor()).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    rerender(<CallStage {...props} role="guest" />);
    noRow();
    expect(editor()).toBeNull();
    rerender(<CallStage {...props} canRecord={false} />);
    noRow();
    expect(editor()).toBeNull();
  });

  it('keeps the rundown for the room in this browser', () => {
    const first = render(<CallStage {...props} />);
    togglePanel();
    expect(editor()).toHaveAttribute('maxlength', String(MAX_RUNDOWN_LENGTH));
    fireEvent.change(editor()!, { target: { value: 'Intro\nInterview' } });
    expect(localStorage.getItem(KEY)).toBe('Intro\nInterview');
    first.unmount();

    const again = render(<CallStage {...props} />);
    togglePanel();
    expect(editor()).toHaveValue('Intro\nInterview');
    again.unmount();

    render(<CallStage {...props} slug="other-room-xyz" />);
    togglePanel();
    expect(editor()).toHaveValue('');
    fireEvent.change(editor()!, { target: { value: 'Cold open' } });
    expect(localStorage.getItem('om_rundown_other-room-xyz')).toBe('Cold open');
    expect(localStorage.getItem(KEY)).toBe('Intro\nInterview');
  });

  it('reads back no more than the editor takes, and nothing when storage is closed', () => {
    localStorage.setItem(KEY, 'x'.repeat(MAX_RUNDOWN_LENGTH + 500));
    expect(loadRundown('abc-defg-hij')).toHaveLength(MAX_RUNDOWN_LENGTH);
    const closed = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    try {
      expect(loadRundown('abc-defg-hij')).toBe('');
    } finally {
      closed.mockRestore();
    }
    // A write the browser refuses must not reach the editor as an error.
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    try {
      expect(() => saveRundown('abc-defg-hij', 'Intro')).not.toThrow();
    } finally {
      full.mockRestore();
    }
  });

  it('marks nothing until a segment is started, then steps through them, marking each', () => {
    localStorage.setItem(KEY, 'Intro\nInterview\nQuestions');
    const { rerender } = render(<CallStage {...props} />);
    togglePanel();
    rerender(<CallStage {...props} phase="recording" />);

    // The take is running and the rundown is shown: still nothing of its own.
    expect(onMark).not.toHaveBeenCalled();
    expect(current()).toBeNull();
    // Written between takes, not during one.
    expect(editor()).toBeNull();
    expect(next()).toHaveTextContent('Next: Intro');
    const button = start();
    act(() => button.focus());

    fireEvent.click(button);
    expect(onMark).toHaveBeenCalledTimes(1);
    expect(onMark).toHaveBeenLastCalledWith('Intro');
    expect(current()).toHaveTextContent('Intro');
    expect(next()).toHaveTextContent('Next: Interview');

    fireEvent.click(button);
    expect(onMark).toHaveBeenLastCalledWith('Interview');
    expect(current()).toHaveTextContent('Interview');

    fireEvent.click(button);
    expect(onMark).toHaveBeenLastCalledWith('Questions');
    expect(current()).toHaveTextContent('Questions');
    expect(next()).toHaveTextContent('Last segment');
    // Off, and still there with the focus.
    expect(off()).toBe(true);
    expect(start()).toBe(button);
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(onMark).toHaveBeenCalledTimes(3);
  });

  it('keeps its place while hidden, and forgets it when the take ends', () => {
    localStorage.setItem(KEY, 'Intro\nInterview\nQuestions');
    const { rerender } = render(<CallStage {...props} phase="recording" />);
    togglePanel();
    fireEvent.click(start());
    fireEvent.click(start());

    togglePanel();
    expect(screen.queryByRole('tabpanel')).toBeNull();
    togglePanel();
    expect(current()).toHaveTextContent('Interview');
    // Another tool takes its place in the tab, and it is kept through that too.
    fireEvent.click(screen.getByRole('radio', { name: 'Prompter' }));
    expect(screen.queryByRole('list', { name: 'Rundown segments' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Rundown' }));
    expect(current()).toHaveTextContent('Interview');

    // The take ends and the editor is back; the next take starts from the top.
    rerender(<CallStage {...props} phase="finalizing" />);
    expect(editor()).toHaveValue('Intro\nInterview\nQuestions');
    rerender(<CallStage {...props} phase="recording" />);
    expect(current()).toBeNull();
    expect(next()).toHaveTextContent('Next: Intro');
    expect(onMark).toHaveBeenCalledTimes(2);
  });

  it('says so during a take when the room has no rundown', () => {
    render(<CallStage {...props} phase="recording" />);
    togglePanel();
    expect(
      within(panel()).getByText('No rundown for this room. Write one before the next take.')
    ).toBeInTheDocument();
    expect(within(panel()).queryByRole('button')).toBeNull();
    expect(onMark).not.toHaveBeenCalled();
  });
});

describe('parseRundown: planned lengths', () => {
  it('takes a length in minutes and seconds off the end of a line', () => {
    expect(
      parseRundown(
        'Intro 2:00\nInterview with Ana  20:30\nTop 10\nBreak 0:00\nLong one 120:00\n2:00\nOdd 1:75'
      )
    ).toEqual([
      { name: 'Intro', plannedMs: 120_000 },
      { name: 'Interview with Ana', plannedMs: 1_230_000 },
      { name: 'Top 10', plannedMs: null },
      { name: 'Break', plannedMs: null },
      { name: 'Long one', plannedMs: 7_200_000 },
      { name: '2:00', plannedMs: null },
      { name: 'Odd 1:75', plannedMs: null },
    ]);
  });
});

describe('CallStage: the rundown’s timers', () => {
  const clock = () => within(panel()).getByRole('timer');

  it('says how many segments it read and how long they are planned to run', () => {
    render(<CallStage {...props} />);
    togglePanel();
    const count = () => within(panel()).queryByText(/^\d+ segments?\b/);
    expect(within(panel()).getByText(/end a line with its planned length, like 2:00/)).toBeInTheDocument();
    expect(count()).toBeNull();

    fireEvent.change(editor()!, { target: { value: 'Intro' } });
    expect(count()).toHaveTextContent(/^1 segment$/);
    fireEvent.change(editor()!, { target: { value: 'Intro 2:00\nInterview 20:00\nQuestions' } });
    expect(count()).toHaveTextContent(/^3 segments, 22:00 planned$/);
  });

  it('counts the running segment against its planned length, and says by how much it is over', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem(KEY, 'Intro 0:30\nInterview');
      render(<CallStage {...props} phase="recording" />);
      togglePanel();
      // Nothing is timed before a segment starts.
      expect(within(panel()).queryByRole('timer')).toBeNull();
      fireEvent.click(start());
      // The length is off the name, on the marker too.
      expect(onMark).toHaveBeenLastCalledWith('Intro');
      expect(within(current() as HTMLElement).getByText('Intro')).toBeInTheDocument();
      expect(clock()).toHaveTextContent(/^0:00 \/ 0:30$/);

      act(() => {
        vi.advanceTimersByTime(12_000);
      });
      expect(clock()).toHaveTextContent(/^0:12 \/ 0:30$/);
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      expect(clock()).toHaveTextContent(/^0:42 \/ 0:30 0:12 over$/);

      // The next segment starts its own count, and this one has no planned length.
      fireEvent.click(start());
      expect(clock()).toHaveTextContent(/^0:00$/);
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(clock()).toHaveTextContent(/^0:05$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps counting while the panel is closed', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem(KEY, 'Intro 0:30\nInterview');
      render(<CallStage {...props} phase="recording" />);
      togglePanel();
      fireEvent.click(start());
      togglePanel();
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      togglePanel();
      expect(clock()).toHaveTextContent(/^0:20 \/ 0:30$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says a segment is over only once it is a whole second past its length', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem(KEY, 'Intro 0:30\nInterview');
      render(<CallStage {...props} phase="recording" />);
      togglePanel();
      fireEvent.click(start());
      // Shown again part of the way through a second: the clock reads that moment.
      togglePanel();
      act(() => {
        vi.advanceTimersByTime(30_400);
      });
      togglePanel();
      expect(clock()).toHaveTextContent(/^0:30 \/ 0:30$/);
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(clock()).toHaveTextContent(/^0:31 \/ 0:30 0:01 over$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a length of an hour or more with hours, in the count and in the clock', () => {
    localStorage.setItem(KEY, 'Long one 90:00');
    const { rerender } = render(<CallStage {...props} />);
    togglePanel();
    expect(within(panel()).getByText(/^1 segment, 1:30:00 planned$/)).toBeInTheDocument();

    rerender(<CallStage {...props} phase="recording" />);
    fireEvent.click(start());
    expect(clock()).toHaveTextContent(/^0:00 \/ 1:30:00$/);
  });

  it('shows the placeholder example the way the editor reads it', () => {
    render(<CallStage {...props} />);
    togglePanel();
    const example = parseRundown(editor()!.getAttribute('placeholder') ?? '');
    expect(example.map((s) => s.plannedMs)).toEqual([120_000, 1_200_000, null]);
  });

  it('says the over part in words and in the warning colour', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem(KEY, 'Intro 0:30\nInterview');
      render(<CallStage {...props} phase="recording" />);
      togglePanel();
      fireEvent.click(start());
      act(() => {
        vi.advanceTimersByTime(35_000);
      });
      expect(within(clock()).getByText(/over$/)).toHaveClass('text-warn');
    } finally {
      vi.useRealTimers();
    }
  });

  it('is a timer that screen readers are not interrupted by every second', () => {
    localStorage.setItem(KEY, 'Intro 0:30');
    render(<CallStage {...props} phase="recording" />);
    togglePanel();
    fireEvent.click(start());
    expect(clock()).toHaveAttribute('aria-live', 'off');
  });

  it('stops the timer of the panel while that is closed, and not the one on the stage', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem(KEY, 'Intro 0:30');
      render(<CallStage {...props} phase="recording" />);
      togglePanel();
      fireEvent.click(start());
      // jsdom's own timers for each focus move are spent first.
      act(() => void vi.advanceTimersByTime(0));
      const shown = vi.getTimerCount();
      togglePanel();
      act(() => void vi.advanceTimersByTime(0));
      expect(vi.getTimerCount()).toBe(shown - 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not shrink, so the clock stays whole beside a long name', () => {
    localStorage.setItem(KEY, 'Intro 0:30');
    render(<CallStage {...props} phase="recording" />);
    togglePanel();
    fireEvent.click(start());
    expect(clock()).toHaveClass('shrink-0');
  });
});

describe('CallStage: the rundown, starting any segment next', () => {
  const picker = () =>
    within(panel()).getByRole('combobox', { name: 'Segment to start next' }) as HTMLSelectElement;
  // A take that is running with no segment started: also what a resumed take looks like.
  const taking = <CallStage {...props} phase="recording" />;

  it('starts the segment chosen in the list, and choosing one marks nothing', () => {
    localStorage.setItem(KEY, 'Intro\nInterview\nQuestions');
    render(taking);
    togglePanel();
    expect(Array.from(picker().options).map((o) => o.textContent)).toEqual([
      '1. Intro',
      '2. Interview',
      '3. Questions',
    ]);
    expect(picker()).toHaveValue('0');

    fireEvent.change(picker(), { target: { value: '2' } });
    expect(onMark).not.toHaveBeenCalled();
    expect(current()).toBeNull();
    expect(next()).toHaveTextContent('Next: Questions');

    fireEvent.click(start());
    expect(onMark).toHaveBeenCalledTimes(1);
    expect(onMark).toHaveBeenLastCalledWith('Questions');
    expect(current()).toHaveTextContent('Questions');

    // Nothing follows the last segment, and an earlier one can still be chosen.
    expect(off()).toBe(true);
    expect(picker()).toHaveDisplayValue('End of the rundown');
    fireEvent.change(picker(), { target: { value: '0' } });
    expect(off()).toBe(false);
    expect(next()).toHaveTextContent('Next: Intro');
    fireEvent.click(start());
    expect(onMark).toHaveBeenLastCalledWith('Intro');
    expect(current()).toHaveTextContent('Intro');

    // Back on the segment that follows the one that is running.
    expect(picker()).toHaveValue('1');
    expect(next()).toHaveTextContent('Next: Interview');
    expect(onMark).toHaveBeenCalledTimes(2);
  });

  it('forgets a choice when the take ends', () => {
    localStorage.setItem(KEY, 'Intro\nInterview\nQuestions');
    const { rerender } = render(taking);
    togglePanel();
    fireEvent.change(picker(), { target: { value: '2' } });
    rerender(<CallStage {...props} phase="finalizing" />);
    rerender(taking);
    expect(picker()).toHaveValue('0');
    expect(onMark).not.toHaveBeenCalled();
  });

  it('cuts a long name in the list, and keeps it whole on the marker', () => {
    const long = 'A very long segment name that goes on and on past thirty characters';
    localStorage.setItem(KEY, `Intro\n${long}`);
    render(taking);
    togglePanel();
    expect(picker().options[1]!.textContent).toBe(`2. ${long.slice(0, 29)}…`);
    fireEvent.change(picker(), { target: { value: '1' } });
    fireEvent.click(start());
    expect(onMark).toHaveBeenLastCalledWith(long);
  });

  it('cuts a name only when it is longer than thirty characters', () => {
    localStorage.setItem(KEY, `${'a'.repeat(30)}\n${'b'.repeat(31)}`);
    render(taking);
    togglePanel();
    expect(picker().options[0]!.textContent).toBe(`1. ${'a'.repeat(30)}`);
    expect(picker().options[1]!.textContent).toBe(`2. ${'b'.repeat(29)}…`);
  });

  it('gives the list a tooltip with the same words as its name', () => {
    localStorage.setItem(KEY, 'Intro');
    render(taking);
    togglePanel();
    expect(picker()).toHaveAttribute('title', 'Segment to start next');
  });

  it('lists the end of the rundown as a row that cannot be chosen', () => {
    localStorage.setItem(KEY, 'Intro');
    render(taking);
    togglePanel();
    fireEvent.click(start());
    expect(within(picker()).getByRole('option', { name: 'End of the rundown' })).toBeDisabled();
  });

  it('comes before the button in the tab order', () => {
    localStorage.setItem(KEY, 'Intro');
    render(taking);
    togglePanel();
    expect(picker().compareDocumentPosition(start()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('parseRundown: where a length is read', () => {
  it('reads a length only at the end of a line, and of at most three digits of minutes', () => {
    expect(
      parseRundown('Recap of 2:00 interview\nNews at 9:30 with Ana 5:00\nMarathon 1000:00\nLong 999:59')
    ).toEqual([
      { name: 'Recap of 2:00 interview', plannedMs: null },
      { name: 'News at 9:30 with Ana', plannedMs: 300_000 },
      { name: 'Marathon 1000:00', plannedMs: null },
      { name: 'Long', plannedMs: 59_999_000 },
    ]);
  });
});

describe('CallStage: the rundown, who has it and when it is an editor', () => {
  it('is offered to a host who joined to present only', () => {
    render(<CallStage {...props} companion />);
    const key = screen.getByRole('button', { name: 'Show rundown' });
    fireEvent.click(key);
    expect(editor()).toBeInTheDocument();
    expect(key).toHaveAccessibleName('Hide rundown');
    expect(key).toHaveClass('bg-hover');
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull();
    fireEvent.click(key);
    expect(screen.getByRole('button', { name: 'Show rundown' })).toBeInTheDocument();
  });

  it('has no key of its own beside More, and neither key for a guest who joined to present only', () => {
    const { rerender } = render(<CallStage {...props} />);
    expect(screen.getByRole('button', { name: 'More' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rundown/i })).toBeNull();
    rerender(<CallStage {...props} role="guest" canRecord={false} companion />);
    expect(screen.queryByRole('button', { name: /^More|rundown/i })).toBeNull();
  });

  it('describes the editor by its hint, which says that starting a segment adds a chapter marker', () => {
    render(<CallStage {...props} />);
    togglePanel();
    expect(editor()).toHaveAccessibleDescription(
      'One segment per line; end a line with its planned length, like 2:00. During a take, each segment you start adds a chapter marker.'
    );
  });

  it('is an editor again once the take is saved, and starts nothing there', () => {
    localStorage.setItem(KEY, 'Intro\nInterview');
    const { rerender } = render(<CallStage {...props} phase="recording" />);
    togglePanel();
    fireEvent.click(start());
    rerender(<CallStage {...props} phase="done" />);
    expect(editor()).toHaveValue('Intro\nInterview');
    expect(within(panel()).queryByRole('button')).toBeNull();
    expect(onMark).toHaveBeenCalledTimes(1);
  });

  it('shows the running segment whole in the list', () => {
    const long = 'A very long segment name that goes on and on past thirty characters';
    localStorage.setItem(KEY, long);
    render(<CallStage {...props} phase="recording" />);
    togglePanel();
    fireEvent.click(start());
    expect(within(current() as HTMLElement).getByText(long)).toHaveClass('wrap-anywhere');
  });
});

describe('CallStage: the rundown of a take, in the panel and on the stage', () => {
  const chip = () => screen.queryByTestId('rundown-chip');
  const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it('lists each segment with its length, the total, and where the markers go', async () => {
    localStorage.setItem(KEY, 'Intro 2:00\nInterview 25:00\nQuestions');
    const { container, rerender } = render(<CallStage {...props} phase="recording" />);
    togglePanel();
    const rows = () => within(panel()).getAllByRole('listitem').map((r) => r.textContent);
    expect(rows()).toEqual(['Intro2:00', 'Interview25:00', 'Questions']);
    expect(within(panel()).getByText(/^Planned total/)).toHaveTextContent('Planned total 27:00');
    expect(within(panel()).getByText('Each segment you start adds a marker to the take.')).toBeInTheDocument();
    rerender(<CallStage {...props} phase="recording" take={2} />);
    expect(within(panel()).getByText('Each segment you start adds a marker to Take 2.')).toBeInTheDocument();
    fireEvent.click(start());
    expect(current()).toHaveClass('border-fg');
    expect(current()).toHaveTextContent('Intro0:00 / 2:00');
    expect(chip()).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    // Without a length on any segment there is no total.
    rerender(<CallStage {...props} phase="done" />);
    fireEvent.change(editor()!, { target: { value: 'Intro\nQuestions' } });
    rerender(<CallStage {...props} phase="recording" />);
    expect(within(panel()).queryByText(/^Planned total/)).toBeNull();
  });

  it('has the running segment on the stage, also with the panel closed, then amber from a whole second over', () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem(KEY, 'Intro 0:10\nInterview 1:00\nQuestions');
      render(<CallStage {...props} phase="recording" />);
      togglePanel();
      expect(chip()).toBeNull();
      fireEvent.click(start());
      expect(chip()).toHaveTextContent('Now: Intro · 0:00 / 0:10Next: Interview');
      togglePanel();
      tick(10_900);
      expect(chip()).toHaveTextContent('Now: Intro · 0:10 / 0:10');
      expect(chip()).toHaveClass('border-hairline');
      tick(100);
      expect(chip()).toHaveTextContent(/^Intro · 0:01 over$/);
      expect(chip()).toHaveClass('border-warn');
      // Opened part of the way through a second, the panel shows the time of the chip.
      tick(500);
      togglePanel();
      expect(within(current() as HTMLElement).getByRole('timer')).toHaveTextContent('0:11 / 0:10 0:01 over');
      tick(500);
      expect(within(current() as HTMLElement).getByRole('timer')).toHaveTextContent('0:12 / 0:10 0:02 over');
      expect(chip()).toHaveTextContent('Intro · 0:02 over');
    } finally {
      vi.useRealTimers();
    }
  });

  it('cuts a long name on the chip short, and the time never', () => {
    localStorage.setItem(KEY, `${'Long '.repeat(20)} 2:00\nNext one`);
    render(<CallStage {...props} phase="recording" />);
    togglePanel();
    fireEvent.click(start());
    expect(within(chip()!).getByText(/^Now: Long/)).toHaveClass('truncate');
    expect(within(chip()!).getByRole('timer')).toHaveClass('shrink-0');
    expect(within(chip()!).getByRole('timer')).toHaveAttribute('aria-live', 'off');
  });

  it('goes with the take', () => {
    localStorage.setItem(KEY, 'Intro');
    const { rerender } = render(<CallStage {...props} phase="recording" />);
    togglePanel();
    fireEvent.click(start());
    expect(chip()).toBeInTheDocument();
    rerender(<CallStage {...props} phase="finalizing" />);
    expect(chip()).toBeNull();
  });
});
