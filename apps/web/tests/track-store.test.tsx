import { Profiler, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, within, cleanup } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { LaneChip, RecordingHealth } from '@/components/RecordingHealth';
import { collectTrackHealth, type TrackReading } from '@/hooks/recording-controller';
import {
  BACKLOG_WARN_BYTES,
  HEALTH_SAMPLE_MS,
  TRACK_STALL_MS,
  useTrackHealth,
  type TrackHealth,
  type TrackRow,
} from '@/hooks/use-track-health';
import { ChunkReceiver } from '@/lib/chunk-receiver';
import { FileWriter } from '@/lib/fs-writer';
import { encodeChunkHeader } from '@openmeet/protocol';
import { axe } from './helpers/axe';
import { baseProps, guestFile } from './helpers/call-stage';

// The real stage, and how often the call screen above it was drawn.
const drawn = vi.hoisted(() => ({ stage: 0 }));
vi.mock('@/components/Stage', async (original) => {
  const real = await original<typeof import('@/components/Stage')>();
  return {
    ...real,
    Stage: (props: ComponentProps<typeof real.Stage>) => {
      drawn.stage += 1;
      return <real.Stage {...props} />;
    },
  };
});

const tick = (ms = HEALTH_SAMPLE_MS) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useTrackHealth', () => {
  const camera = (bytes: number): TrackReading => ({ key: 'own:camera', track: 'camera', bytes });

  it('samples at once and then every second while a take runs, and says so to who listens', () => {
    let bytes = 0;
    const read = vi.fn(() => [camera((bytes += 100))]);
    const { result, rerender } = renderHook(({ on }) => useTrackHealth(read, on, undefined), {
      initialProps: { on: false },
    });
    const health = result.current;
    const changed = vi.fn();
    const stop = health.subscribe(changed);
    tick(5000);
    expect(read).not.toHaveBeenCalled();
    expect(health.rows()).toEqual([]);

    rerender({ on: true });
    expect(result.current).toBe(health);
    expect(health.rows()).toMatchObject([{ bytes: 100, state: 'starting' }]);
    expect(changed).toHaveBeenCalledTimes(1);
    const first = health.rows();
    tick(HEALTH_SAMPLE_MS - 1);
    expect(health.rows()).toBe(first);
    tick(1);
    expect(health.rows()).toMatchObject([{ bytes: 200, state: 'ok' }]);
    expect(changed).toHaveBeenCalledTimes(2);

    stop();
    tick();
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('judges the second take of a call by itself, not by the first', () => {
    // The camera of take 2 stands where the one of take 1 stopped, long ago.
    let read = () => [camera(1000)];
    const onStall = vi.fn();
    const { result, rerender } = renderHook(({ on }) => useTrackHealth(() => read(), on, onStall), {
      initialProps: { on: true },
    });
    tick(TRACK_STALL_MS);
    expect(result.current.rows()[0]?.state).toBe('quiet');
    expect(onStall).toHaveBeenCalled();

    rerender({ on: false });
    expect(result.current.rows()).toEqual([]);
    onStall.mockClear();
    rerender({ on: true });
    expect(result.current.rows()).toMatchObject([{ state: 'starting', idleMs: 0 }]);
    expect(onStall).not.toHaveBeenCalled();

    // Nor does a first reading that fails bring the files of take 1 back.
    rerender({ on: false });
    read = () => {
      throw new Error('read failed');
    };
    rerender({ on: true });
    expect(result.current.rows()).toEqual([]);
  });

  it('retains last rows when read throws', () => {
    let calls = 0;
    const read = () => {
      if (calls++) throw new Error('read failed');
      return [camera(1_000_000)];
    };
    const { result } = renderHook(() => useTrackHealth(read, true, undefined));
    tick();
    expect(calls).toBe(2);
    expect(result.current.rows()).toMatchObject([{ bytes: 1_000_000, state: 'starting', idleMs: 1000 }]);
  });

  it('ages the last rows into Check your track while reads keep failing', () => {
    let calls = 0;
    const read = () => {
      if (calls++) throw new Error('read failed');
      return [camera(1_000_000)];
    };
    render(<CallStage {...baseProps} phase="recording" readTrackHealth={read} />);
    tick(TRACK_STALL_MS);
    expect(screen.getByTestId('track-health')).toHaveTextContent('Check your track');
  });

  it.each([
    ['a guest’s camera', { key: 'g0:mp4', who: 'Sam', peerId: 'p-sam', track: 'camera' as const, bytes: 1 }],
    ['your own screen', { key: 'own:screen:0', track: 'screen' as const, bytes: 0 }],
    ['a file sent later', { key: 'own:camera', track: 'camera' as const, bytes: 1, acked: 0, stopped: true, deferred: true }],
    ['a file that stopped', { key: 'own:camera', track: 'camera' as const, bytes: 1, acked: 0, stopped: true }],
  ])('is not told of a stall by %s', (_, reading) => {
    const onStall = vi.fn();
    renderHook(() => useTrackHealth(() => [reading], true, onStall));
    tick(TRACK_STALL_MS * 2);
    expect(onStall).not.toHaveBeenCalled();
  });
});

