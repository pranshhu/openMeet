// A guest's start waits up to four times: for the camera channel, the WAV
// channel, browser storage and the shared screen's channel. The host's stop can
// land in each of them. Real here: useRoom, both ends of the recording
// controller, the recorders, the chunk sender and receiver. Faked: signalling,
// the connections, the backups and what the browser itself provides.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRoom } from '@/hooks/useRoom';
import {
  startHostRecording,
  endHostRecording,
  bindHostGuestChannel,
  bindHostAudioChannel,
  bindHostScreenChannel,
  collectFileChecks,
  collectGuestReports,
  type RecordingHandles,
} from '@/hooks/recording-controller';
import { fileVerdict } from '@/lib/sync-report';
import { fakeFolder } from './backup-fakes';

let signalHandlers: Record<string, ((m: any) => void)[]> = {};
let fatalClose: (code: number, reason: string) => void = () => {};
/** Every guest backup made, with whether it runs. */
let backups: { running: boolean }[] = [];
let backupStopMs = 0;
let backupOpenMs = 0;
let backupDir: string | null = null;
let cam: Pair;
let wav: Pair;
let screenPair: Pair;

vi.mock('@/lib/api', () => ({
  getTurnCred: vi.fn().mockResolvedValue({ iceServers: [] }),
  getRoom: vi.fn().mockResolvedValue({ slug: 'abc-defg-hij', expires_at: Date.now() + 10_000_000 }),
  patchRecording: vi.fn().mockResolvedValue({}),
}));
vi.mock('@/lib/host-token', () => ({ getHostToken: vi.fn().mockReturnValue(null) }));
vi.mock('@/lib/signal', () => ({
  SignalClient: vi.fn().mockImplementation((opts: { onFatalClose: typeof fatalClose }) => {
    fatalClose = opts.onFatalClose;
    return {
      connect: vi.fn(),
      close: vi.fn(),
      reconnect: vi.fn(),
      send: vi.fn(() => true),
      on: vi.fn((type: string, handler: (m: any) => void) => {
        (signalHandlers[type] ??= []).push(handler);
      }),
    };
  }),
}));
vi.mock('@/lib/media', () => ({
  MediaManager: vi.fn().mockImplementation(() => ({
    adopt: vi.fn(),
    stop: vi.fn(),
    setAudioEnabled: vi.fn(),
    setVideoEnabled: vi.fn(),
  })),
}));
vi.mock('@/lib/peer', () => ({
  PeerConnection: vi.fn().mockImplementation(() => ({
    start: vi.fn(),
    close: vi.fn(),
    setLocalStream: vi.fn(),
    setLocalStreamAfterFirstOffer: vi.fn(),
    createControlChannel: vi.fn(),
    addTransceiver: vi.fn(),
    restartIce: vi.fn(),
    addTrack: vi.fn(),
    connectionState: 'connected',
    rawConnection: null,
    setPeerCount: vi.fn(),
    whenConnected: vi.fn().mockResolvedValue(undefined),
    createRecordingChannel: vi.fn(() => cam.guest),
    createRecordingAudioChannel: vi.fn(() => wav.guest),
    createRecordingScreenChannel: vi.fn(() => screenPair.guest),
  })),
}));
vi.mock('@/lib/backup-recorder', async () => {
  const actual = await vi.importActual<typeof import('@/lib/backup-recorder')>('@/lib/backup-recorder');
  return {
    ...actual,
    BackupRecorder: vi.fn().mockImplementation((o: { fileName?: string }) => {
      const own = { running: false };
      const host = String(o.fileName).includes('host');
      if (!host) backups.push(own);
      return {
        start: vi.fn(() => {
          own.running = true;
        }),
        writeChunk: vi.fn(),
        whenOpen: vi.fn(() => new Promise((r) => setTimeout(r, host ? 0 : backupOpenMs))),
        get dirName() {
          return backupDir;
        },
        wroteToDisk: true,
        wholeOnDisk: true,
        stop: vi.fn(async () => {
          own.running = false;
          await new Promise((r) => setTimeout(r, host ? 0 : backupStopMs));
          return null;
        }),
        markFinalized: vi.fn().mockResolvedValue(undefined),
      };
    }),
  };
});

