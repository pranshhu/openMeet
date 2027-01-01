// "Your recording reached …" says that the host confirmed the last piece of every file.
// Real here: useRoom, both ends of the recording controller, the senders, the
// receivers and the backups. Faked: signalling, the connection (each channel
// delays what it carries), the host's folder and what the browser provides.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { encodeChunkHeader } from '@openmeet/protocol';
import { reachedHost, useRoom } from '@/hooks/useRoom';
import { bindHostChannel } from '@/hooks/recording-controller';
import { BackupRecorder } from '@/lib/backup-recorder';
import { ChunkReceiver } from '@/lib/chunk-receiver';
import { getScreenStream } from '@/lib/screen';
import { DiskFullError } from '@/lib/fs-writer';
import { openTakeJournal } from '@/lib/take-journal';
import { fakeChannel, type FakeChannel } from './backup-fakes';
import { FakeDirectoryHandle, FakeFileHandle } from './fake-opfs';

const ROOM = 'abc-defg-hij';
/** One way over the connection. */
const DELAY = 20;
type Kind = 'camera' | 'wav' | 'screen';

let delay = DELAY;

/** One end of a channel: what it sends arrives `delay` later. */
class End extends EventTarget {
  readyState = 'open';
  binaryType = '';
  bufferedAmount = 0;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onbufferedamountlow: (() => void) | null = null;
  other!: End;
  /** Acks this end keeps back until `letGo`. */
  held: string[] = [];
  holds = false;
  send(data: string | ArrayBuffer) {
    if (this.readyState !== 'open') throw new Error('the channel is not open');
    if (this.holds && typeof data === 'string' && data.includes('"type":"ack"')) this.held.push(data);
    else setTimeout(() => this.other.readyState === 'open' && this.other.onmessage?.({ data }), delay);
  }
  letGo() {
    this.holds = false;
    this.held.splice(0).forEach((ack) => this.send(ack));
  }
  /** Both ends hear of it once everything this end had sent is there, or never. */
  neverCloses = false;
  close() {
    if (this.readyState !== 'open') return;
    this.readyState = 'closing';
    if (!this.neverCloses) setTimeout(() => this.drop(), delay + 5);
  }
  /** The connection is gone, and what was under way with it. */
  drop() {
    for (const end of [this, this.other]) {
      if (end.readyState === 'closed') continue;
      end.readyState = 'closed';
      end.dispatchEvent(new Event('close'));
    }
  }
}

/** What the host does with the next take's file of each kind. */
interface HostFile {
  /** The folder refuses this write, counted from 0. */
  refuses?: number;
  /** The file opened after the take was saved, so nobody listens. */
  opensLate?: boolean;
  /** The host's word is kept back until `letGo`. */
  holds?: boolean;
  /** The guest's end never reports that it closed. */
  neverCloses?: boolean;
}
let host: Partial<Record<Kind, HostFile>> = {};
/** The host's ends of the latest take. */
let ends = {} as Record<Kind, End>;
let receivers = {} as Record<Kind, ChunkReceiver>;
const connect = (kind: Kind) => {
  const guest = new End();
  const mine = new End();
  guest.other = mine;
  mine.other = guest;
  ends[kind] = mine;
  const file = host[kind] ?? {};
  mine.holds = Boolean(file.holds);
  guest.neverCloses = Boolean(file.neverCloses);
  let writes = 0;
  const receiver = new ChunkReceiver({
    recordingId: 'take',
    writer: { write: async () => { if (writes++ === file.refuses) throw new DiskFullError(); } } as never,
    sendControl: (json) => mine.readyState === 'open' && mine.send(json),
    onError: () => {},
  });
  receivers[kind] = receiver;
  if (!file.opensLate) bindHostChannel(mine as never, receiver);
  return guest;
};

/** How long the connection still needs when it is first waited for; 0 is one that is up. */
let connectsAfter = 0;

let signalHandlers: Record<string, ((m: any) => void)[]> = {};
let fatalClose: (code: number, reason: string) => void = () => {};
/** Every state the page was drawn with. */
let drawn: ReturnType<typeof useRoom>['state'][] = [];
/** The channel each offered backup travels on, by its transfer id. */
let backupChannels: Record<string, FakeChannel> = {};