const row = (r: Partial<TrackRow>): TrackRow => ({
  key: 'own:camera',
  track: 'camera',
  bytes: 1_100_000_000,
  state: 'ok',
  idleMs: 0,
  ...r,
});
const sams = (r: Partial<TrackRow>) => row({ key: 'g0:mp4', who: 'Sam', peerId: 'p-sam', ...r });
const jos = (r: Partial<TrackRow>) => row({ key: 'g1:mp4', who: 'Jo', peerId: 'p-jo', ...r });
const holding = (rows: TrackRow[]): TrackHealth => ({ subscribe: () => () => {}, rows: () => rows });
const quiet = { state: 'quiet', idleMs: 15_000 } as const;

describe('the words of the line', () => {
  const lineOf = (rows: TrackRow[], props: Partial<ComponentProps<typeof RecordingHealth>> = {}) => {
    render(<RecordingHealth health={holding(rows)} isHost hostName={null} silent={false} {...props} />);
    const [dot, words] = screen.getByTestId('track-health').querySelectorAll('summary > span');
    return `${dot!.textContent} ${words!.textContent}`;
  };

  it.each<[string, TrackRow[], string]>([
    ['every file grows', [row({}), sams({})], '✓ All tracks receiving'],
    ['one is starting', [row({}), sams({ state: 'starting' })], '… Tracks starting'],
    ['a guest went quiet', [row({}), sams(quiet)], '! Check Sam’s track'],
    ['a guest stopped while another starts', [sams({ state: 'stopped' }), jos({ state: 'starting' })], '! Check Sam’s track'],
    ['two files of one guest', [sams(quiet), sams({ key: 'g0:wav', track: 'wav', ...quiet })], '! Check Sam’s track'],
    ['your own file', [row(quiet), sams({})], '! Check your track'],
    ['you and a guest', [row(quiet), sams(quiet)], '! Check tracks'],
    ['every file stopped', [row({ state: 'stopped' }), sams({ state: 'stopped' })], '! Tracks stopped'],
    ['one stopped, one goes on', [row({ state: 'stopped' }), sams({})], '! Check your track'],
    ['two guests of one name', [sams(quiet), jos({ who: 'Sam', ...quiet })], '! Check tracks'],
  ])('host: %s', (_, rows, words) => {
    expect(lineOf(rows)).toBe(words);
  });

  it.each<[string, TrackRow[], string]>([
    ['your files grow', [row({}), row({ key: 'own:wav', track: 'wav' })], '! Recording alone'],
    ['your file is starting', [row({ state: 'starting' })], '! Recording alone'],
    ['your own file went quiet', [row(quiet)], '! Check your track'],
    ['your files stopped', [row({ state: 'stopped' })], '! Tracks stopped'],
  ])('a host whom everyone left: %s', (_, rows, words) => {
    expect(lineOf(rows, { alone: true })).toBe(words);
  });

  const behind = { state: 'behind', acked: 0 } as const;
  const later = { state: 'later', acked: 0, stopped: true, deferred: true } as const;
  it.each<[string, TrackRow[], boolean, string]>([
    ['every file arrives', [row({})], false, '✓ Your recording is reaching Maya'],
    ['quiet', [row({}), row({ key: 'own:wav', track: 'wav', ...quiet })], false, '! Your recording isn’t reaching Maya'],
    ['stopped', [row({ state: 'stopped' })], false, '! Your recording isn’t reaching Maya'],
    ['the host switched the microphone off', [row({})], true, '! Your recording is silent'],
    ['quiet and silent', [row(quiet)], true, '! Your recording isn’t reaching Maya'],
    ['stopped and silent', [row({ state: 'stopped' })], true, '! Your recording isn’t reaching Maya'],
    ['behind', [row(behind)], false, '! Your recording is reaching Maya slowly'],
    ['starting', [row({ state: 'starting' })], false, '… Your recording is starting'],
    ['sent later', [row(later)], false, '… Your recording is offered to Maya after the take'],
    ['sent later, with a WAV that is still streamed', [row(later), row({ key: 'own:wav', track: 'wav' })], false, '… Your recording is offered to Maya after the take'],
  ])('guest: %s', (_, rows, silent, words) => {
    expect(lineOf(rows, { isHost: false, hostName: 'Maya', silent })).toBe(words);
  });

  const shared = (r: Partial<TrackRow> = {}) => row({ key: 'own:screen:1', track: 'screen', ...r });
  it.each<[string, TrackRow[], string]>([
    ['arrives', [shared({})], '✓ Your screen is reaching Maya'],
    ['arrives, the second one too', [shared({}), shared({ key: 'own:screen:2' })], '✓ Your screen is reaching Maya'],
    ['arrives beside a camera', [row({}), shared({})], '✓ Your recording is reaching Maya'],
    ['is quiet', [shared(quiet)], '! Your recording isn’t reaching Maya'],
    ['is behind', [shared(behind)], '! Your recording is reaching Maya slowly'],
  ])('a screen that %s', (_, rows, words) => {
    expect(lineOf(rows, { isHost: false, hostName: 'Maya' })).toBe(words);
  });

  it('says “the host” for a host without a name', () => {
    expect(lineOf([row({})], { isHost: false })).toBe('✓ Your recording is reaching the host');
  });

  it('says in the list that a file is offered after the take', () => {
    lineOf([row(later)], { isHost: false });
    expect(within(screen.getByTestId('track-health-panel')).getByText('Offered after the take')).toBeInTheDocument();
    expect(screen.queryByText(/Stopped/)).toBeNull();
  });
});