/** Records one 8-byte fragment per timeslice. */
class FakeMediaRecorder {
  static isTypeSupported = () => true;
  static all: FakeMediaRecorder[] = [];
  state = 'inactive';
  ondataavailable: ((ev: any) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: unknown = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(readonly stream: any) {
    FakeMediaRecorder.all.push(this);
  }
  private emit() {
    this.ondataavailable?.({ data: { size: 8, arrayBuffer: async () => new ArrayBuffer(8) } });
  }
  start(ms: number) {
    this.state = 'recording';
    this.timer = setInterval(() => this.emit(), ms);
  }
  stop() {
    clearInterval(this.timer);
    this.state = 'inactive';
    this.emit();
    queueMicrotask(() => this.onstop?.());
  }
}

interface Pair {
  guest: any;
  host: any;
  open(): void;
}
/** One DataChannel's two ends, still connecting; `arrives` is the host's ondatachannel. */
function pair(label: string, arrives: (host: any) => void): Pair {
  const end = (): any =>
    Object.assign(new EventTarget(), {
      label,
      readyState: 'connecting',
      bufferedAmount: 0,
      onmessage: null as ((ev: any) => void) | null,
      send(_: unknown) {},
      close() {},
    });
  const guest = end();
  const host = end();
  const wire = (from: any, to: any) => {
    from.send = (d: unknown) => {
      if (from.readyState !== 'open') throw new Error('not open');
      queueMicrotask(() => to.onmessage?.({ data: d }));
    };
    from.close = () => {
      if (from.readyState === 'closed') return;
      from.readyState = to.readyState = 'closed';
      queueMicrotask(() => [from, to].forEach((e) => e.dispatchEvent(new Event('close'))));
    };
  };
  wire(guest, host);
  wire(host, guest);
  return {
    guest,
    host,
    open() {
      if (guest.readyState !== 'connecting') return;
      guest.readyState = host.readyState = 'open';
      arrives(host);
      guest.dispatchEvent(new Event('open'));
    },
  };
}

const track = (id: string, kind: string) =>
  Object.assign(new EventTarget(), {
    id,
    kind,
    enabled: true,
    readyState: 'live',
    stop: vi.fn(),
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
  }) as any;
const stream = (...tracks: any[]) =>
  Object.assign(new EventTarget(), {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  }) as unknown as MediaStream;

const emitSignal = (type: string, payload: Record<string, unknown> = {}) => {
  for (const h of signalHandlers[type] ?? []) h({ type, from: 'host', ...payload });
};
const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const open = (...pairs: Pair[]) => act(async () => pairs.forEach((p) => p.open()));

let folder: ReturnType<typeof fakeFolder>;
/** The take the host's page runs; null once it is saved. */
let hostTake: RecordingHandles | null;

/** Record on the host: its files open, and channels of its own for this take. */
async function hostStarts(id: string) {
  const take = (hostTake = await startHostRecording({
    recordingId: id,
    localStream: stream(track('hv', 'video')),
    dir: folder,
    journal: false,
  }));
  cam = pair(`recording#guest-${id}`, (ch) => {
    if (hostTake === take) void bindHostGuestChannel(ch, take, 'p-guest');
  });
  wav = pair(`recording-audio#guest-${id}`, (ch) => {
    if (hostTake === take) void bindHostAudioChannel(ch, take, 'p-guest');
  });
  screenPair = pair(`recording-screen#guest-${id}`, (ch) => {
    if (hostTake === take) void bindHostScreenChannel(ch, take, undefined, 'p-guest');
  });
  await act(async () => {
    emitSignal('recording-started', { recordingId: id });
    await vi.advanceTimersByTimeAsync(0);
  });
  return take;
}

/** End & save: the stop leaves first, then the host closes its files. Says how long that took. */
async function endAndSave() {
  const take = hostTake!;
  const from = Date.now();
  const saved: { afterMs?: number } = {};
  await act(async () => {
    emitSignal('recording-stop', { recordingId: take.recordingId });
    void endHostRecording(take).then(() => {
      saved.afterMs = Date.now() - from;
      if (hostTake === take) hostTake = null;
    });
    await vi.advanceTimersByTimeAsync(0);
  });
  return saved;
}

async function joined(opts: { screen?: boolean; companion?: boolean } = {}) {
  const { result } = renderHook(() => useRoom('abc-defg-hij'));
  const own = opts.companion ? stream() : stream(track('a1', 'audio'), track('v1', 'video'));
  const screen = opts.screen || opts.companion ? stream(track('s1', 'video')) : undefined;
  await act(async () => {
    await result.current.join(own, 'Gita', false, opts.companion ?? false, screen);
  });
  act(() =>
    emitSignal('role-assigned', {
      role: 'guest',
      peerId: 'p-guest',
      ordinal: 2,
      peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Hana' }],
      recording: false,
    })
  );
  return result;
}

type Room = Awaited<ReturnType<typeof joined>>;

const running = (id: string) =>
  FakeMediaRecorder.all.filter((r) => r.stream.getVideoTracks()[0]?.id === id && r.state === 'recording').length;

function expectNothingRecords(room: Room) {
  expect(running('v1')).toBe(0);
  expect(running('s1')).toBe(0);
  expect(backups.filter((b) => b.running)).toEqual([]);
  expect(room.current.state.phase).toBe('done');
  expect(room.current.state.peerRecording).toBe(false);
}

async function expectNextTakeRecorded(room: Room, id = 'take-next') {
  await hostStarts(id);
  await open(cam, wav);
  await tick(5000);
  expect(room.current.state.phase).toBe('recording');
  expect(running('v1')).toBe(1);
  const saved = await endAndSave();
  await tick(10_000);
  expect(saved.afterMs).toBeLessThan(10_000);
  expectNothingRecords(room);
}

describe('a stop that lands while a guest’s recording is still starting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    signalHandlers = {};
    backups = [];
    backupStopMs = 0;
    backupOpenMs = 0;
    backupDir = null;
    folder = fakeFolder();
    hostTake = null;
    FakeMediaRecorder.all = [];
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    // Raw PCM capture is supported, so the WAV channel is asked for, and hands over no frame.
    vi.stubGlobal(
      'MediaStreamTrackProcessor',
      class {
        readable = { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) };
      }
    );
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each([
    { when: 'opens three seconds later', opensAfter: 3000 },
    { when: 'never opens', opensAfter: null },
  ])('starts nothing when it waits for the WAV channel, which $when', async ({ opensAfter }) => {
    const room = await joined();
    await hostStarts('take-1');
    await open(cam);
    await tick(500);
    await endAndSave();
    if (opensAfter) {
      await tick(opensAfter);
      await open(wav);
    }
    await tick(20_000);
    expectNothingRecords(room);
    await expectNextTakeRecorded(room);
  });