vi.mock('@/lib/api', () => ({
  getTurnCred: vi.fn().mockResolvedValue({ iceServers: [] }),
  getRoom: vi.fn().mockResolvedValue({ slug: 'abc-defg-hij', expires_at: Date.now() + 10_000_000 }),
}));
vi.mock('@/lib/host-token', () => ({ getHostToken: vi.fn().mockReturnValue(null) }));
vi.mock('@/lib/signal', () => ({
  SignalClient: vi.fn().mockImplementation((opts: { onFatalClose: typeof fatalClose }) => {
    fatalClose = opts.onFatalClose;
    return {
      connect: vi.fn(),
      close: vi.fn(),
      send: vi.fn(),
      on: vi.fn((type: string, handler: (m: any) => void) => {
        (signalHandlers[type] ??= []).push(handler);
      }),
    };
  }),
}));
vi.mock('@/lib/screen', async () => ({
  ...(await vi.importActual<typeof import('@/lib/screen')>('@/lib/screen')),
  getScreenStream: vi.fn(),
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
    close: vi.fn(() => Object.values(ends).forEach((end) => end.drop())),
    setLocalStream: vi.fn(),
    setLocalStreamAfterFirstOffer: vi.fn(),
    setPeerCount: vi.fn(),
    createControlChannel: vi.fn(),
    addTrack: vi.fn(),
    removeTrack: vi.fn(),
    get connectionState() {
      return connectsAfter ? 'connecting' : 'connected';
    },
    whenConnected: vi.fn(async () => {
      if (connectsAfter) await new Promise((resolve) => setTimeout(resolve, connectsAfter));
      connectsAfter = 0;
    }),
    createRecordingChannel: vi.fn(() => connect('camera')),
    createRecordingAudioChannel: vi.fn(() => connect('wav')),
    createRecordingScreenChannel: vi.fn(() => connect('screen')),
    createBackupChannel: vi.fn((name: string) => (backupChannels[name] = fakeChannel(name))),
  })),
}));