describe('the words of a chip', () => {
  const wav = { key: 'g0:wav', track: 'wav' as const, bytes: 5 };
  it.each<[string, TrackRow[], string]>([
    ['every file grows: the size of the camera', [sams({}), sams({ ...wav, bytes: 9_000_000 })], '✓1.1 GB'],
    ['starting', [sams({ state: 'starting' })], '…Starting…'],
    ['went quiet', [sams(quiet)], '!Behind 15 s'],
    ['went quiet some time ago', [sams({ ...quiet, idleMs: 80_000 })], '!Behind 1 min 20 s'],
    ['nothing ever came', [sams({ ...quiet, bytes: 0 })], '!Not arriving'],
    ['stopped', [sams({ state: 'stopped' })], '!Stopped'],
    ['the worst of the files', [sams({}), sams({ ...wav, state: 'stopped' }), sams({ key: 's1', track: 'screen', ...quiet })], '!Stopped'],
    ['another guest’s trouble', [jos({ state: 'stopped' }), row(quiet), sams({})], '✓1.1 GB'],
  ])('a guest: %s', (_, rows, words) => {
    const { container } = render(<LaneChip health={holding(rows)} peerId="p-sam" />);
    expect(container.textContent).toBe(words.slice(0, 1) + 'Recording: ' + words.slice(1));
  });

  it.each<[string, TrackRow[], string]>([
    ['grows', [row({ bytes: 12_400_000 }), sams(quiet)], '✓12 MB'],
    ['is quiet', [row(quiet)], '!No data 15 s'],
    ['is quiet from the start', [row({ ...quiet, bytes: 0 })], '!No data 15 s'],
  ])('your own file %s', (_, rows, words) => {
    const { container } = render(<LaneChip health={holding(rows)} />);
    expect(container.textContent).toBe(words.slice(0, 1) + 'Recording: ' + words.slice(1));
  });

  it('leaves only the dot of a narrow tile’s chip to see, and its words to hear', () => {
    render(<LaneChip health={holding([sams(quiet)])} peerId="p-sam" />);
    expect(screen.getByText('Behind 15 s')).toHaveClass('sr-only', '@[9rem]:not-sr-only', '@[9rem]:truncate');
    expect(screen.getByText('Recording:')).toHaveClass('sr-only');
  });

  const sams1 = (r: Partial<TrackRow> = {}) => sams({ key: 's1', track: 'screen', ...r });
  it.each<[string, TrackRow[], boolean]>([
    ['is written', [sams({}), sams1()], true],
    ['is written, while their camera has trouble', [sams({ state: 'stopped' }), sams1()], true],
    ['is only starting', [sams1({ state: 'starting' })], false],
    ['went quiet', [sams1(quiet)], false],
    ['is behind', [sams1({ state: 'behind' })], false],
    ['stopped', [sams1({ state: 'stopped' })], false],
    ['stopped beside another that is written', [sams1({ state: 'stopped' }), sams1({ key: 's2' })], false],
    ['is another person’s', [sams({}), jos({ key: 's1', track: 'screen' })], false],
    ['has no file', [sams({})], false],
  ])('says that a shared screen is recorded only while its file is written: it %s', (_, rows, says) => {
    const { container } = render(<LaneChip screen health={holding(rows)} peerId="p-sam" />);
    if (says) expect(container.textContent).toBe('Screen recorded');
    else expect(container).toBeEmptyDOMElement();
  });

  it('leaves the icon of that chip on a narrow picture, and its words to hear', () => {
    const { container } = render(<LaneChip screen health={holding([sams1()])} peerId="p-sam" />);
    expect(screen.getByText('Screen recorded')).toHaveClass('sr-only', '@[24rem]:not-sr-only');
    expect(container.querySelector('svg, [aria-hidden]')).not.toBeNull();
  });

  it('draws nothing for a person with no file', () => {
    const { container } = render(<LaneChip health={holding([row({})])} peerId="p-sam" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('CallStage: a take whose files stop', () => {
  const START = new Date(2026, 0, 2, 14, 0).getTime();
  const own = (stopped: boolean): TrackReading => ({ key: 'own:camera', track: 'camera', bytes: 5, ...(stopped ? { stopped } : {}) });
  const sam = (n: number, stopped = false): TrackReading => ({
    key: 'g0:mp4', who: 'Sam', peerId: 'p-sam', track: 'camera', bytes: n, ...(stopped ? { stopped } : {}),
  });
  const bar = () => screen.getByTestId('status-bar');
  let readings: TrackReading[] = [];
  const read = () => readings;
  const problemNow = { recordingError: 'Disk full.', recordingReason: 'disk-full' as const, folderName: 'Podcast' };
  const props = { ...baseProps, phase: 'recording' as const, take: 2, takeStartedAt: START, readTrackHealth: read, ...problemNow };
  beforeEach(() => {
    vi.setSystemTime(START + 751_000);
  });

  it('goes on recording while one file still runs', () => {
    readings = [own(true), sam(1)];
    render(<CallStage {...props} />);
    tick();
    expect(bar()).toHaveTextContent('RecordingREC00:12:32·Take 2');
    tick();
    expect(bar()).toHaveTextContent('RecordingREC00:12:33·Take 2');
    expect(screen.getByText('Disk full: some files have stopped')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End & save recording' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('button', { name: /^Marker/ })).not.toHaveAttribute('aria-disabled');
  });

  it('says Stopped once all of them have, with a clock that stands still, and goes on when a new file runs', async () => {
    readings = [own(false), sam(1)];
    const { container } = render(<CallStage {...props} />);
    tick();
    readings = [own(true), sam(1, true)];
    tick();
    expect(bar()).toHaveTextContent('Stopped00:12:33·Take 2');
    tick(5000);
    expect(bar()).toHaveTextContent('Stopped00:12:33·Take 2');
    expect(within(bar()).getByText('Tracks stopped')).toBeInTheDocument();
    expect(screen.getByText('Disk full — recording stopped')).toBeInTheDocument();
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
    vi.useFakeTimers({ now: START + 760_000 });
    cleanup();

    readings = [own(true)];
    render(<CallStage {...props} />);
    expect(bar()).toHaveTextContent('Stopped00:12:40·Take 2');
    readings = [own(true), sam(1)];
    tick();
    expect(bar()).toHaveTextContent('RecordingREC00:12:41·Take 2');
  });

  it('never tells a guest that the recording stopped: this browser still records it', () => {
    readings = [{ ...own(true), acked: 0 }];
    render(<CallStage {...props} {...{ recordingError: null, recordingReason: null }} role="guest" roomRecording />);
    tick();
    expect(bar()).toHaveTextContent('RecordingREC00:12:32');
    expect(bar()).not.toHaveTextContent('Stopped00');
    expect(within(bar()).getByText('Your recording isn’t reaching the host')).toBeInTheDocument();
    expect(within(bar()).queryByText('Tracks stopped')).toBeNull();
  });
});

describe('CallStage: the border and the sizes', () => {
  const stream = (id: string) => Object.assign(new EventTarget(), { id }) as unknown as MediaStream;
  const sam = { peerId: 'p-sam', name: 'Sam', stream: null, role: 'guest' as const };
  const jo = { ...sam, peerId: 'p-jo', name: 'Jo', notRecorded: true };
  const call = { ...baseProps, remoteStream: stream('sam'), remotePeers: [sam, jo] };
  const tile = (name: string) => within(within(screen.getByTestId('stage-main')).getByText(name, { ignore: '[data-kind] *' }).parentElement!);
  let n = 0;
  const read = (): TrackReading[] => {
    n += 1;
    return [
      { key: 'own:camera', track: 'camera', bytes: n * 3_000_000 },
      { key: 'g0:mp4', who: 'Sam', peerId: 'p-sam', track: 'camera', bytes: n * 5_000_000 },
    ];
  };
  beforeEach(() => {
    n = 0;
  });

  it('puts a size that grows on the tile of everyone who is recorded, on the host’s page', () => {
    render(<CallStage {...call} phase="recording" roomRecording readTrackHealth={read} />);
    expect(tile('Sam').getByText('Starting…')).toBeInTheDocument();
    tick();
    expect(tile('Alice (you)').getByText('6 MB')).toBeInTheDocument();
    expect(tile('Sam').getByText('10 MB')).toBeInTheDocument();
    tick();
    expect(tile('Alice (you)').getByText('9 MB')).toBeInTheDocument();
    expect(tile('Sam').getByText('15 MB')).toBeInTheDocument();
    expect(tile('Jo').getByRole('img', { name: 'Not recorded' })).toBeInTheDocument();
    expect(tile('Jo').queryByText(/MB|…|Not arriving/)).toBeNull();
  });

  it('puts none on a guest’s tiles, nor on the host’s once the take has ended', () => {
    const { rerender } = render(<CallStage {...call} role="guest" phase="recording" roomRecording readTrackHealth={read} />);
    tick();
    const stage = within(screen.getByTestId('stage-main'));
    expect(stage.queryByText(/\d MB|Starting…/)).toBeNull();
    rerender(<CallStage {...call} phase="finalizing" readTrackHealth={read} />);
    tick();
    expect(stage.queryByText(/\d MB|Starting…/)).toBeNull();
  });

  it('is painted under a raised hand, which a long chip would hide', () => {
    const hand = { micOn: true, camOn: true, screenSharing: false, handRaised: true };
    render(<CallStage {...call} remotePeers={[{ ...sam, presence: hand }]} phase="recording" roomRecording readTrackHealth={read} />);
    const chip = tile('Sam').getByText('Starting…');
    const mark = tile('Sam').getByRole('img', { name: 'Hand raised' });
    expect(chip.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('reads on one timer and draws the call screen not once more for a sample', () => {
    const commits = vi.fn();
    const spy = vi.spyOn(globalThis, 'setInterval');
    const sampled = vi.fn(read);
    try {
      render(
        <Profiler id="call" onRender={commits}>
          <CallStage {...call} phase="recording" roomRecording readTrackHealth={sampled} />
        </Profiler>
      );
      // The sampler. The clocks set a timeout from second to second.
      expect(spy).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByTestId('track-health'));
      const tab = within(screen.getByRole('tabpanel', { name: 'Tracks' }));
      // The tab reads nothing itself.
      expect(spy).toHaveBeenCalledTimes(1);
      const before = drawn.stage;
      commits.mockClear();
      tick(3000);
      expect(sampled).toHaveBeenCalledTimes(4);
      expect(tile('Sam').getByText('20 MB')).toBeInTheDocument();
      expect(tab.getByText('20 MB')).toBeInTheDocument();
      expect(commits).toHaveBeenCalled();
      expect(drawn.stage).toBe(before);
    } finally {
      spy.mockRestore();
    }
  });

  it('draws the call screen not once more for a sample on a phone either, where the line stands on the stage', () => {
    vi.stubGlobal('matchMedia', (q: string) => Object.assign(new EventTarget(), { matches: q === '(max-width: 639px)' }));
    try {
      const own = () => read().slice(0, 1).map((r) => ({ ...r, acked: r.bytes }));
      render(<CallStage {...call} role="guest" phase="recording" roomRecording readTrackHealth={own} />);
      const line = within(screen.getByTestId('stage-line'));
      expect(line.getByText('Your recording is starting')).toBeInTheDocument();
      const before = drawn.stage;
      tick();
      expect(line.getByText('Your recording is reaching the host')).toBeInTheDocument();
      expect(drawn.stage).toBe(before);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the size of a file out of what the bar says by itself', () => {
    render(<CallStage {...call} phase="recording" roomRecording readTrackHealth={read} />);
    tick();
    const bar = screen.getByTestId('status-bar').cloneNode(true) as HTMLElement;
    for (const silent of bar.querySelectorAll('[aria-live="off"]')) silent.remove();
    expect(bar).toHaveTextContent('All tracks receiving');
    expect(bar.textContent).not.toMatch(/MB|GB/);
  });

  it.each([
    ['a take here', { phase: 'recording' as const }, true],
    ['a take that this page is not in', { phase: 'in-call' as const, roomRecording: true }, true],
    ['no take', { phase: 'in-call' as const }, false],
    ['a take that is being saved', { phase: 'finalizing' as const }, false],
  ])('has a border of one width, red as long as the badge says REC: %s', (_, props, red) => {
    render(<CallStage {...call} {...props} />);
    const main = screen.getByTestId('stage-main');
    expect(main).toHaveClass('border-2', red ? 'border-rec' : 'border-transparent');
    expect(main).not.toHaveClass(red ? 'border-transparent' : 'border-rec');
    expect(screen.queryByText('REC') !== null).toBe(red);
  });

  it('has no accessibility problem with the files open and a chip on the tiles', async () => {
    vi.useRealTimers();
    const { container } = render(
      <CallStage {...call} phase="recording" roomRecording readTrackHealth={() => [...read(), { key: 'p:p-jo', who: 'Jo', peerId: 'p-jo', track: 'camera', bytes: 0, stopped: true }]} />
    );
    fireEvent.click(screen.getByTestId('track-health'));
    expect(screen.getByRole('tabpanel', { name: 'Tracks' })).toBeInTheDocument();
    expect(tile('Sam').getByText('Starting…')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });
});

it('warns a guest about a backlog in the words of the list and of the line at once', () => {
  let n = 0;
  const read = (): TrackReading[] => [
    { key: 'own:camera', track: 'camera', bytes: BACKLOG_WARN_BYTES + (n += 1_000_000), acked: n },
  ];
  const maya = { peerId: 'p-maya', name: 'Maya Chen', stream: null, role: 'host' as const };
  render(<CallStage {...baseProps} role="guest" remotePeers={[maya]} hostName="Maya" phase="recording" readTrackHealth={read} />);
  tick();
  const line = within(screen.getByTestId('track-health'));
  expect(line.getByText('Your recording is reaching Maya slowly')).toBeInTheDocument();
  expect(line.getByText(/still to send$/)).toBeInTheDocument();
});

describe('CallStage: the chip on somebody else’s shared screen', () => {
  const stream = (id: string) => Object.assign(new EventTarget(), { id }) as unknown as MediaStream;
  const sam = { peerId: 'p-sam', name: 'Sam Rivera', stream: null, role: 'guest' as const };
  const pad = { peerId: 'p-pad', name: 'Maya’s laptop', stream: null, role: 'guest' as const, companion: true };
  const theirs = stream('theirs');
  const pads = stream('pads');
  const call = {
    ...baseProps,
    phase: 'recording' as const,
    roomRecording: true,
    remoteStream: stream('sam'),
    remotePeers: [sam, pad],
    remoteScreenStream: theirs,
    remoteScreens: [{ peerId: 'p-sam', stream: theirs }, { peerId: 'p-pad', stream: pads }],
    links: { 'p-sam': { up: true, lostAt: null }, 'p-pad': { up: true, lostAt: null } },
  };
  const CHIP = 'Screen recorded';
  const picture = (label: string) => within(within(screen.getByTestId('stage-main')).getByText(label).parentElement!);
  const SAMS = 'Sam Rivera’s screen';
  const PADS = 'Maya’s laptop · Present only';
  let n = 0;
  const camera = (): TrackReading => ({ key: 'own:camera', track: 'camera', bytes: (n += 1000) });
  const file = (peerId: string, r: Partial<TrackReading> = {}): TrackReading => ({ key: `s:${peerId}`, who: 'Sam', peerId, track: 'screen', bytes: (n += 1000), ...r });

  it('is on the picture of the person whose screen is written, the second picture too', () => {
    let who = 'p-sam';
    render(<CallStage {...call} readTrackHealth={() => [camera(), file(who)]} />);
    // Only starting: nothing is in the file yet.
    expect(screen.queryByText(CHIP)).toBeNull();
    tick();
    expect(picture(SAMS).getByText(CHIP)).toBeInTheDocument();
    expect(picture(PADS).queryByText(CHIP)).toBeNull();
    who = 'p-pad';
    tick(2000);
    expect(picture(SAMS).queryByText(CHIP)).toBeNull();
    expect(picture(PADS).getByText(CHIP)).toBeInTheDocument();
  });

  it.each([
    ['its file stopped', { stopped: true }, {}],
    ['that person’s connection is down', {}, { links: { 'p-sam': { up: false, lostAt: null } } }],
    ['the room closed this tab, which then knows no connection', {}, { links: {} }],
    ['the take has ended', {}, { phase: 'finalizing' as const, roomRecording: false }],
    ['nobody is known to share it', {}, { remoteScreens: [] }],
  ])('goes when %s', (_, reading, props) => {
    let now: Partial<TrackReading> = {};
    const read = () => [camera(), file('p-sam', now)];
    const { rerender } = render(<CallStage {...call} readTrackHealth={read} links={{ 'p-sam': { up: true, lostAt: null } }} />);
    tick();
    expect(screen.getByText(CHIP)).toBeInTheDocument();
    now = reading;
    rerender(<CallStage {...call} readTrackHealth={read} links={{ 'p-sam': { up: true, lostAt: null } }} {...props} />);
    tick();
    expect(screen.queryByText(CHIP)).toBeNull();
  });

  it.each<[string, (nth: number) => boolean]>([
    ['every piece after the first two', (nth) => nth >= 2],
    ['one piece in the middle', (nth) => nth === 2],
  ])('is gone for the rest of the take once the folder refused %s, with no second alarm', async (_, refuses) => {
    let nth = 0;
    const write = async () => {
      if (refuses(nth++)) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    };
    const writer = new FileWriter();
    await writer.openIn(
      { getFileHandle: async (name: string) => ({ name, createWritable: async () => ({ write, close: async () => {} }) }) } as never,
      'sam_screen.mp4'
    );
    const onError = vi.fn();
    const receiver = new ChunkReceiver({ recordingId: 'rec', writer, sendControl: () => {}, onError });
    let idx = 0;
    const piece = async () => {
      await receiver.handleMessage(encodeChunkHeader({ idx, offset: idx * 4, size: 4, ts: 0 }));
      await receiver.handleMessage(new ArrayBuffer(4));
      idx += 1;
    };
    const h = { recordingId: 'rec', screenReceivers: new Map([[1, receiver]]), screenLive: new Map([[1, 'p-sam']]) };
    const read = () => collectTrackHealth(h, [{ peerId: 'p-sam', name: 'Sam Rivera', expected: true }]);
    await piece();
    render(<CallStage {...call} readTrackHealth={read} />);
    await piece();
    tick();
    expect(picture(SAMS).getByText(CHIP)).toBeInTheDocument();
    const alerts = screen.queryAllByRole('alert').length;

    await piece();
    expect(onError).toHaveBeenCalledTimes(1);
    tick();
    expect(screen.queryByText(CHIP)).toBeNull();
    await piece();
    tick();
    expect(screen.queryByText(CHIP)).toBeNull();
    tick(10 * 60_000);
    expect(screen.queryByText(CHIP)).toBeNull();
    expect(screen.queryAllByRole('alert')).toHaveLength(alerts);
  });

  it('is never on your own shared picture, nor on a guest’s page', () => {
    const mine = { key: 'own:screen:1', track: 'screen' as const };
    const read = () => [camera(), { ...mine, bytes: (n += 1000) }];
    const own = { screenSharing: true, localScreenStream: stream('mine') };
    const { unmount } = render(<CallStage {...call} {...own} readTrackHealth={read} />);
    tick();
    expect(screen.queryByText(CHIP)).toBeNull();
    unmount();
    render(<CallStage {...call} role="guest" canRecord={false} readTrackHealth={() => [camera(), file('p-sam')]} />);
    tick();
    expect(screen.queryByText(CHIP)).toBeNull();
  });

  it('leaves the sentence of who shares its own room, and passes the accessibility check', async () => {
    vi.useRealTimers();
    const health = [camera(), file('p-sam')];
    const { container } = render(<CallStage {...call} readTrackHealth={() => health.map((r) => ({ ...r, bytes: (n += 1000) }))} />);
    expect(await screen.findByText(CHIP, undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(picture(SAMS).getByText('Sam is sharing their screen')).toHaveClass('mr-9', '@[320px]:mr-16', '@[24rem]:mr-48');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('draws only itself for a sample, and mounts no picture again as it comes and goes', () => {
    let stopped = false;
    render(<CallStage {...call} readTrackHealth={() => [camera(), file('p-sam', { stopped })]} />);
    const videos = [...document.querySelectorAll('video')];
    expect(videos.length).toBeGreaterThanOrEqual(4);
    const before = drawn.stage;
    tick();
    expect(screen.getByText(CHIP)).toBeInTheDocument();
    stopped = true;
    tick();
    expect(screen.queryByText(CHIP)).toBeNull();
    expect(drawn.stage).toBe(before);
    expect([...document.querySelectorAll('video')].every((v, i) => v === videos[i])).toBe(true);
  });
});

describe('the line of a device that only presents', () => {
  const maya = { peerId: 'p-maya', name: 'Maya Chen', stream: null, role: 'host' as const };
  const sam = { peerId: 'p-sam', name: 'Sam', stream: null, role: 'guest' as const };
  const props = {
    ...baseProps,
    role: 'guest' as const,
    canRecord: false,
    remotePeers: [maya],
    hostName: 'Maya',
    phase: 'recording' as const,
    roomRecording: true,
    screenSharing: true,
    links: { 'p-maya': { up: true, lostAt: null } },
  };
  const REACHING = 'Your screen is reaching Maya';
  const NOT_REACHING = 'Your recording isn’t reaching Maya';
  const CONNECTING = 'Connecting to Maya…';
  const up = { 'p-maya': { up: true, lostAt: null } };
  const down = { 'p-maya': { up: false, lostAt: null } };
  const bar = () => within(screen.getByTestId('status-bar'));
  let n = 0;
  const growing = (): TrackReading[] => [{ key: 'own:screen:1', track: 'screen', bytes: (n += 1000), acked: 0 }];

  it.each([
    ['its share reaches nobody', true, null, NOT_REACHING],
    ['its share is saved', true, 'saved' as const, REACHING],
    ['a guest’s share is not saved, but their camera arrives', false, null, 'Your recording is reaching Maya'],
  ])('%s', (_, companion, saves, words) => {
    const read = () => (companion ? growing() : [...growing(), { key: 'own:camera', track: 'camera' as const, bytes: n, acked: n }]);
    render(<CallStage {...props} companion={companion} readTrackHealth={read} readOwnShare={() => saves} />);
    tick(2000);
    expect(bar().getByText(words)).toBeInTheDocument();
    for (const other of [REACHING, NOT_REACHING, 'Your recording is reaching Maya']) {
      if (other !== words) expect(bar().queryByText(other)).toBeNull();
    }
  });

  it('does not warn while the channel of a new share is still opening, nor in the seconds after it', () => {
    let recorder = false;
    render(
      <CallStage {...props} companion readTrackHealth={() => (recorder ? growing() : [])} readOwnShare={() => (recorder ? 'saved' : null)} />
    );
    const watch = (ms: number) => {
      for (let t = 0; t < ms; t += 100) {
        tick(100);
        expect(screen.queryByText(NOT_REACHING)).toBeNull();
      }
    };
    watch(2500);
    recorder = true;
    watch(3000);
    expect(screen.getByText(REACHING)).toBeInTheDocument();
  });

  it('warns about a share that begins while the host is not in the take', () => {
    let recorder = false;
    render(<CallStage {...props} companion readTrackHealth={() => (recorder ? growing() : [])} readOwnShare={() => null} />);
    tick();
    expect(screen.queryByText(NOT_REACHING)).toBeNull();
    recorder = true;
    tick();
    expect(screen.getByText(NOT_REACHING)).toBeInTheDocument();
  });

  const notSaved = (): null => null;
  const isSaved = (): 'saved' => 'saved';
  const idle = { phase: 'in-call' as const, roomRecording: false };
  const over = { phase: 'done' as const, roomRecording: false, lastTakeRecorded: false };
  it.each([
    ['before a take', { ...idle, links: up }, '✓', REACHING],
    ['before a take, with a host who has no name', { ...idle, hostName: null, links: up }, '✓', 'Your screen is reaching the host'],
    ['before a take, while it connects to the host', { ...idle, links: down }, '…', CONNECTING],
    ['in a take, while it connects to the host', { links: down, readTrackHealth: growing, readOwnShare: () => 'saved' as const }, '…', CONNECTING],
    ['in a take that lost both the share and the connection', { links: down, readTrackHealth: growing, readOwnShare: notSaved }, '!', NOT_REACHING],
    ['in a take that lost the share after the room closed its tab', { links: {}, readTrackHealth: growing, readOwnShare: notSaved }, '!', NOT_REACHING],
    ['in a take whose file has not begun', { links: up, readTrackHealth: () => [], readOwnShare: () => null }, '✓', REACHING],
    ['in a take that leaves it out', { ...idle, roomRecording: true, notRecorded: true, links: up }, '✓', REACHING],
    ['after a take that recorded nothing here', { ...over, links: up }, '✓', REACHING],
  ])('%s', (_, over, dot, words) => {
    render(<CallStage {...props} companion {...over} />);
    tick(2000);
    expect(bar().getByText(words).previousElementSibling).toHaveTextContent(dot);
  });

  const ANY = /reaching|Connecting to/;
  it.each([
    ['shares nothing', { ...idle, screenSharing: false }],
    ['shares nothing in a take', { screenSharing: false, readTrackHealth: growing, readOwnShare: notSaved }],
    ['has no host', { ...idle, remotePeers: [sam] }],
    ['has no host in a take', { remotePeers: [sam], readTrackHealth: growing, readOwnShare: notSaved }],
    ['the room closed in a take', { links: {}, readTrackHealth: growing, readOwnShare: isSaved }],
    ['the room closed in a take that is over', { ...over, links: {} }],
    ['is the host’s own', { ...idle, role: 'host' as const, remotePeers: [sam] }],
    ['is no Present-only device', { ...idle, companion: false }],
  ])('draws none on a device that %s', (_, over) => {
    render(<CallStage {...props} companion {...over} />);
    tick(2000);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent(ANY);
  });

  it('leaves the line of a take that is being saved', () => {
    render(<CallStage {...props} companion phase="finalizing" roomRecording={false} />);
    expect(bar().getByText('Keep this tab open')).toBeInTheDocument();
    expect(bar().queryByText(REACHING)).toBeNull();
  });

  const REACHED = 'Your recording reached Maya';
  const NOT_REACHED = 'Your recording may not have reached Maya';
  it.each([
    ['its own words', { lastTakeRecorded: true }, REACHED, 0],
    ['what an earlier take still owes', { backupUnsent: true }, NOT_REACHED, 0],
    ['the backup', { lastTakeRecorded: true, backupUrl: 'blob:b' }, REACHED, 1],
    ['the WAV backup', { lastTakeRecorded: true, wavBackupUrl: 'blob:w' }, REACHED, 1],
    ['a screen of the last take', { lastTakeRecorded: true, lastTakeBackups: [guestFile()] }, REACHED, 1],
    ['a file of an earlier take', { backupUnsent: true, earlierTakeBackups: [guestFile()] }, NOT_REACHED, 1],
  ])('never takes the place of what the last take left: %s', (_, left, words, downloads) => {
    // Also when the device stopped sharing: what the take left does not depend on the live picture.
    for (const screenSharing of [true, false]) {
      const { unmount } = render(<CallStage {...props} companion {...over} {...left} screenSharing={screenSharing} />);
      const line = bar().getByText(words);
      expect(bar().queryByText(REACHING)).toBeNull();
      if (downloads > 0) {
        fireEvent.click(line);
        expect(within(screen.getByRole('dialog', { name: 'Your safety copy' })).getAllByRole('link')).toHaveLength(downloads);
      }
      unmount();
    }
  });
});
