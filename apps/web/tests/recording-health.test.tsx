import type { ComponentProps } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { DC_BUFFERED_HIGH_WATERMARK } from '@openmeet/protocol';
import { CallStage } from '@/components/CallStage';
import { LaneChip, RecordingHealth, TracksTab } from '@/components/RecordingHealth';
import type { TrackReading } from '@/hooks/recording-controller';
import {
  allStopped,
  BACKLOG_WARN_BYTES,
  classifyTracks,
  HEALTH_SAMPLE_MS,
  TRACK_STALL_MS,
  useTrackHealth,
  type TrackHealth,
  type TrackMemory,
  type TrackRow,
} from '@/hooks/use-track-health';
import { axe } from './helpers/axe';
import { baseProps } from './helpers/call-stage';

/** The sampler, its line and the files, as the call screen joins them: behind the line for a guest, in the tab for the host. */
function Health({ read, isHost = true }: { read: () => TrackReading[]; isHost?: boolean }) {
  const health = useTrackHealth(read, true, undefined);
  const line = { health, isHost, hostName: null, silent: false };
  if (!isHost) return <RecordingHealth {...line} />;
  return (
    <>
      <RecordingHealth {...line} tab={{ open: true, onToggle: () => {} }} />
      <TracksTab health={health} take={1} startedAt={undefined} you="You" folderName={null} />
    </>
  );
}
const theLine = () => {
  const line = screen.getByTestId('track-health');
  return within(line.querySelector('summary') ?? line);
};

afterEach(() => {
  vi.useRealTimers();
});