let recorders: FakeMediaRecorder[] = [];
/** Hands over three pieces: as it starts, a moment later, and as it stops. */
class FakeMediaRecorder {
  static isTypeSupported = () => true;
  state = 'inactive';
  ondataavailable: ((ev: any) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((ev: { error: Error }) => void) | null = null;
  constructor(readonly stream: MediaStream) {
    recorders.push(this);
  }
  private emit() {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(8)]) });
  }
  start() {
    this.state = 'recording';
    this.emit();
    setTimeout(() => this.emit(), 10);
  }
  stop() {
    this.state = 'inactive';
    this.emit();
    queueMicrotask(() => this.onstop?.());
  }
}
/** A microphone that gives one frame: the WAV is its first header, its samples and its last header. */
class FakeTrackProcessor {
  readable = new ReadableStream({
    start(c) {
      c.enqueue({
        sampleRate: 48000,
        numberOfChannels: 1,
        numberOfFrames: 4,
        allocationSize: () => 16,
        copyTo: () => {},
        close: () => {},
      });
      c.close();
    },
  });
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

/** Time passes, in steps small enough for each answer to be heard. */
const pass = (ms: number) =>
  act(async () => {
    for (let at = 0; at < ms; at += 10) await vi.advanceTimersByTimeAsync(10);
  });
const emitSignal = async (type: string, payload: Record<string, unknown> = {}) => {
  await act(async () => {
    for (const h of signalHandlers[type] ?? []) h({ type, from: 'host', ...payload });
  });
  await pass(200);
};

async function joinedGuest(screen?: MediaStream) {
  const { result } = renderHook(() => {
    const room = useRoom(ROOM);
    drawn.push(room.state);
    return room;
  });
  await act(async () => {
    await result.current.join(stream(track('camera', 'video'), track('mic', 'audio')), 'Gita', false, false, screen);
  });
  await emitSignal('role-assigned', {
    role: 'guest',
    peerId: 'p-guest',
    ordinal: 2,
    peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Hana' }],
    recording: false,
  });
  return result;
}
type Room = Awaited<ReturnType<typeof joinedGuest>>;
async function startTake(room: Room) {
  await emitSignal('recording-started', { recordingId: 'take' });
  expect(room.current.state.phase).toBe('recording');
}
async function endTake(room: Room) {
  await emitSignal('recording-stop', { recordingId: 'take' });
  for (let i = 0; i < 400 && room.current.state.phase !== 'done'; i += 1) await pass(100);
  expect(room.current.state.phase).toBe('done');
}
async function take(room: Room) {
  await startTake(room);
  await endTake(room);
}
const offered = (room: Room) => room.current.state.backupTransfers.map((t) => t.kind);
/** The status bar reads "Your recording reached …", as `CallStage` decides it. */
const saysSent = ({ current: { state } }: Room) => reachedHost(state);
const file = (room: Room, kind: Kind) => room.current.state.lastTakeBackups.find((f) => f.kind === kind);
/** This browser gives no storage, so every backup stays in memory and has no name. */
const noStorage = () => Reflect.deleteProperty(navigator, 'storage');

let storage: FakeDirectoryHandle;
/** The safety copies in this browser's storage that say the host has them. */
const delivered = () =>
  [...storage.entries.values()]
    .filter((dir) => dir instanceof FakeDirectoryHandle && dir.entries.has('delivered'))
    .map((dir) => (dir.name.includes('-screen-') ? 'screen' : dir.name.includes('-audio-') ? 'wav' : 'camera'));

let fullDisk: { mockRestore(): void } | undefined;
beforeEach(() => {
  host = {};
  ends = {} as typeof ends;
  receivers = {} as typeof receivers;
  delay = DELAY;
  connectsAfter = 0;
  signalHandlers = {};
  drawn = [];
  backupChannels = {};
  recorders = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  vi.stubGlobal('MediaStreamTrackProcessor', FakeTrackProcessor);
  storage = new FakeDirectoryHandle();
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => storage } });
  let urls = 0;
  globalThis.URL.createObjectURL = vi.fn(() => `blob:${++urls}`);
  globalThis.URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  fullDisk?.mockRestore();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'storage');
});

