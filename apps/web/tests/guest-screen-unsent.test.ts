// A guest is told that the backups may be deleted only while `backupUnsent` is
// false, so a shared screen the host may not have must turn it true. Real here:
// useRoom, the recording controller, the recorders, the chunk senders and the
// backups, over an in-memory browser storage. Faked: signalling, the
// connection and what the browser itself provides.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRoom } from '@/hooks/useRoom';
import { BackupRecorder } from '@/lib/backup-recorder';
import { fakeChannel } from './backup-fakes';
import { FakeDirectoryHandle } from './fake-opfs';

const ROOM = 'abc-defg-hij';
let signalHandlers: Record<string, ((m: any) => void)[]> = {};
/** The latest recording channels the guest opened, by their base label. */
const channels = {} as Record<'camera' | 'screen', any>;
/** A channel to a host that confirms what reached it, as the finish message does: nothing does while `bufferedAmount` is up. */
const channel = (kind: 'camera' | 'screen') => {
  const ch = Object.assign(fakeChannel(kind), { addEventListener: vi.fn() });
  const send = ch.send.bind(ch);
  let uptoIdx = -1;
  ch.send = (data: any) => {
    send(data);
    if (typeof data !== 'string') return;
    const message = JSON.parse(data);
    if (typeof message.idx === 'number') uptoIdx = message.idx;
    if (message.type !== 'recording-finalized' || ch.bufferedAmount > 0) return;
    queueMicrotask(() => ch.deliver(JSON.stringify({ type: 'ack', recordingId: 'take', uptoIdx, uptoOffset: 0 })));
  };
  return (channels[kind] = ch);
};

vi.mock('@openmeet/protocol', async () => ({
  ...(await vi.importActual<typeof import('@openmeet/protocol')>('@openmeet/protocol')),
  STREAM_BACKLOG_CAP_BYTES: 100,
  DRAIN_NO_PROGRESS_TIMEOUT_MS: 4000,
}));
vi.mock('@/lib/api', () => ({
  getTurnCred: vi.fn().mockResolvedValue({ iceServers: [] }),
  getRoom: vi.fn().mockResolvedValue({ slug: 'abc-defg-hij', expires_at: Date.now() + 10_000_000 }),
}));
vi.mock('@/lib/host-token', () => ({ getHostToken: vi.fn().mockReturnValue(null) }));
vi.mock('@/lib/signal', () => ({
  SignalClient: vi.fn().mockImplementation(() => ({
    connect: vi.fn(),
    close: vi.fn(),
    send: vi.fn(),
    on: vi.fn((type: string, handler: (m: any) => void) => {
      (signalHandlers[type] ??= []).push(handler);
    }),
  })),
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
    setPeerCount: vi.fn(),
    createControlChannel: vi.fn(),
    addTrack: vi.fn(),
    removeTrack: vi.fn(),
    connectionState: 'connected',
    whenConnected: vi.fn().mockResolvedValue(undefined),
    createRecordingChannel: vi.fn(() => channel('camera')),
    createRecordingScreenChannel: vi.fn(() => channel('screen')),
    createBackupChannel: vi.fn((name: string) => fakeChannel(name)),
  })),
}));

/** The length of a recorder's pieces, by its picture. One past the cap above makes the sender give its stream up. */
let pieceBytes = { camera: 8, screen: 8 };
const TOO_MUCH = 200;
/** Hands over one piece as it starts and one as it stops. */
class FakeMediaRecorder {
  static isTypeSupported = () => true;
  state = 'inactive';
  ondataavailable: ((ev: any) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(readonly stream: any) {}
  private emit() {
    const size = pieceBytes[this.stream.getVideoTracks()[0].id as 'camera' | 'screen'];
    this.ondataavailable?.({ data: { size, arrayBuffer: async () => new ArrayBuffer(size) } });
  }
  start() {
    this.state = 'recording';
    this.emit();
  }
  stop() {
    this.state = 'inactive';
    this.emit();
    queueMicrotask(() => this.onstop?.());
  }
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

const emitSignal = (type: string, payload: Record<string, unknown> = {}) =>
  act(async () => {
    for (const h of signalHandlers[type] ?? []) h({ type, from: 'host', ...payload });
  });

type Kind = 'who is also on camera' | 'who only presents';
const KINDS: Kind[] = ['who is also on camera', 'who only presents'];

/** A guest whose shared screen is being recorded in a take. */
async function presentingGuest(kind: Kind) {
  const { result } = renderHook(() => useRoom(ROOM));
  const companion = kind === 'who only presents';
  await act(async () => {
    await result.current.join(
      companion ? stream() : stream(track('camera', 'video')),
      'Gita',
      false,
      companion,
      stream(track('screen', 'video'))
    );
  });
  await emitSignal('role-assigned', {
    role: 'guest',
    peerId: 'p-guest',
    ordinal: 2,
    peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Hana' }],
    recording: false,
  });
  await startTake(result, 'take-1');
  return result;
}
type Room = Awaited<ReturnType<typeof presentingGuest>>;

/** Long enough for the backups' directories to be open, so their files have names to be offered under. */
const settled = () => act(async () => void (await new Promise((r) => setTimeout(r, 50))));
async function until(room: Room, phase: string) {
  for (let i = 0; i < 100 && room.current.state.phase !== phase; i += 1) await settled();
  expect(room.current.state.phase).toBe(phase);
}
async function startTake(room: Room, recordingId: string) {
  await emitSignal('recording-started', { recordingId });
  await until(room, 'recording');
}
async function endTake(room: Room) {
  await emitSignal('recording-stop', { recordingId: 'take-1' });
  await until(room, 'done');
}
const stopPresenting = async (room: Room) => {
  await act(async () => void (await room.current.toggleScreenShare()));
  await settled();
};

beforeEach(() => {
  signalHandlers = {};
  pieceBytes = { camera: 8, screen: 8 };
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  const storage = new FakeDirectoryHandle();
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => storage },
  });
  globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
  globalThis.URL.revokeObjectURL = vi.fn();
});
let backupStop: { mockRestore(): void } | undefined;
afterEach(() => {
  backupStop?.mockRestore();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'storage');
});