describe('classifyTracks', () => {
  it('starts new tracks and marks them ok once bytes change', () => {
    const r1: TrackReading[] = [{ key: 'own:camera', track: 'camera', bytes: 1000 }];
    const first = classifyTracks(r1, new Map(), 1000);
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]?.state).toBe('starting');
    expect(first.rows[0]?.idleMs).toBe(0);

    const second = classifyTracks(r1, first.seen, 2000);
    expect(second.rows[0]?.state).toBe('starting');
    expect(second.rows[0]?.idleMs).toBe(1000);

    const r2: TrackReading[] = [{ key: 'own:camera', track: 'camera', bytes: 2000 }];
    const third = classifyTracks(r2, second.seen, 3000);
    expect(third.rows[0]?.state).toBe('ok');
    expect(third.rows[0]?.idleMs).toBe(0);

    const fourth = classifyTracks(r2, third.seen, 4000);
    expect(fourth.rows[0]?.state).toBe('ok');
    expect(fourth.rows[0]?.idleMs).toBe(1000);
  });

  it('marks a track quiet after stall threshold and not 1 ms earlier', () => {
    const r1: TrackReading[] = [{ key: 'own:camera', track: 'camera', bytes: 1000 }];
    const first = classifyTracks(r1, new Map(), 0);

    const r2: TrackReading[] = [{ key: 'own:camera', track: 'camera', bytes: 2000 }];
    const grew = classifyTracks(r2, first.seen, 1000);
    expect(grew.rows[0]?.state).toBe('ok');

    const almost = classifyTracks(r2, grew.seen, 1000 + TRACK_STALL_MS - 1);
    expect(almost.rows[0]?.state).toBe('ok');
    expect(almost.rows[0]?.idleMs).toBe(TRACK_STALL_MS - 1);

    const stalled = classifyTracks(r2, grew.seen, 1000 + TRACK_STALL_MS);
    expect(stalled.rows[0]?.state).toBe('quiet');
    expect(stalled.rows[0]?.idleMs).toBe(TRACK_STALL_MS);
  });

  it('turns zero-byte tracks quiet after stall threshold', () => {
    const zero: TrackReading[] = [{ key: 'p:guest1', who: 'Guest', track: 'camera', bytes: 0 }];
    const first = classifyTracks(zero, new Map(), 5000);
    expect(first.rows[0]?.state).toBe('starting');

    const almost = classifyTracks(zero, first.seen, 5000 + TRACK_STALL_MS - 1);
    expect(almost.rows[0]?.state).toBe('starting');

    const stalled = classifyTracks(zero, first.seen, 5000 + TRACK_STALL_MS);
    expect(stalled.rows[0]?.state).toBe('quiet');
    expect(stalled.rows[0]?.idleMs).toBe(TRACK_STALL_MS);
  });

  it('prioritizes stopped over a growing track', () => {
    const r1: TrackReading[] = [{ key: 'g0:mp4', who: 'Bob', track: 'camera', bytes: 1000 }];
    const first = classifyTracks(r1, new Map(), 0);

    const rStopped: TrackReading[] = [
      { key: 'g0:mp4', who: 'Bob', track: 'camera', bytes: 2000, stopped: true },
    ];
    const res = classifyTracks(rStopped, first.seen, 1000);
    expect(res.rows[0]?.state).toBe('stopped');
  });

  it('stopped wins over quiet', () => {
    const r: TrackReading[] = [
      { key: 'g0:mp4', who: 'Bob', track: 'camera', bytes: 1000, stopped: true },
    ];
    const first = classifyTracks(r, new Map(), 0);
    const later = classifyTracks(r, first.seen, TRACK_STALL_MS);
    expect(later.rows[0]?.idleMs).toBe(TRACK_STALL_MS);
    expect(later.rows[0]?.state).toBe('stopped');
  });

  it('keeps grown screen tracks ok while never-grown screen turns quiet', () => {
    const screenZero: TrackReading[] = [{ key: 'own:screen:0', track: 'screen', bytes: 0 }];
    const s1 = classifyTracks(screenZero, new Map(), 0);
    expect(s1.rows[0]?.state).toBe('starting');

    const sStalled = classifyTracks(screenZero, s1.seen, TRACK_STALL_MS);
    expect(sStalled.rows[0]?.state).toBe('quiet');

    const screenGrowing: TrackReading[] = [{ key: 'own:screen:0', track: 'screen', bytes: 50_000 }];
    const sGrew = classifyTracks(screenGrowing, s1.seen, 1000);
    expect(sGrew.rows[0]?.state).toBe('ok');

    const sSilent = classifyTracks(screenGrowing, sGrew.seen, 1000 + 300_000);
    expect(sSilent.rows[0]?.state).toBe('ok');
    expect(sSilent.rows[0]?.idleMs).toBe(300_000);
  });

  it('returns rows in the order of the readings', () => {
    const readings: TrackReading[] = [
      { key: 'own:camera', track: 'camera', bytes: 1 },
      { key: 'own:wav', track: 'wav', bytes: 1 },
      { key: 'g0:mp4', who: 'Asha', track: 'camera', bytes: 1 },
    ];
    expect(classifyTracks(readings, new Map(), 0).rows.map((r) => r.key)).toEqual([
      'own:camera',
      'own:wav',
      'g0:mp4',
    ]);
  });

  it('tracks seen keys for current readings only and preserves prev', () => {
    const prev: TrackMemory = new Map([
      ['drop-me', { bytes: 500, at: 100, grew: true }],
      ['keep-me', { bytes: 1000, at: 200, grew: false }],
    ]);
    const prevSnapshot = structuredClone(prev);

    const readings: TrackReading[] = [
      { key: 'keep-me', track: 'camera', bytes: 2000 },
      { key: 'new-key', track: 'wav', bytes: 0 },
    ];

    const { seen } = classifyTracks(readings, prev, 500);

    expect(prev).toEqual(prevSnapshot);
    expect([...seen.keys()]).toEqual(['keep-me', 'new-key']);
    expect(seen.has('drop-me')).toBe(false);
  });

  it('leaves the entries of prev as they were when a count changes', () => {
    const prev: TrackMemory = new Map([['k', { bytes: 1, at: 100, grew: false }]]);
    const prevSnapshot = structuredClone(prev);
    classifyTracks([{ key: 'k', track: 'camera', bytes: 2 }], prev, 500);
    expect(prev).toEqual(prevSnapshot);
  });

  it('judges a guest’s own camera on the host’s acknowledgements', () => {
    const r1: TrackReading[] = [{ key: 'own:camera', track: 'camera', bytes: 1000, acked: 0 }];
    const first = classifyTracks(r1, new Map(), 0);
    expect(first.rows[0]?.state).toBe('starting');

    const r2: TrackReading[] = [{ key: 'own:camera', track: 'camera', bytes: 9000, acked: 0 }];
    const second = classifyTracks(r2, first.seen, 2000);
    expect(second.rows[0]?.state).toBe('starting');
    expect(second.rows[0]?.idleMs).toBe(2000);

    const third = classifyTracks(r2, second.seen, TRACK_STALL_MS);
    expect(third.rows[0]?.state).toBe('quiet');
    expect(third.rows[0]?.idleMs).toBe(TRACK_STALL_MS);
  });

  it('marks a guest’s own camera ok on rising acknowledgements and quiet when they stop', () => {
    const r1: TrackReading[] = [{ key: 'own:camera', track: 'camera', bytes: 1000, acked: 0 }];
    const first = classifyTracks(r1, new Map(), 0);

    const r2: TrackReading[] = [{ key: 'own:camera', track: 'camera', bytes: 9000, acked: 4000 }];
    const grew = classifyTracks(r2, first.seen, 2000);
    expect(grew.rows[0]?.state).toBe('ok');
    expect(grew.rows[0]?.idleMs).toBe(0);

    const r3: TrackReading[] = [{ key: 'own:camera', track: 'camera', bytes: 50_000, acked: 4000 }];
    const stalled = classifyTracks(r3, grew.seen, 2000 + TRACK_STALL_MS);
    expect(stalled.rows[0]?.state).toBe('quiet');
    expect(stalled.rows[0]?.idleMs).toBe(TRACK_STALL_MS);
  });

  it('judges a guest’s own screen on its own bytes while acknowledgements stay at zero', () => {
    const r1: TrackReading[] = [{ key: 'own:screen:1', track: 'screen', bytes: 1000, acked: 0 }];
    const first = classifyTracks(r1, new Map(), 0);
    expect(first.rows[0]?.state).toBe('starting');

    const r2: TrackReading[] = [{ key: 'own:screen:1', track: 'screen', bytes: 2000, acked: 0 }];
    const grew = classifyTracks(r2, first.seen, 1000);
    expect(grew.rows[0]?.state).toBe('ok');

    const silent = classifyTracks(r2, grew.seen, 1000 + 300_000);
    expect(silent.rows[0]?.state).toBe('ok');
    expect(silent.rows[0]?.idleMs).toBe(300_000);
  });

  it('marks a row behind at the backlog watermark and ok one byte below it', () => {
    // Built from the protocol's own high mark, so the panel's copy of it is
    // what the boundary is measured against.
    const first = classifyTracks(
      [{ key: 'own:camera', track: 'camera', bytes: DC_BUFFERED_HIGH_WATERMARK + 100, acked: 100 }],
      new Map(),
      0
    );
    const atMark = classifyTracks(
      [{ key: 'own:camera', track: 'camera', bytes: DC_BUFFERED_HIGH_WATERMARK + 200, acked: 200 }],
      first.seen,
      1000
    );
    expect(atMark.rows[0]?.state).toBe('behind');

    const below = classifyTracks(
      [{ key: 'own:camera', track: 'camera', bytes: DC_BUFFERED_HIGH_WATERMARK + 200, acked: 201 }],
      atMark.seen,
      2000
    );
    expect(below.rows[0]?.state).toBe('ok');
  });

  it('warns about a screen’s backlog while the screen’s own bytes look fine', () => {
    const first = classifyTracks(
      [{ key: 'own:screen:1', track: 'screen', bytes: DC_BUFFERED_HIGH_WATERMARK + 100, acked: 100 }],
      new Map(),
      0
    );
    const atMark = classifyTracks(
      [{ key: 'own:screen:1', track: 'screen', bytes: DC_BUFFERED_HIGH_WATERMARK + 200, acked: 200 }],
      first.seen,
      1000
    );
    expect(atMark.rows[0]?.state).toBe('behind');
  });

  it('ranks quiet over behind and stopped over both', () => {
    const backlog: TrackReading[] = [
      { key: 'own:camera', track: 'camera', bytes: BACKLOG_WARN_BYTES + 1000, acked: 1000 },
    ];
    const first = classifyTracks(backlog, new Map(), 0);

    const stalled = classifyTracks(backlog, first.seen, TRACK_STALL_MS);
    expect(stalled.rows[0]?.state).toBe('quiet');

    const abandoned: TrackReading[] = [
      { key: 'own:camera', track: 'camera', bytes: BACKLOG_WARN_BYTES + 1000, acked: 2000, stopped: true },
    ];
    const stopped = classifyTracks(abandoned, stalled.seen, TRACK_STALL_MS + 1000);
    expect(stopped.rows[0]?.state).toBe('stopped');
  });

  it('a file its owner chose to send later is later, not stopped, quiet or behind', () => {
    const later: TrackReading[] = [
      { key: 'own:camera', track: 'camera', bytes: BACKLOG_WARN_BYTES + 1000, acked: 0, stopped: true, deferred: true },
    ];
    const first = classifyTracks(later, new Map(), 0);
    expect(first.rows[0]?.state).toBe('later');
    expect(classifyTracks(later, first.seen, TRACK_STALL_MS).rows[0]?.state).toBe('later');
  });

  it('judges a guest’s own WAV on the host’s acknowledgements too', () => {
    const first = classifyTracks([{ key: 'own:wav', track: 'wav', bytes: 1000, acked: 0 }], new Map(), 0);
    const later = classifyTracks(
      [{ key: 'own:wav', track: 'wav', bytes: 9000, acked: 0 }],
      first.seen,
      TRACK_STALL_MS
    );
    expect(later.rows[0]?.state).toBe('quiet');
  });
});