describe('a guest’s take of which the host did not confirm everything', () => {
  it.each<[string, HostFile]>([
    ['the folder refused a piece in the middle of the camera file', { refuses: 1 }],
    ['the folder refused the last piece of the camera file', { refuses: 2 }],
    ['the camera file was open only after the take was saved', { opensLate: true }],
  ])('does not read as sent, and the camera’s backup is offered after 30 seconds, when %s', async (_how, camera) => {
    host = { camera };
    const room = await joinedGuest();
    await take(room);
    expect(room.current.state.drained).toBe(true);
    expect(room.current.state.backupUnsent).toBe(true);
    expect(offered(room)).toEqual([]);
    expect(file(room, 'camera')?.notArrived).toBe(true);

    await pass(31_000);
    // The WAV was confirmed, so it is not offered.
    expect(offered(room)).toEqual(['camera']);
    expect(file(room, 'camera')?.transferId).toBe(room.current.state.backupTransfers[0]!.id);
    expect(file(room, 'wav')?.notArrived).toBe(false);
    expect(room.current.state.drained).toBe(true);
    expect(room.current.state.backupQueued).toBe(false);
    expect(saysSent(room)).toBe(false);
  });

  it('is offered as soon as the channel closes, because no word can come any more', async () => {
    host = { wav: { holds: true } };
    const room = await joinedGuest();
    await take(room);
    ends.wav.close();
    await pass(200);
    expect(offered(room)).toEqual(['audio']);
  });

  it('stays in this tab, and is asked for, when its backup is only in memory', async () => {
    noStorage();
    host = { camera: { refuses: 2 } };
    const room = await joinedGuest();
    await take(room);
    await pass(31_000);
    expect(offered(room)).toEqual([]);
    expect(room.current.state).toMatchObject({ drained: true, backupUnsent: true, heldInTab: true });
  });

  it('is offered from an earlier take, and the later take is not touched', async () => {
    // The folders open, so the backups have names, and take nothing: only this tab has them.
    fullDisk = vi.spyOn(FakeFileHandle.prototype, 'createWritable').mockRejectedValue(new Error('full'));
    host = { camera: { opensLate: true } };
    const room = await joinedGuest();
    await take(room);
    host = {};
    await take(room);
    await pass(500);
    expect(offered(room)).toEqual([]);
    expect(room.current.state.earlierTakeBackups).toMatchObject([{ kind: 'camera', notArrived: true }]);
    await pass(31_000);
    expect(offered(room)).toEqual(['camera']);
    expect(room.current.state.earlierTakeBackups).toMatchObject([
      { kind: 'camera', transferId: room.current.state.backupTransfers[0]!.id },
    ]);
    expect(room.current.state.lastTakeBackups.map((f) => f.notArrived)).toEqual([false, false]);
    expect(room.current.state.drained).toBe(true);
  });

  it('is not offered when the guest left before the word came', async () => {
    host = { camera: { holds: true } };
    const room = await joinedGuest();
    await take(room);
    await act(() => room.current.leave());
    await pass(31_000);
    expect(offered(room)).toEqual([]);
    expect(room.current.state.backupUnsent).toBe(true);
  });

  it('is not offered when the host set the guest as not recorded meanwhile', async () => {
    host = { camera: { holds: true } };
    const room = await joinedGuest();
    await take(room);
    await emitSignal('peer-recorded', { peerId: 'p-guest', recorded: false });
    await pass(31_000);
    expect(offered(room)).toEqual([]);
    expect(room.current.state.backupUnsent).toBe(true);
  });

  it('is not offered when the host removed the guest before the word came', async () => {
    host = { camera: { holds: true } };
    const room = await joinedGuest();
    await startTake(room);
    await emitSignal('recording-stop', { recordingId: 'take' });
    expect(room.current.state.phase).toBe('finalizing');
    act(() => fatalClose(4007, 'removed'));
    await pass(31_000);
    expect(room.current.state).toMatchObject({ phase: 'removed', drained: true, backupUnsent: true });
    expect(room.current.state.backupTransfers).toEqual([]);
  });

  it('does not offer a shared screen, which is only known not to be confirmed', async () => {
    host = { screen: { holds: true } };
    const room = await joinedGuest(stream(track('screen', 'video')));
    await take(room);
    await pass(31_000);
    expect(offered(room)).toEqual([]);
    expect(room.current.state.backupUnsent).toBe(true);
  });

  it('does not offer the WAV a second time when it went with a camera that did not leave this device', async () => {
    host = { wav: { holds: true } };
    const room = await joinedGuest();
    await startTake(room);
    ends.camera.drop();
    // The camera's file is given up after 30 seconds. The word on the WAV has gone on until then.
    setTimeout(() => {
      ends.wav.holds = false;
      ends.wav.send(JSON.stringify({ type: 'ack', recordingId: 'take', uptoIdx: 0, uptoOffset: 0 }));
    }, 20_000);
    await endTake(room);
    expect(room.current.state.drained).toBe(false);
    expect(offered(room)).toEqual(['camera', 'audio']);
    // Not now: the host answers the offers with files of no bytes.
    await act(async () => {
      for (const { id } of room.current.state.backupTransfers) {
        backupChannels[id]!.deliver(JSON.stringify({ type: 'recording-finalized', recordingId: '', totalBytes: 0, sha256: '' }));
      }
    });
    await pass(31_000);
    expect(offered(room)).toEqual(['camera', 'audio']);
  });
});