describe.each(KINDS)('the shared screen of a guest %s', (kind) => {
  it.each([
    { how: 'its channel closed', lose: async () => void (channels.screen.readyState = 'closed') },
    {
      how: 'the guest stopped presenting while the connection was down',
      lose: async (room: Room) => {
        channels.screen.readyState = 'closed';
        await stopPresenting(room);
      },
    },
    {
      how: 'its channel closed before the host was told that this was all of it',
      lose: async (room: Room) => {
        channels.screen.bufferedAmount = 8;
        await stopPresenting(room);
        channels.screen.readyState = 'closed';
        channels.screen.bufferedAmount = 0;
      },
    },
    {
      how: 'the guest stopped presenting, and its channel closed while the end of the take waited for the host to confirm it',
      lose: async (room: Room) => {
        channels.screen.bufferedAmount = 8;
        await stopPresenting(room);
        setTimeout(() => (channels.screen.readyState = 'closed'), 300);
      },
    },
  ])('is known not to be safe with the host when $how', async ({ lose }) => {
    const room = await presentingGuest(kind);
    await settled();
    await lose(room);
    await endTake(room);
    expect(room.current.state.recordingError).toBeNull();
    expect(room.current.state.drained).toBe(true);
    expect(room.current.state.backupTransfers).toEqual([]);
    expect(room.current.state.backupUnsent).toBe(true);
    channels.screen.bufferedAmount = 0;
  });

  it('is known not to be safe with the host when its stream was given up', async () => {
    pieceBytes.screen = TOO_MUCH;
    const room = await presentingGuest(kind);
    await settled();
    await endTake(room);
    expect(room.current.state.drained).toBe(true);
    expect(room.current.state.backupUnsent).toBe(true);
  });

  it('is known not to be safe with the host when the connection took none of it until the page gave up', async () => {
    const room = await presentingGuest(kind);
    await settled();
    channels.screen.bufferedAmount = 8;
    await stopPresenting(room);
    await act(async () => void (await new Promise((r) => setTimeout(r, 4200))));
    channels.screen.readyState = 'closed';
    await endTake(room);
    expect(room.current.state.backupUnsent).toBe(true);
  }, 15_000);

  it('is known not to be safe with the host when the take did not end cleanly', async () => {
    const room = await presentingGuest(kind);
    await settled();
    channels.screen.readyState = 'closed';
    backupStop = vi.spyOn(BackupRecorder.prototype, 'stop').mockRejectedValue(new Error('storage'));
    await endTake(room);
    expect(room.current.state.recordingError).toBe('Sending your recording didn’t finish (storage).');
    expect(room.current.state.backupUnsent).toBe(true);
  });

  it('does not count when it arrived in full, in two takes', async () => {
    const room = await presentingGuest(kind);
    await settled();
    await endTake(room);
    expect(room.current.state.backupUnsent).toBe(false);

    await startTake(room, 'take-2');
    await settled();
    await stopPresenting(room);
    await endTake(room);
    expect(room.current.state.backupUnsent).toBe(false);
  });
});

describe('a guest whose camera did not all arrive either', () => {
  const offered = (room: Room) => room.current.state.backupTransfers.map((t) => t.kind);
  beforeEach(() => {
    pieceBytes.camera = TOO_MUCH;
  });

  it('has nothing unsent when the shared screen is offered with the camera', async () => {
    pieceBytes.screen = TOO_MUCH;
    const room = await presentingGuest('who is also on camera');
    await settled();
    await stopPresenting(room);
    await endTake(room);
    expect(offered(room)).toEqual(['camera', 'screen']);
    expect(room.current.state.backupUnsent).toBe(false);
  });

  it('has nothing unsent when the shared screen was still being sent, because it is offered too', async () => {
    const room = await presentingGuest('who is also on camera');
    await settled();
    channels.screen.bufferedAmount = 8;
    await stopPresenting(room);
    setTimeout(() => (channels.screen.readyState = 'closed'), 300);
    await endTake(room);
    expect(offered(room)).toEqual(['camera', 'screen']);
    expect(room.current.state.backupUnsent).toBe(false);
  });

  it('has a shared screen unsent whose backup did not stop, and so was not offered', async () => {
    const room = await presentingGuest('who is also on camera');
    await settled();
    channels.screen.readyState = 'closed';
    backupStop = vi.spyOn(BackupRecorder.prototype, 'stop').mockRejectedValueOnce(new Error('storage'));
    await stopPresenting(room);
    await endTake(room);
    expect(offered(room)).toEqual(['camera']);
    expect(room.current.state.backupUnsent).toBe(true);
  });
});