describe('allStopped', () => {
  const rows = (...stopped: boolean[]) =>
    classifyTracks(stopped.map((s, i) => ({ key: `g${i}`, track: 'camera', bytes: 1, stopped: s })), new Map(), 0).rows;
  it.each([
    ['no file at all', rows(), false],
    ['one that goes on', rows(true, false), false],
    ['each of them', rows(true, true), true],
  ])('%s', (_, list, all) => {
    expect(allStopped(list)).toBe(all);
  });
});

describe('RecordingHealth', () => {
  it('renders nothing when read returns []', () => {
    const read = vi.fn<() => TrackReading[]>(() => []);
    const { container } = render(<Health read={read} isHost={false} />);
    expect(screen.queryByTestId('track-health')).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it('shows each row’s name, track, size and status', () => {
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_500_000 },
      { key: 'g0:wav', who: 'Asha', track: 'wav', bytes: 124_300_000 },
      { key: 'own:screen:0', track: 'screen', bytes: 1_250_000_000 },
    ]);

    render(<Health read={read} />);

    expect(screen.getByTestId('track-health')).toBeInTheDocument();
    expect(screen.getAllByText('You')).toHaveLength(2);
    expect(screen.getByText('Camera')).toBeInTheDocument();
    expect(screen.getByText('2 MB')).toBeInTheDocument();
    expect(screen.getAllByText('Starting…')).toHaveLength(3);

    expect(screen.getByText('Asha')).toBeInTheDocument();
    expect(screen.getByText('Studio audio')).toBeInTheDocument();
    expect(screen.getByText('124 MB')).toBeInTheDocument();

    expect(screen.getByText('Screen')).toBeInTheDocument();
    expect(screen.getByText('1.3 GB')).toBeInTheDocument();
  });

  it('writes a size as the tiles and the summary do', () => {
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000_000 },
    ]);
    render(<Health read={read} />);
    expect(screen.getByText('1.0 GB')).toBeInTheDocument();
  });

  it('updates sizes, healthy status and check mark on sample timer', () => {
    vi.useFakeTimers();
    let sampleCount = 0;
    const read = vi.fn<() => TrackReading[]>(() => {
      sampleCount++;
      return [
        { key: 'own:camera', track: 'camera', bytes: sampleCount * 1_000_000 },
        { key: 'g0:mp4', who: 'Bob', track: 'camera', bytes: sampleCount * 2_000_000 },
      ];
    });

    render(<Health read={read} />);
    expect(screen.getByText('1 MB')).toBeInTheDocument();
    expect(screen.getByText('2 MB')).toBeInTheDocument();
    expect(screen.getByText('Tracks starting')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByText('2 MB')).toBeInTheDocument();
    expect(screen.getByText('4 MB')).toBeInTheDocument();
    expect(screen.getByText('Saving')).toBeInTheDocument();
    expect(screen.getByText('Receiving')).toBeInTheDocument();
    expect(screen.getByText('All tracks receiving')).toBeInTheDocument();
    expect(theLine().getByText('✓')).toBeInTheDocument();
  });

  it('indicates tracks starting while a row is starting', () => {
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000 },
    ]);
    render(<Health read={read} />);
    expect(screen.getByText('Tracks starting')).toBeInTheDocument();
    expect(theLine().getByText('…')).toBeInTheDocument();
  });

  it('says Tracks starting while one row is starting beside a good one', () => {
    vi.useFakeTimers();
    let n = 0;
    const read = vi.fn<() => TrackReading[]>(() => {
      n++;
      return [
        { key: 'own:camera', track: 'camera', bytes: n * 1_000_000 },
        { key: 'g0:mp4', who: 'Bob', track: 'camera', bytes: 0 },
      ];
    });
    render(<Health read={read} />);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('Saving')).toBeInTheDocument();
    expect(screen.getByText('Starting…')).toBeInTheDocument();
    expect(screen.getByText('Tracks starting')).toBeInTheDocument();
  });

  it('shows quiet duration at multiple intervals and checks tracks', () => {
    vi.useFakeTimers();
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000 },
    ]);
    render(<Health read={read} />);

    act(() => {
      vi.advanceTimersByTime(TRACK_STALL_MS);
    });

    expect(screen.getByText('No data 15 s')).toBeInTheDocument();
    expect(screen.getByText('Check your track')).toBeInTheDocument();
    expect(theLine().getByText('!')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(65_000);
    });
    expect(screen.getByText('No data 1 min 20 s')).toBeInTheDocument();
  });

  it('shows stopped status even while another row is starting', () => {
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000 },
      { key: 'g0:mp4', who: 'Bob', track: 'camera', bytes: 500_000, stopped: true },
    ]);
    render(<Health read={read} />);

    expect(screen.getByText('Stopped')).toBeInTheDocument();
    expect(screen.getByText('Check Bob’s track')).toBeInTheDocument();
    expect(theLine().getByText('!')).toBeInTheDocument();
  });

  it('a stopped row still says Stopped after stall threshold without data', () => {
    vi.useFakeTimers();
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'g0:mp4', who: 'Bob', track: 'camera', bytes: 500_000, stopped: true },
    ]);
    render(<Health read={read} />);
    act(() => {
      vi.advanceTimersByTime(TRACK_STALL_MS * 2);
    });
    expect(screen.getByText('Stopped')).toBeInTheDocument();
    expect(screen.queryByText(/^(No data|Behind)/)).toBeNull();
  });

  it('renders participant names as plain text', () => {
    const payload = '<img src=x onerror=alert(1)>';
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'g0:mp4', who: payload, track: 'camera', bytes: 1_000 },
    ]);
    const { container } = render(<Health read={read} />);

    expect(screen.getByText(payload)).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('gives a guest’s quiet row its own words, not the local row’s', () => {
    vi.useFakeTimers();
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000 },
      { key: 'g0:mp4', who: 'You', track: 'camera', bytes: 500_000 },
    ]);

    render(<Health read={read} />);
    act(() => {
      vi.advanceTimersByTime(TRACK_STALL_MS);
    });

    expect(screen.getAllByText('You')).toHaveLength(2);
    expect(screen.getByText('No data 15 s')).toBeInTheDocument();
    expect(screen.getByText('Behind 15 s')).toBeInTheDocument();
  });

  it('stops sampling on unmount', () => {
    vi.useFakeTimers();
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000 },
    ]);
    const { unmount } = render(<Health read={read} />);
    expect(read).toHaveBeenCalledTimes(1);

    unmount();

    act(() => {
      vi.advanceTimersByTime(1000 * 5);
    });

    expect(read).toHaveBeenCalledTimes(1);
  });

  it('lists rows in the order read with own tracks first', () => {
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000 },
      { key: 'g0:mp4', who: 'Asha', track: 'camera', bytes: 2_000_000 },
      { key: 'g1:mp4', who: 'Bo', track: 'camera', bytes: 3_000_000 },
    ]);
    render(<Health read={read} />);
    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringMatching(/^You/),
      expect.stringMatching(/^Asha/),
      expect.stringMatching(/^Bo/),
    ]);
  });

  it('measures silence on the clock rather than sample ticks', () => {
    vi.useFakeTimers();
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000 },
    ]);
    render(<Health read={read} />);
    vi.setSystemTime(Date.now() + TRACK_STALL_MS);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByText('No data 16 s')).toBeInTheDocument();
  });

  it('follows a new read function and preserves track memory', () => {
    vi.useFakeTimers();
    const a = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000 },
    ]);
    const b = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 2_000_000 },
    ]);
    const { rerender } = render(<Health read={a} />);
    rerender(<Health read={b} />);
    expect(screen.getByText('2 MB')).toBeInTheDocument();
    expect(screen.getByText('Saving')).toBeInTheDocument();
    const before = a.mock.calls.length;
    act(() => {
      vi.advanceTimersByTime(1000 * 3);
    });
    expect(a).toHaveBeenCalledTimes(before);
    expect(b.mock.calls.length).toBeGreaterThan(1);
  });

  it('shows the check mark when every track is healthy', () => {
    vi.useFakeTimers();
    let n = 0;
    const read = vi.fn<() => TrackReading[]>(() => {
      n++;
      return [{ key: 'own:camera', track: 'camera', bytes: n * 1_000_000 }];
    });
    render(<Health read={read} />);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('All tracks receiving')).toBeInTheDocument();
    expect(theLine().getByText('✓')).toBeInTheDocument();
  });

  it('marks panel aria-live off and positions it absolute', () => {
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000 },
    ]);
    render(<Health read={read} isHost={false} />);
    const panel = screen.getByTestId('track-health-panel');
    expect(panel).toHaveAttribute('aria-live', 'off');
    expect(panel.className).toMatch(/\babsolute\b/);
  });

  it('opens on summary click and closes only on Escape', async () => {
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 1_000_000 },
    ]);
    const { container } = render(<Health read={read} isHost={false} />);
    const details = screen.getByTestId('track-health') as HTMLDetailsElement;
    const summary = details.querySelector('summary')!;

    expect(details.open).toBe(false);

    fireEvent.click(summary);
    expect(details.open).toBe(true);
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.keyDown(details, { key: 'Tab' });
    expect(details.open).toBe(true);

    fireEvent.keyDown(details, { key: 'Escape' });
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  it('says a guest’s own camera is reaching the host once acknowledgements rise', () => {
    vi.useFakeTimers();
    let n = 0;
    const read = vi.fn<() => TrackReading[]>(() => {
      n++;
      return [{ key: 'own:camera', track: 'camera', bytes: n * 1_000_000, acked: n * 500_000 }];
    });

    render(<Health read={read} isHost={false} />);
    expect(screen.getByText('Starting…')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(HEALTH_SAMPLE_MS);
    });

    expect(screen.getByText('Reaching the host')).toBeInTheDocument();
    expect(screen.getByText('Your recording is reaching the host')).toBeInTheDocument();
    expect(theLine().getByText('✓')).toBeInTheDocument();
  });

  it('says a guest’s own camera is not reaching the host after a stall', () => {
    vi.useFakeTimers();
    let n = 0;
    const read = vi.fn<() => TrackReading[]>(() => {
      n++;
      return [{ key: 'own:camera', track: 'camera', bytes: n * 1_000_000, acked: 0 }];
    });

    render(<Health read={read} isHost={false} />);

    act(() => {
      vi.advanceTimersByTime(TRACK_STALL_MS);
    });

    expect(screen.getByText('Not reaching the host for 15 s')).toBeInTheDocument();
    expect(screen.getByText('Your recording isn’t reaching the host')).toBeInTheDocument();
    expect(screen.queryByText('Reaching the host')).toBeNull();
    expect(screen.queryByText('OK')).toBeNull();
  });

  it('warns how much is still waiting to be sent', () => {
    let n = 0;
    const read = vi.fn<() => TrackReading[]>(() => {
      n++;
      return [{ key: 'own:camera', track: 'camera', bytes: 18_200_000 + n * 1_000, acked: n * 1_000 }];
    });

    render(<Health read={read} isHost={false} />);

    expect(screen.getByText('18 MB still to send')).toBeInTheDocument();
    expect(screen.getByText('Your recording is reaching the host slowly')).toBeInTheDocument();
    expect(theLine().getByText('!')).toBeInTheDocument();
  });

  it('keeps a guest’s own screen row saying OK while its bytes grow', () => {
    vi.useFakeTimers();
    let n = 0;
    const read = vi.fn<() => TrackReading[]>(() => {
      n++;
      return [{ key: 'own:screen:1', track: 'screen', bytes: n * 1_000_000, acked: 0 }];
    });

    render(<Health read={read} isHost={false} />);
    act(() => {
      vi.advanceTimersByTime(HEALTH_SAMPLE_MS);
    });

    expect(screen.getByText('OK')).toBeInTheDocument();
    expect(screen.getByText('Your screen is reaching the host')).toBeInTheDocument();
    expect(screen.queryByText('Reaching the host')).toBeNull();
  });

  it('subtracts acknowledged bytes from total bytes when reporting backlog', () => {
    const read = vi.fn<() => TrackReading[]>(() => [
      { key: 'own:camera', track: 'camera', bytes: 28_200_000, acked: 10_000_000 },
    ]);

    render(<Health read={read} isHost={false} />);

    expect(screen.getByText('18 MB still to send')).toBeInTheDocument();
    expect(screen.queryByText('28 MB still to send')).toBeNull();
  });
});