describe('a guest’s take that the host confirms', () => {
  // Nobody ends the host's take here, as when the host still waits for another guest.
  it('reads as sent within a second, and nothing is offered', async () => {
    const room = await joinedGuest();
    expect(room.current.state.recordedHere).toBe(false);
    await take(room);
    expect(room.current.state.recordedHere).toBe(true);
    await pass(1000);
    expect(saysSent(room)).toBe(true);
    await pass(31_000);
    expect(offered(room)).toEqual([]);
    expect(saysSent(room)).toBe(true);
  });

  it('is waited for while the word goes on, however slowly it comes', async () => {
    host = { camera: { holds: true } };
    const room = await joinedGuest();
    await take(room);
    ends.camera.holds = false;
    for (const uptoIdx of [0, 1, 2]) {
      expect(room.current.state.backupUnsent).toBe(true);
      await pass(25_000);
      act(() => ends.camera.send(JSON.stringify({ type: 'ack', recordingId: 'take', uptoIdx, uptoOffset: 0 })));
    }
    await pass(200);
    expect(offered(room)).toEqual([]);
    expect(saysSent(room)).toBe(true);
  });

  it('lets go of the only copy, and keeps its link, when the word comes after the take', async () => {
    noStorage();
    host = { camera: { holds: true } };
    const room = await joinedGuest();
    await take(room);
    await pass(500);
    const before = file(room, 'camera')!;
    expect(before.notArrived).toBe(true);
    expect(room.current.state).toMatchObject({ backupUnsent: true, heldInTab: true });
    act(() => ends.camera.letGo());
    await pass(200);
    expect(file(room, 'camera')).toEqual({ ...before, notArrived: false });
    expect(room.current.state).toMatchObject({ backupUnsent: false, heldInTab: false });
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    expect(saysSent(room)).toBe(true);
  });

  it('does not hold up Leave when the word does not come', async () => {
    host = { camera: { holds: true }, wav: { holds: true } };
    const room = await joinedGuest();
    await startTake(room);
    const at = Date.now();
    let left = 0;
    act(() => void room.current.leave().then(() => (left = Date.now())));
    await pass(2000);
    expect(left - at).toBeGreaterThan(0);
    expect(left - at).toBeLessThan(1000);
    expect(room.current.state.phase).toBe('left');
  });
});

describe('the second in which the host’s word may still come', () => {
  const stop = async (room: Room) => {
    await startTake(room);
    await act(async () => signalHandlers['recording-stop']!.forEach((h) => h({ type: 'recording-stop', from: 'host', recordingId: 'take' })));
  };
  /** How long the page takes to reach the phase. */
  const until = async (room: Room, phase: string) => {
    let ms = 0;
    for (; ms < 5000 && room.current.state.phase !== phase; ms += 10) await pass(10);
    expect(room.current.state.phase).toBe(phase);
    return ms;
  };

  it.each([
    ['the camera and the microphone', false],
    ['a shared screen too', true],
  ])('is not drawn as unconfirmed when the word comes (%s)', async (_what, shares) => {
    const room = await joinedGuest(shares ? stream(track('screen', 'video')) : undefined);
    await take(room);
    await pass(1000);
    expect(saysSent(room)).toBe(true);
    expect(drawn.some((s) => s.phase === 'done' && s.backupUnsent)).toBe(false);
  });

  it.each(['camera', 'screen'] as const)('is over after a second when the word on the %s does not come', async (kind) => {
    host = { [kind]: { holds: true } };
    const room = await joinedGuest(stream(track('screen', 'video')));
    await stop(room);
    const ms = await until(room, 'done');
    expect(ms).toBeGreaterThanOrEqual(1000);
    // The clock round, and what the timers of the ending add to it.
    expect(ms).toBeLessThan(1500);
    expect(room.current.state.backupUnsent).toBe(true);
    expect(saysSent(room)).toBe(false);
  });

  // 0: before the files have left. 400: while only the word is missing.
  it.each([
    ['the next take', 0, 'camera'],
    ['the next take', 400, 'camera'],
    ['Leave', 0, 'camera'],
    ['Leave', 400, 'camera'],
    ['a removal', 400, 'camera'],
    ['a removal', 400, 'screen'],
  ])('is not waited for by %s, %i ms after the stop (%s)', async (what, at, kind) => {
    host = { [kind]: { holds: true } };
    const room = await joinedGuest(kind === 'screen' ? stream(track('screen', 'video')) : undefined);
    await stop(room);
    await pass(at);
    expect(room.current.state.phase).toBe('finalizing');
    await act(async () => {
      if (what === 'Leave') void room.current.leave();
      else if (what === 'a removal') fatalClose(4007, 'removed');
      else signalHandlers['recording-started']!.forEach((h) => h({ type: 'recording-started', from: 'host', recordingId: 'take-2' }));
    });
    const phase = what === 'Leave' ? 'left' : what === 'a removal' ? 'removed' : 'recording';
    expect(await until(room, phase)).toBeLessThan(400);
  });

  it('is not waited for by a next take that ends this one itself', async () => {
    // No word at all, so the page does not know which take it is in and takes the new one for the next.
    host = { camera: { holds: true }, wav: { holds: true } };
    const room = await joinedGuest();
    await emitSignal('recording-started');
    host = {};
    await act(async () => signalHandlers['recording-started']!.forEach((h) => h({ type: 'recording-started', from: 'host', recordingId: 'take-2' })));
    expect(room.current.state.phase).toBe('finalizing');
    expect(await until(room, 'recording')).toBeLessThan(400);
    expect(room.current.state.drained).toBe(true);
    expect(room.current.state.backupUnsent).toBe(true);
  });
});