  it('starts nothing when the camera channel opens while the guest is ending', async () => {
    const room = await joined();
    await hostStarts('take-1');
    backupStopMs = 200;
    await tick(500);
    await endAndSave();
    expect(room.current.state.phase).toBe('finalizing');
    await tick(100);
    await open(cam, wav);
    await tick(20_000);
    expectNothingRecords(room);
    await expectNextTakeRecorded(room);
  });

  it('starts nothing when it waits for storage to answer Send my recording later', async () => {
    const room = await joined();
    act(() => room.current.setSendLater(true));
    backupOpenMs = 3000;
    backupDir = 'openmeet-backup-1';
    await hostStarts('take-1');
    await open(cam, wav);
    await tick(500);
    backupStopMs = 5000;
    await endAndSave();
    // Storage answers while the backups are still being closed.
    await tick(3000);
    expect(room.current.state.phase).toBe('finalizing');
    await tick(20_000);
    expectNothingRecords(room);
  });

  it.each([{ after: 'the take has ended', stopMs: 0 }, { after: 'the guest has begun to end', stopMs: 5000 }])(
    'records no shared screen whose channel opens once $after',
    async ({ stopMs }) => {
      const room = await joined({ screen: true });
      await hostStarts('take-1');
      await open(cam, wav);
      await tick(500);
      backupStopMs = stopMs;
      const saved = await endAndSave();
      await tick(3000);
      await open(screenPair);
      await tick(1000);
      expect(running('s1')).toBe(0);
      expect(screenPair.guest.readyState).toBe('closed');
      await tick(20_000);
      expectNothingRecords(room);
      expect(saved.afterMs).toBeLessThan(20_000);

      backupStopMs = 0;
      await hostStarts('take-2');
      await open(cam, wav, screenPair);
      await tick(1000);
      expect(room.current.state.phase).toBe('recording');
      expect([running('v1'), running('s1')]).toEqual([1, 1]);
    }
  );