const file = (r: Partial<TrackRow>): TrackRow => ({
  key: 'own:camera',
  track: 'camera',
  bytes: 1_100_000_000,
  state: 'ok',
  idleMs: 0,
  ...r,
});
const sams = (r: Partial<TrackRow>) => file({ key: 'g0:mp4', who: 'Sam Rivera', peerId: 'p-sam', ...r });
const holding = (rows: TrackRow[]): TrackHealth => ({ subscribe: () => () => {}, rows: () => rows });
const quiet = { state: 'quiet', idleMs: 15_000 } as const;
/** What stands in an element, piece by piece. */
const said = (el: Element) => {
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const pieces: string[] = [];
  while (texts.nextNode()) pieces.push(texts.currentNode.textContent!.trim());
  return pieces.join(' ');
};
const tabOf = (rows: TrackRow[], props: Partial<ComponentProps<typeof TracksTab>> = {}) =>
  render(
    <TracksTab health={holding(rows)} take={2} startedAt={Date.now()} you="Maya Chen (you)" folderName="Podcast" {...props} />
  );

describe('the Tracks tab', () => {
  it.each<[string, TrackRow, string]>([
    ['a guest’s file that grows', sams({}), 'Sam Rivera Camera 1.1 GB ✓ Receiving'],
    ['a guest’s late file', sams(quiet), 'Sam Rivera Camera 1.1 GB ! Behind 15 s'],
    ['a guest’s file late for some time', sams({ ...quiet, idleMs: 80_000 }), 'Sam Rivera Camera 1.1 GB ! Behind 1 min 20 s'],
    ['a guest’s file of which nothing came', sams({ ...quiet, bytes: 0 }), 'Sam Rivera Camera 0 B ! Not arriving'],
    ['a guest’s file that stopped', sams({ state: 'stopped' }), 'Sam Rivera Camera 1.1 GB ! Stopped Their browser may have the rest.'],
    ['a guest’s file that starts', sams({ state: 'starting', bytes: 0 }), 'Sam Rivera Camera 0 B … Starting…'],
    ['a guest’s sound', sams({ key: 'g0:wav', track: 'wav', bytes: 380_000_000 }), 'Sam Rivera Studio audio 380 MB ✓ Receiving'],
    ['a guest’s screen', sams({ key: 's1', track: 'screen' }), 'Sam Rivera Screen 1.1 GB ✓ Receiving'],
    ['your own file', file({}), 'Maya Chen (you) Camera 1.1 GB ✓ Saving'],
    ['your own file without data', file(quiet), 'Maya Chen (you) Camera 1.1 GB ! No data 15 s'],
    ['your own file that never had data', file({ ...quiet, bytes: 0 }), 'Maya Chen (you) Camera 0 B ! No data 15 s'],
    ['your own file that stopped', file({ state: 'stopped' }), 'Maya Chen (you) Camera 1.1 GB ! Stopped Your backup has the rest.'],
    ['your own file that starts', file({ state: 'starting' }), 'Maya Chen (you) Camera 1.1 GB … Starting…'],
  ])('says of %s', (_, row, words) => {
    tabOf([row]);
    expect(said(screen.getByRole('listitem'))).toBe(words);
  });

  it.each<[string, Partial<TrackRow>, string]>([
    ['late', quiet, 'Behind 15 s'],
    ['nothing ever came', { ...quiet, bytes: 0 }, 'Not arriving'],
    ['stopped', { state: 'stopped' }, 'Stopped'],
    ['starting', { state: 'starting' }, 'Starting…'],
    ['good', {}, '1.1 GB'],
  ])('says of a file what the chip on that person’s tile says: %s', (_, r, words) => {
    const health = holding([sams(r)]);
    const { container } = render(<LaneChip health={health} peerId="p-sam" />);
    tabOf([sams(r)]);
    expect(within(container).getByText(words)).toBeInTheDocument();
    expect(within(screen.getByRole('listitem')).getByText(words)).toBeInTheDocument();
  });

  it('names the take, its time and the folder', () => {
    const { container } = tabOf([file({})], { startedAt: Date.now() - 751_000 });
    expect(said(container)).toMatch(/^Take 2 12:31 .* Saving to Podcast$/);
  });

  it.each([null, undefined])('leaves out a number it does not have, and the folder (%s)', (folderName) => {
    tabOf([file({})], { take: undefined, folderName });
    expect(screen.getByText('This take')).toBeInTheDocument();
    expect(screen.queryByText('Saving to')).toBeNull();
  });

  it('keeps a name apart from the words around it, and cuts it, not them', () => {
    const name = '<img src=x>' + 'x'.repeat(200);
    const { container } = tabOf([sams({ who: name })]);
    const shown = screen.getByText(name);
    expect(shown.tagName).toBe('BDI');
    expect(shown).toHaveClass('truncate');
    expect(container.querySelector('img')).toBeNull();
  });

  it('does not read the sizes out', () => {
    tabOf([file({})]);
    expect(screen.getByText('1.1 GB').closest('[aria-live="off"]')).not.toBeNull();
  });

  it('has no accessibility problem with a good, a late and a stopped file', async () => {
    const { container } = tabOf([file({}), sams(quiet), sams({ key: 'g0:wav', track: 'wav', state: 'stopped' })]);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('the list of a guest’s own files', () => {
  const listOf = (row: TrackRow, hostName: string | null = 'Maya') => {
    render(<RecordingHealth health={holding([row])} isHost={false} hostName={hostName} silent={false} />);
    return said(within(screen.getByTestId('track-health-panel')).getByRole('listitem'));
  };
  const sent = (r: Partial<TrackRow>) => file({ acked: 1_000_000, bytes: 4_000_000, ...r });
  const screenFile = { key: 'own:screen:1', track: 'screen' as const, acked: 0 };

  it.each<[string, TrackRow, string]>([
    ['arrives', sent({}), 'You Camera 4 MB ✓ Reaching Maya'],
    ['is slow', sent({ state: 'behind' }), 'You Camera 4 MB ! 3 MB still to send'],
    ['does not arrive', sent(quiet), 'You Camera 4 MB ! Not reaching Maya for 15 s'],
    ['stopped', sent({ state: 'stopped', stopped: true }), 'You Camera 4 MB ! Stopped. Your backup has the rest.'],
    ['is sent later', sent({ state: 'later', stopped: true, deferred: true }), 'You Camera 4 MB … Offered after the take'],
    ['starts', sent({ state: 'starting' }), 'You Camera 4 MB … Starting…'],
    ['is a screen', sent(screenFile), 'You Screen 4 MB ✓ OK'],
    ['is a screen without data', sent({ ...screenFile, ...quiet }), 'You Screen 4 MB ! No data 15 s'],
  ])('says of one that %s', (_, row, words) => {
    expect(listOf(row)).toBe(words);
  });

  it.each<[string, TrackRow, string]>([
    ['arrives', sent({}), 'You Camera 4 MB ✓ Reaching the host'],
    ['does not arrive', sent(quiet), 'You Camera 4 MB ! Not reaching the host for 15 s'],
  ])('says “the host” when it has no name, of one that %s', (_, row, words) => {
    expect(listOf(row, null)).toBe(words);
  });

  it('keeps the host’s name apart from the words around it', () => {
    listOf(sent({}));
    expect(screen.getByText('Maya').tagName).toBe('BDI');
  });
});

describe('the Tracks tab in the call', () => {
  const NOW = 1_800_000_000_000;
  let n = 0;
  const growing = (): TrackReading[] => [
    { key: 'own:camera', track: 'camera', bytes: (n += 3_000_000) },
    { key: 'g0:mp4', who: 'Sam', peerId: 'p-sam', track: 'camera', bytes: n },
  ];
  const open = (props: Partial<ComponentProps<typeof CallStage>> = {}) => {
    vi.useFakeTimers({ now: NOW });
    render(<CallStage {...baseProps} phase="recording" readTrackHealth={growing} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /track/i, expanded: false }));
    return within(screen.getByRole('tabpanel', { name: 'Tracks' }));
  };

  it('shows trouble, not the last good words, while the reading keeps failing', () => {
    let fails = false;
    const read = () => {
      if (fails) throw new Error('read failed');
      return growing();
    };
    const tab = open({ readTrackHealth: read });
    act(() => void vi.advanceTimersByTime(HEALTH_SAMPLE_MS));
    expect(tab.getByText('Receiving')).toBeInTheDocument();
    expect(tab.getByText('Saving')).toBeInTheDocument();
    fails = true;
    act(() => void vi.advanceTimersByTime(TRACK_STALL_MS));
    expect(tab.getByText('Behind 15 s')).toBeInTheDocument();
    expect(tab.getByText('No data 15 s')).toBeInTheDocument();
    expect(tab.queryByText(/Receiving|Saving$/)).toBeNull();
  });

  it('counts from the moment the badge counts from, also in a take that went on after a reload', () => {
    const tab = open({ take: 2, takeStartedAt: NOW - 754_000 });
    const times = () => screen.getAllByRole('timer').map((t) => t.textContent);
    expect(tab.getByText('Take 2')).toBeInTheDocument();
    expect(times()).toEqual(['00:12:34', '12:34']);
    act(() => void vi.advanceTimersByTime(2000));
    expect(times()).toEqual(['00:12:36', '12:36']);
  });

  it('changes with the badge, also when it was opened just before a new second', () => {
    vi.useFakeTimers({ now: NOW });
    render(<CallStage {...baseProps} phase="recording" readTrackHealth={growing} takeStartedAt={NOW - 754_400} />);
    const times = () => screen.getAllByRole('timer').map((t) => t.textContent);
    const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
    pass(600);
    expect(times()).toEqual(['00:12:35']);
    pass(900);
    fireEvent.click(screen.getByRole('button', { name: /track/i, expanded: false }));
    expect(times()).toEqual(['00:12:35', '12:35']);
    pass(99);
    expect(times()).toEqual(['00:12:35', '12:35']);
    pass(1);
    expect(times()).toEqual(['00:12:36', '12:36']);
    pass(1000);
    expect(times()).toEqual(['00:12:37', '12:37']);
  });

  it.each([
    ['Alice', 'Alice (you)'],
    ['', 'You'],
  ])('names your own rows, with the name “%s”', (localName, you) => {
    expect(open({ localName, folderName: 'Podcast' }).getByText(you)).toBeInTheDocument();
    expect(screen.getByText('Podcast')).toBeInTheDocument();
  });
});