describe('a guest who leaves during a take', () => {
  const allThere = () => (['camera', 'wav', 'screen'] as const).map((kind) => receivers[kind].allArrived);
  /** Presses Leave call; the answer is how long it took. */
  const leaves = (room: Room) => {
    const at = Date.now();
    const took: { ms?: number } = {};
    act(() => void room.current.leave().then(() => (took.ms = Date.now() - at)));
    return took;
  };
  const presenting = async () => {
    const room = await joinedGuest(stream(track('screen', 'video')));
    await startTake(room);
    return room;
  };

  it('has the last pieces and the finish messages at the host before the connection is closed', async () => {
    const room = await presenting();
    delay = 300;
    const took = leaves(room);
    await pass(5000);
    expect(allThere()).toEqual([true, true, true]);
    expect(room.current.state.phase).toBe('left');
    // One clock round, and the way of the last messages.
    expect(took.ms).toBeLessThan(2500);
  });

  it('has them also when Leave is pressed while the host’s stop is still being answered', async () => {
    const room = await presenting();
    delay = 300;
    await act(async () => signalHandlers['recording-stop']!.forEach((h) => h({ type: 'recording-stop', from: 'host', recordingId: 'take' })));
    leaves(room);
    await pass(5000);
    expect(allThere()).toEqual([true, true, true]);
    expect(room.current.state.phase).toBe('left');
    // The channels are closed by this page, so no word is no sign that something is missing.
    expect(room.current.state.backupTransfers).toEqual([]);
  });

  it('has them also when a backup could not be closed', async () => {
    const stop = vi.spyOn(BackupRecorder.prototype, 'stop').mockRejectedValue(new Error('storage'));
    const room = await presenting();
    delay = 300;
    leaves(room);
    await pass(5000);
    stop.mockRestore();
    expect(allThere()).toEqual([true, true, true]);
    expect(room.current.state.phase).toBe('left');
  });

  it.each(['camera', 'wav', 'screen'] as const)('waits 3 seconds at most for a channel that never reports its end (%s)', async (kind) => {
    host = { [kind]: { neverCloses: true, holds: true } };
    const room = await presenting();
    const took = leaves(room);
    await pass(2800);
    expect(took.ms).toBeUndefined();
    await pass(1200);
    expect(took.ms).toBeGreaterThanOrEqual(3000);
    expect(room.current.state.phase).toBe('left');
  });
});