  it.each([{ opensAfter: 3000 }, { opensAfter: null }])(
    'records no shared screen on a Present-only device whose channel opens after $opensAfter ms',
    async ({ opensAfter }) => {
      const room = await joined({ companion: true });
      await hostStarts('take-1');
      await tick(500);
      await endAndSave();
      if (opensAfter) {
        await tick(opensAfter);
        await open(screenPair);
      }
      await tick(20_000);
      expectNothingRecords(room);
      expect(room.current.state.recordingError).toBeNull();

      await hostStarts('take-2');
      await open(screenPair);
      await tick(1000);
      expect(room.current.state.phase).toBe('recording');
      expect(running('s1')).toBe(1);
    }
  );

  it('records nothing more of a guest whose shared screen is still being sent, also once left out', async () => {
    const room = await joined({ screen: true });
    await hostStarts('take-1');
    await open(cam, wav, screenPair);
    await tick(3000);
    expect([running('v1'), running('s1'), backups.filter((b) => b.running).length]).toEqual([1, 1, 3]);

    screenPair.guest.bufferedAmount = 64 * 1024 * 1024;
    await endAndSave();
    act(() => emitSignal('peer-recorded', { peerId: 'p-guest', recorded: false }));
    await tick(1000);
    expect(room.current.state.phase).toBe('finalizing');
    expect([running('v1'), running('s1'), backups.filter((b) => b.running).length]).toEqual([0, 0, 0]);

    screenPair.guest.bufferedAmount = 0;
    await tick(10_000);
    expectNothingRecords(room);
  });

  it('ends a take once, so the end that waits for a shared screen never lets go of the next take', async () => {
    const room = await joined({ screen: true });
    await hostStarts('take-1');
    await open(cam, wav, screenPair);
    await tick(3000);
    screenPair.guest.bufferedAmount = 64 * 1024 * 1024;
    await endAndSave();
    await tick(1000);
    await hostStarts('take-2');
    // The sender gives the full channel up after 30 s without progress.
    await tick(35_000);
    await open(cam, wav, screenPair);
    await tick(5000);
    expect(room.current.state.phase).toBe('recording');
    expect([running('v1'), running('s1')]).toEqual([1, 1]);

    await endAndSave();
    await tick(10_000);
    expectNothingRecords(room);
  });

  describe('behind an earlier take that is still closing', () => {
    const hostDrops = () =>
      act(() => emitSignal('peer-left', { role: 'host', peerId: 'p-host', reason: 'disconnect', recordingEnded: true }));
    const setRecorded = (recorded: boolean) =>
      act(async () => emitSignal('peer-recorded', { peerId: 'p-guest', recorded }));

    /** A guest in a take that will take ten seconds to close. */
    async function slowToClose() {
      const room = await joined();
      await hostStarts('take-1');
      await open(cam, wav);
      await tick(2000);
      expect(room.current.state.phase).toBe('recording');
      backupStopMs = 10_000;
      return room;
    }

    /** That take's host crashed, and its next take is one the guest cannot start yet. */
    async function waitingBehindOldTake() {
      const room = await slowToClose();
      hostDrops();
      await hostStarts('take-2');
      await tick(1000);
      expect(room.current.state.phase).toBe('finalizing');
      return room;
    }

    it('starts that take once the old one is closed, when nothing stops it', async () => {
      const room = await waitingBehindOldTake();
      await tick(12_000);
      await open(cam, wav);
      await tick(1000);
      expect(room.current.state.phase).toBe('recording');
      expect(running('v1')).toBe(1);
      expect(room.current.state.peerRecording).toBe(true);
    });

    it('never starts a take that was stopped in the wait, and records the next one', async () => {
      const room = await waitingBehindOldTake();
      await endAndSave();
      await tick(12_000);
      await open(cam, wav);
      await tick(20_000);
      expectNothingRecords(room);
      expect(backups).toHaveLength(2);
      backupStopMs = 0;
      await expectNextTakeRecorded(room);
    });

    it('records a third take that is announced after such a stop, still in the wait', async () => {
      const room = await waitingBehindOldTake();
      await endAndSave();
      await tick(1000);
      await hostStarts('take-3');
      await tick(15_000);
      await open(cam, wav);
      // Longer than any end of the old take that is still running.
      await tick(15_000);
      expect(room.current.state.phase).toBe('recording');
      expect(running('v1')).toBe(1);
      expect(backups.filter((b) => b.running)).toHaveLength(2);
    });

    /** The guest's socket dropped and is back, and the Room says that no take runs. */
    const comesBackToNoTake = () =>
      act(() =>
        emitSignal('role-assigned', {
          role: 'guest',
          peerId: 'p-guest',
          ordinal: 2,
          peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Hana' }],
          recording: false,
        })
      );

    it('never starts a take whose stop the guest missed, and records the next one', async () => {
      const room = await waitingBehindOldTake();
      comesBackToNoTake();
      await tick(12_000);
      await open(cam, wav);
      await tick(5000);
      expectNothingRecords(room);
      expect(backups).toHaveLength(2);
      backupStopMs = 0;
      await expectNextTakeRecorded(room);
    });

    it('records that same take when its host resumes it, still in the wait', async () => {
      const room = await waitingBehindOldTake();
      comesBackToNoTake();
      await hostStarts('take-2');
      await tick(12_000);
      await open(cam, wav);
      await tick(1000);
      expect(room.current.state.phase).toBe('recording');
      expect(running('v1')).toBe(1);
      expect(backups.filter((b) => b.running)).toHaveLength(2);
    });

    /** A guest left out of the take that now runs, still closing the one before, when the host drops out. */
    async function leftOutAndHostGone() {
      const room = await slowToClose();
      hostDrops();
      await setRecorded(false);
      await hostStarts('take-2');
      expect(room.current.state).toMatchObject({ phase: 'finalizing', peerRecording: true });
      hostDrops();
      return room;
    }

    it('tells a guest who is left out that the take is over, and counts the next one down', async () => {
      const room = await leftOutAndHostGone();
      expect(room.current.state.peerRecording).toBe(false);

      await setRecorded(true);
      act(() => emitSignal('recording-countdown', { seconds: 3 }));
      expect(room.current.state.peerRecording).toBe(false);
      expect(room.current.state.countdownEndsAt).not.toBeNull();
      await tick(3000);
      await hostStarts('take-3');
      expect(room.current.state.peerRecording).toBe(true);
      await tick(12_000);
      await open(cam, wav);
      await tick(1000);
      expect(room.current.state.phase).toBe('recording');
      expect(running('v1')).toBe(1);
    });

    it('starts nothing for a guest who was left out and is included again while no take runs', async () => {
      const room = await leftOutAndHostGone();
      await setRecorded(true);
      await tick(12_000);
      await open(cam, wav);
      await tick(5000);
      expectNothingRecords(room);
      expect(backups).toHaveLength(2);
    });

    /** The old take has closed, and the guest is recorded by one camera recorder and two Backups made since. */
    async function expectRecordedOnce(room: Room) {
      await tick(12_000);
      await open(cam, wav);
      await tick(1000);
      expect(room.current.state).toMatchObject({ phase: 'recording', peerRecording: true });
      expect(running('v1')).toBe(1);
      expect(backups.map((b) => b.running)).toEqual([false, false, true, true]);
    }

    it('records a guest who was left out and is included again, when the host resumes that take in the wait', async () => {
      const room = await leftOutAndHostGone();
      await setRecorded(true);
      await hostStarts('take-2');
      await expectRecordedOnce(room);
    });

    it('records a guest who was left out during the wait and is included again, when the host resumes that take', async () => {
      const room = await waitingBehindOldTake();
      await setRecorded(false);
      hostDrops();
      await setRecorded(true);
      await hostStarts('take-2');
      await expectRecordedOnce(room);
    });

    it('records a guest once when the host crashes while saving and resumes the take the guest is closing', async () => {
      const room = await slowToClose();
      await endAndSave();
      hostDrops();
      await hostStarts('take-1');
      act(() => emitSignal('recording-started', { recordingId: 'take-1' }));
      expect(room.current.state.phase).toBe('finalizing');
      await expectRecordedOnce(room);
    });

    it('takes the badge off a guest who was left out while the host’s take ran, once that host drops out', async () => {
      const room = await slowToClose();
      await setRecorded(false);
      expect(room.current.state).toMatchObject({ phase: 'finalizing', peerRecording: true });
      hostDrops();
      expect(room.current.state.peerRecording).toBe(false);
    });

    it('never starts for a guest who leaves the call in the wait', async () => {
      const room = await waitingBehindOldTake();
      await act(async () => {
        void room.current.leave();
        await vi.advanceTimersByTimeAsync(12_000);
      });
      expect(backups).toHaveLength(2);
      expect(running('v1')).toBe(0);
      expect(room.current.state.phase).toBe('left');
    });

    it('never starts for a guest who is set as not recorded in the wait, or is out of the room', async () => {
      const leftOut = await waitingBehindOldTake();
      act(() => emitSignal('peer-recorded', { peerId: 'p-guest', recorded: false }));
      await tick(12_000);
      expect(backups).toHaveLength(2);
      expect(leftOut.current.state.phase).toBe('done');

      signalHandlers = {};
      backups = [];
      const removed = await waitingBehindOldTake();
      act(() => fatalClose(4007, 'removed'));
      await tick(12_000);
      expect(backups).toHaveLength(2);
      expect(removed.current.state.phase).toBe('removed');
      expect(running('v1')).toBe(0);
    });

    it('keeps the badge when the host of that take drops out too, until its own recording of it ends', async () => {
      const room = await waitingBehindOldTake();
      act(() => emitSignal('peer-left', { role: 'host', peerId: 'p-host', reason: 'disconnect', recordingEnded: true }));
      expect(room.current.state.peerRecording).toBe(true);
      await tick(12_000);
      await open(cam, wav);
      await tick(1000);
      expect(room.current.state.phase).toBe('recording');
      expect(room.current.state.peerRecording).toBe(true);

      backupStopMs = 0;
      await act(async () => emitSignal('peer-recorded', { peerId: 'p-guest', recorded: false }));
      await tick(1000);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.peerRecording).toBe(false);
    });

    it('clears a queued take and REC when role-assigned reports recording true with notRecorded true', async () => {
      const room = await waitingBehindOldTake();
      act(() =>
        emitSignal('role-assigned', {
          role: 'guest',
          peerId: 'p-guest',
          ordinal: 2,
          peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Hana' }],
          recording: true,
          notRecorded: true,
        })
      );
      hostDrops();
      expect(room.current.state.peerRecording).toBe(false);
      await tick(12_000);
      await open(cam, wav);
      await tick(1000);
      expectNothingRecords(room);
      expect(backups).toHaveLength(2);
    });

    it('clears REC immediately when peer-recorded false arrives after the host dropped while ending', async () => {
      const room = await waitingBehindOldTake();
      hostDrops();
      expect(room.current.state.peerRecording).toBe(true);
      act(() => emitSignal('peer-recorded', { peerId: 'p-guest', recorded: false }));
      expect(room.current.state.peerRecording).toBe(false);
    });
  });

  // The host waits up to 45 s of silence for each file whose channel is open.
  it.each([
    { waits: 'the WAV channel', first: ['cam'], then: ['wav'] },
    { waits: 'the camera channel', first: [], then: ['cam', 'wav'] },
  ])('tells the host, which then does not wait for a guest who gave up at $waits', async ({ first, then }) => {
    const room = await joined();
    const take = await hostStarts('take-1');
    const pairs: Record<string, Pair> = { cam, wav };
    // A folder that is slow to open the guest's file: what the guest says before that is lost.
    const real = folder.getFileHandle.bind(folder);
    folder.getFileHandle = async (name, o) => {
      await new Promise((r) => setTimeout(r, 2000));
      return real(name, o);
    };
    // The host is still stopping its own recorders when the channels arrive.
    let release: () => void = () => {};
    const stopping = new Promise<void>((r) => (release = r));
    take.hostRecorder!.stopAndFlush = () => stopping;

    await open(...first.map((n) => pairs[n]!));
    await tick(200);
    const saved = await endAndSave();
    await tick(500);
    await open(...then.map((n) => pairs[n]!));
    await tick(500);
    release();
    await tick(8000);

    expect(saved.afterMs).toBeLessThan(10_000);
    expectNothingRecords(room);
    const [guest] = await collectGuestReports(take);
    expect(guest).toMatchObject({ abandoned: true, endedEarly: true });
    const checks = await collectFileChecks(take);
    for (const name of [guest!.file!, guest!.wavFile!]) {
      expect(fileVerdict(checks.get(name), 'Gita').text).toContain('Nothing arrived from Gita');
    }
  });
});