describe('the host’s word on a file', () => {
  it('is given once for a backlog of pieces, and not again for messages that bring nothing', async () => {
    let tail: Promise<void> = Promise.resolve();
    const receiver = new ChunkReceiver({
      recordingId: 'take',
      // As the folder writes: one after another.
      writer: { write: () => (tail = tail.then(() => new Promise((r) => setTimeout(r, 1)))) } as never,
      sendControl: () => {},
    });
    const word = vi.spyOn(receiver, 'flushAck');
    const channel = new End();
    bindHostChannel(channel as never, receiver);
    const say = (data: string | ArrayBuffer) => channel.onmessage!({ data });
    for (let idx = 0; idx < 50; idx += 1) {
      say(encodeChunkHeader({ idx, offset: idx * 4, size: 4, ts: 1 }));
      say(new ArrayBuffer(4));
    }
    say(JSON.stringify({ type: 'recording-finalized', recordingId: 'g', totalBytes: 0, sha256: '', lastIdx: 49 }));
    await vi.advanceTimersByTimeAsync(60);
    expect(receiver.bytesWritten).toBe(200);
    expect(word).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 100; i += 1) {
      say(new ArrayBuffer(0));
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(word).toHaveBeenCalledTimes(1);
  });

  /** Time passes, and the storage, which no fake timer drives, gets its turns. */
  const waits = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  /** A host's file with its crash copy, and a guest's page that has sent one byte and the finish message. */
  async function finishedFile() {
    const disk = new FakeDirectoryHandle();
    const journal = (await openTakeJournal(
      { room: ROOM, recordingId: 'take', take: 1, hostStartMs: Date.now() },
      async () => disk as never
    ))!;
    const copy = journal.file('guest.mp4');
    const writer = { isClosed: false, write: async () => {} };
    /** The last piece of each word. */
    const words: number[] = [];
    const receiver = new ChunkReceiver({
      recordingId: 'take',
      writer: writer as never,
      journalFile: copy,
      sendControl: (json) => {
        const { type, uptoIdx } = JSON.parse(json);
        if (type === 'ack') words.push(uptoIdx);
      },
    });
    let channel!: End;
    const reconnect = () => bindHostChannel((channel = new End()) as never, receiver);
    reconnect();
    const say = (data: string | ArrayBuffer) => channel.onmessage!({ data });
    let idx = 0;
    const piece = () => {
      say(encodeChunkHeader({ idx, offset: idx, size: 1, ts: 1 }));
      say(new ArrayBuffer(1));
      idx += 1;
    };
    piece();
    say(JSON.stringify({ type: 'recording-finalized', recordingId: 'g', totalBytes: 1, sha256: '', lastIdx: 0 }));
    await waits(100);
    return { journal, copy, writer, receiver, words, reconnect, piece };
  }

  it.each([
    ['on one channel', false],
    ['each on a new channel', true],
  ])('costs a few part files, not one for each piece after the finish message (%s)', async (_how, renews) => {
    const { copy, words, reconnect, piece } = await finishedFile();
    for (let i = 0; i < 300; i += 1) {
      if (renews) reconnect();
      piece();
      await waits(10);
    }
    await waits(2100);
    expect((await copy.parts()).length).toBeLessThanOrEqual(5);
    expect(words.at(-1)).toBe(300);
  });

  it.each([
    ['the same channel', false],
    ['a new channel', true],
  ])('comes at once behind the finish message, and later for a last piece after it, on %s', async (_which, renews) => {
    const { words, reconnect, piece } = await finishedFile();
    expect(words).toEqual([0]);
    if (renews) reconnect();
    piece();
    await waits(2100);
    expect(words).toEqual([0, 1]);
  });

  // A closing file still takes the writes it was given, so those pieces are in it and the guest has to hear so.
  it.each([
    ['stands', false],
    ['is finished', true],
  ])('comes also for a piece that was being written when the file was closed, while the crash copy %s', async (_how, ends) => {
    const { journal, writer, words, piece } = await finishedFile();
    writer.write = () => new Promise((resolve) => setTimeout(resolve, 300));
    piece();
    writer.isClosed = true;
    if (ends) await journal.finish();
    await waits(5000);
    expect(words).toEqual([0, 1]);
  });
});

// The lobby offers to delete what is marked, so a mark too much can cost the only whole copy.
describe('the safety copies that are marked delivered', () => {
  it('are the camera’s and the WAV’s, each once the host has all of it', async () => {
    host = { camera: { holds: true } };
    const room = await joinedGuest();
    await take(room);
    await pass(1000);
    expect(delivered()).toEqual(['wav']);
    act(() => ends.camera.letGo());
    await pass(500);
    expect(delivered().sort()).toEqual(['camera', 'wav']);
  });

  /** For each screen that was shared, in order, whether its copy is marked. */
  const screens = () =>
    [...storage.entries.values()].flatMap((dir) =>
      dir instanceof FakeDirectoryHandle && dir.name.includes('-screen-') ? [dir.entries.has('delivered')] : []
    );

  it('are, of two screens of one person, only the one that arrived whole', async () => {
    vi.mocked(getScreenStream).mockImplementation(async () => stream(track('screen', 'video')));
    const room = await joinedGuest();
    await startTake(room);
    const press = async () => {
      await act(async () => void (await room.current.toggleScreenShare()));
      await pass(500);
    };
    await press();
    await press();
    expect(screens()).toEqual([true]);
    host = { screen: { refuses: 0 } };
    await press();
    await press();
    await endTake(room);
    await pass(121_000);
    expect(screens()).toEqual([true, false]);
  });

  it.each<[string, HostFile]>([
    ['the folder refused the last piece', { refuses: 2 }],
    ['the file was open only after the take was saved', { opensLate: true }],
    ['the host’s word never came', { holds: true }],
  ])('are not the screen’s when %s', async (_how, screen) => {
    host = { screen };
    const room = await joinedGuest(stream(track('screen', 'video')));
    await take(room);
    await pass(121_000);
    expect(screens()).toEqual([false]);
  });

  it('are not the screen’s when its recorder did not hand over everything', async () => {
    const room = await joinedGuest(stream(track('screen', 'video')));
    await startTake(room);
    const ofScreen = recorders.filter((r) => r.stream.getVideoTracks()[0]?.id === 'screen');
    expect(ofScreen.length).toBeGreaterThan(0);
    act(() => ofScreen.forEach((r) => r.onerror?.({ error: new Error('encoder') })));
    await endTake(room);
    await pass(1000);
    expect(screens()).toEqual([false]);
  });

  // The files at the host count from 0 and are confirmed to the end, and still lack what was said before the connection.
  it('are none of a take that began three seconds before the guest was connected, and the guest is not told that it was sent', async () => {
    const room = await joinedGuest();
    connectsAfter = 3_000;
    await emitSignal('recording-started', { recordingId: 'take' });
    await pass(3_500);
    expect(room.current.state.phase).toBe('recording');
    await endTake(room);
    await pass(121_000);
    expect(saysSent(room)).toBe(false);
    expect(delivered()).toEqual([]);
  });

  it.each<[string, HostFile]>([
    ['the folder refused a piece in the middle', { refuses: 1 }],
    ['the folder refused the last piece', { refuses: 2 }],
    ['the file was open only after the take was saved', { opensLate: true }],
    ['the host’s word never came', { holds: true }],
  ])('are not the camera’s when %s', async (_how, camera) => {
    host = { camera };
    const room = await joinedGuest();
    await take(room);
    await pass(121_000);
    expect(delivered()).toEqual(['wav']);
  });

  it('are not the camera’s when its connection was lost before the word came', async () => {
    host = { camera: { holds: true } };
    const room = await joinedGuest();
    await take(room);
    ends.camera.drop();
    await pass(121_000);
    expect(delivered()).toEqual(['wav']);
  });

  it('are none of a take whose stop was missed, because its send ends where the next take begins', async () => {
    const room = await joinedGuest();
    await startTake(room);
    const first = [...storage.entries.keys()];
    await emitSignal('recording-started', { recordingId: 'next-take' });
    await endTake(room);
    await pass(121_000);
    // Both of the next take, neither of the one before it.
    expect(delivered().sort()).toEqual(['camera', 'wav']);
    for (const name of first) expect((storage.entries.get(name) as FakeDirectoryHandle).entries.has('delivered')).toBe(false);
  });

  it('are the shared screen’s too, once the host has all of it', async () => {
    const room = await joinedGuest(stream(track('screen', 'video')));
    await take(room);
    await pass(121_000);
    expect(delivered().sort()).toEqual(['camera', 'screen', 'wav']);
  });
});
