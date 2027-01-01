// A guest is told that the backups may be deleted only while `backupUnsent` is
// false, so a shared screen the host may not have must turn it true. Real here:
// useRoom, the recording controller, the recorders, the chunk senders and the
// backups, over an in-memory browser storage. Faked: signalling, the
// connection and what the browser itself provides.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, renderHook, act } from '@testing-library/react';
import { LeftScreen } from '@/components/LeftScreen';
import { reachedHost, useRoom } from '@/hooks/useRoom';
import { BackupRecorder } from '@/lib/backup-recorder';
import { getScreenStream } from '@/lib/screen';
import { fakeChannel, type FakeChannel } from './backup-fakes';
import { FakeDirectoryHandle, FakeFileHandle } from './fake-opfs';

const ROOM = 'abc-defg-hij';
let signalHandlers: Record<string, ((m: any) => void)[]> = {};
/** The Room closes this tab's socket for good. */
let roomCloses: (code: number, reason: string) => void;
/** The channel each offered backup travels on, by its transfer id. */
const backupChannels: Record<string, FakeChannel> = {};
/** The latest recording channels the guest opened, by their base label. */
const channels = {} as Record<'camera' | 'screen', any>;
/** While it is a list, screens are confirmed only by calling its entries. */
let heldConfirmations: (() => void)[] | null = null;
/** Whether a new channel is open at once, or never opens. */
let channelsOpen = true;
/** The browser refuses a channel for a screen. */
let noScreenChannel = false;
/** A channel to a host that confirms what reached it, as the finish message does: nothing does while `bufferedAmount` is up. */
const channel = (kind: 'camera' | 'screen') => {
  const ch = Object.assign(fakeChannel(kind), { addEventListener: vi.fn() });
  if (!channelsOpen) ch.readyState = 'connecting';
  const send = ch.send.bind(ch);
  let uptoIdx = -1;
  ch.send = (data: any) => {
    send(data);
    if (typeof data !== 'string') return;
    const message = JSON.parse(data);
    if (typeof message.idx === 'number') uptoIdx = message.idx;
    if (message.type === 'clock_ping') {
      const { recordingId, seq, t0 } = message;
      queueMicrotask(() => ch.deliver(JSON.stringify({ type: 'clock_pong', recordingId, seq, t0, t1: Date.now() })));
    }
    if (message.type !== 'recording-finalized' || ch.bufferedAmount > 0) return;
    const word = () => ch.deliver(JSON.stringify({ type: 'ack', recordingId: 'take', uptoIdx, uptoOffset: 0 }));
    if (kind === 'screen' && heldConfirmations) heldConfirmations.push(word);
    else queueMicrotask(word);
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
  patchRecording: vi.fn().mockResolvedValue({}),
}));
vi.mock('@/lib/host-token', () => ({ getHostToken: vi.fn().mockReturnValue(null) }));
vi.mock('@/lib/signal', () => ({
  SignalClient: vi.fn().mockImplementation((opts) => {
    roomCloses = opts.onFatalClose;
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
    createRecordingScreenChannel: vi.fn(() => {
      if (noScreenChannel) throw new Error('no channel');
      return channel('screen');
    }),
    createBackupChannel: vi.fn((name: string) => (backupChannels[name] = fakeChannel(name))),
  })),
}));

/** The length of a recorder's pieces, by its picture. One past the cap above makes the sender give its stream up. */
let pieceBytes = { camera: 8, screen: 8 };
const TOO_MUCH = 200;
/** While it is a list, a screen's recorder hands over its last piece, and stops, only by calling its entries. */
let heldStops: (() => void)[] | null = null;
/** Hands over one piece as it starts and one as it stops. */
class FakeMediaRecorder {
  static isTypeSupported = () => true;
  state = 'inactive';
  ondataavailable: ((ev: any) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(readonly stream: any) {}
  private emit() {
    const size = pieceBytes[this.stream.getVideoTracks()[0].id as 'camera' | 'screen'];
    this.ondataavailable?.({ data: new Blob([new Uint8Array(size)]) });
  }
  start() {
    this.state = 'recording';
    this.emit();
  }
  stop() {
    this.state = 'inactive';
    const finish = () => {
      this.emit();
      queueMicrotask(() => this.onstop?.());
    };
    if (heldStops && this.stream.getVideoTracks()[0].id === 'screen') heldStops.push(finish);
    else finish();
  }
}

let guestTracks: any[] = [];
const track = (id: string, kind: string) => {
  const made = Object.assign(new EventTarget(), {
    id,
    kind,
    enabled: true,
    readyState: 'live',
    stop: vi.fn(),
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
  }) as any;
  guestTracks.push(made);
  return made;
};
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
  const room = await joinedGuest(kind, stream(track('screen', 'video')));
  await startTake(room, 'take-1');
  return room;
}

async function joinedGuest(kind: Kind, screen?: MediaStream, ...mic: any[]) {
  const { result } = renderHook(() => useRoom(ROOM));
  const companion = kind === 'who only presents';
  await act(async () => {
    await result.current.join(
      companion ? stream() : stream(track('camera', 'video'), ...mic),
      'Gita',
      false,
      companion,
      screen
    );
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
type Room = Awaited<ReturnType<typeof presentingGuest>>;

/** Long enough for the backups' directories to be open, so their files have names to be offered under. */
const settled = () => act(async () => void (await new Promise((r) => setTimeout(r, 50))));
async function until(room: Room, phase: string) {
  for (let i = 0; i < 100 && room.current.state.phase !== phase; i += 1) await settled();
  expect(room.current.state.phase).toBe(phase);
}
/** The host's word on the last stretch comes a moment after the take has ended. */
async function untilSafe(room: Room) {
  for (let i = 0; i < 100 && room.current.state.backupUnsent; i += 1) await settled();
  expect(room.current.state.backupUnsent).toBe(false);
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
  heldConfirmations = null;
  heldStops = null;
  channelsOpen = true;
  noScreenChannel = false;
  guestTracks = [];
  pieceBytes = { camera: 8, screen: 8 };
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  const storage = new FakeDirectoryHandle();
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => storage },
  });
  let urls = 0;
  globalThis.URL.createObjectURL = vi.fn(() => `blob:${++urls}`);
  globalThis.URL.revokeObjectURL = vi.fn();
});
let backupStop: { mockRestore(): void } | undefined;
let fullDisk: { mockRestore(): void } | undefined;
afterEach(() => {
  backupStop?.mockRestore();
  fullDisk?.mockRestore();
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
      how: 'the guest stopped presenting, and its channel closed while that stretch was still being sent',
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
    await untilSafe(room);

    await startTake(room, 'take-2');
    await settled();
    await stopPresenting(room);
    await endTake(room);
    await untilSafe(room);
  });

  it('does not keep the guest live after Leave when the host never confirms it', async () => {
    const room = await presentingGuest(kind);
    await settled();
    heldConfirmations = [];
    const at = Date.now();
    await act(() => room.current.leave());
    // These channels never report that they closed, so this is the limit on that wait.
    expect(Date.now() - at).toBeLessThan(4000);
    expect(guestTracks.map((t) => t.stop.mock.calls.length > 0)).toEqual(kind === 'who only presents' ? [true] : [true, true]);
    expect(room.current.state.phase).toBe('left');
    expect(room.current.state.backupUnsent).toBe(true);
  }, 60_000);

  it('still counts after a take that ended with an error when the host’s word on an earlier take comes', async () => {
    const room = await presentingGuest(kind);
    await settled();
    heldConfirmations = [];
    await endTake(room);
    await startTake(room, 'take-2');
    await settled();
    channels.screen.readyState = 'closed';
    backupStop = vi.spyOn(BackupRecorder.prototype, 'stop').mockRejectedValue(new Error('storage'));
    await endTake(room);
    expect(room.current.state.recordingError).toBe('Sending your recording didn’t finish (storage).');
    expect(room.current.state.backupUnsent).toBe(true);
    await wordComes(0);
    expect(room.current.state.backupUnsent).toBe(true);
  }, 60_000);
});

/** The host's word on the `n`th stretch comes, and the page has had the time to hear it. */
async function wordComes(n: number) {
  await act(async () => {
    heldConfirmations![n]!();
    await new Promise((r) => setTimeout(r, 250));
  });
}

describe('the host’s word on a shared screen that comes after the take', () => {
  it('settles it, and the next take can begin before that', async () => {
    const room = await presentingGuest('who only presents');
    await settled();
    heldConfirmations = [];
    await endTake(room);
    expect(room.current.state.backupUnsent).toBe(true);
    await startTake(room, 'take-2');
    await wordComes(0);
    expect(room.current.state.phase).toBe('recording');
    expect(room.current.state.backupUnsent).toBe(false);
  }, 60_000);

  it.each([
    { first: 'the first take', order: [0, 1] },
    { first: 'the second take', order: [1, 0] },
  ])('leaves the other take open when it is about $first', async ({ order }) => {
    const room = await presentingGuest('who only presents');
    await settled();
    heldConfirmations = [];
    await endTake(room);
    await startTake(room, 'take-2');
    await settled();
    await endTake(room);
    await wordComes(order[0]!);
    expect(room.current.state.backupUnsent).toBe(true);
    await wordComes(order[1]!);
    expect(room.current.state.backupUnsent).toBe(false);
  }, 60_000);

  it('settles a take that ended with an error when nothing else of it is left', async () => {
    const room = await presentingGuest('who only presents');
    await settled();
    heldConfirmations = [];
    backupStop = vi.spyOn(BackupRecorder.prototype, 'stop').mockRejectedValue(new Error('storage'));
    await endTake(room);
    expect(room.current.state.backupUnsent).toBe(true);
    await wordComes(0);
    expect(room.current.state.backupUnsent).toBe(false);
  }, 60_000);

  it('does not settle a camera that was not offered', async () => {
    pieceBytes.camera = TOO_MUCH;
    const room = await presentingGuest('who is also on camera');
    await settled();
    heldConfirmations = [];
    await emitSignal('peer-recorded', { peerId: 'p-guest', recorded: false });
    await until(room, 'done');
    expect(room.current.state.backupTransfers).toEqual([]);
    expect(room.current.state.backupUnsent).toBe(true);
    await wordComes(0);
    expect(room.current.state.backupUnsent).toBe(true);
  }, 60_000);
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

  it('has nothing unsent while the host’s word on a shared screen that is offered too is awaited', async () => {
    const room = await presentingGuest('who is also on camera');
    await settled();
    heldConfirmations = [];
    await endTake(room);
    expect(offered(room)).toEqual(['camera', 'screen']);
    expect(room.current.state.backupUnsent).toBe(false);
  }, 60_000);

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

describe('a shared screen whose only whole copy is in this tab', () => {
  /** This browser gives no storage, so every backup stays in memory and has no name. */
  const noStorage = () => Reflect.deleteProperty(navigator, 'storage');
  const screens = (room: Room) => room.current.state.lastTakeBackups.filter((f) => f.kind === 'screen');

  it('is kept whole when the guest stopped presenting just before the take ended', async () => {
    noStorage();
    const room = await presentingGuest('who only presents');
    await settled();
    heldConfirmations = [];
    heldStops = [];
    await stopPresenting(room);
    await emitSignal('recording-stop', { recordingId: 'take-1' });
    await settled();
    expect(room.current.state.phase).toBe('finalizing');
    await act(async () => heldStops![0]!());
    await until(room, 'done');
    expect(vi.mocked(URL.createObjectURL).mock.calls.map(([blob]) => (blob as Blob).size)).toEqual([16]);
  }, 60_000);

  it.each(KINDS)('is held for a guest %s until the host’s word comes', async (kind) => {
    noStorage();
    const room = await presentingGuest(kind);
    await settled();
    heldConfirmations = [];
    await stopPresenting(room);
    await endTake(room);
    expect(room.current.state.heldInTab).toBe(true);
    expect(screens(room)).toMatchObject([{ tabOnly: true, notArrived: true, transferId: null }]);
    await wordComes(0);
    expect(room.current.state.heldInTab).toBe(false);
    expect(screens(room)).toMatchObject([{ tabOnly: true, notArrived: false }]);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  }, 60_000);

  it.each(KINDS)('is let go of for a guest %s when it arrived', async (kind) => {
    noStorage();
    const room = await presentingGuest(kind);
    await settled();
    await stopPresenting(room);
    await act(async () => void (await new Promise((r) => setTimeout(r, 250))));
    await endTake(room);
    expect(room.current.state.drained).toBe(true);
    expect(screens(room)).toEqual([]);
    expect(room.current.state.heldInTab).toBe(false);
    expect(room.current.state.lastTakeRecorded).toBe(true);
  });

  it.each(KINDS)('carries the start of its own take for a guest %s', async (kind) => {
    noStorage();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const starts = [new Date(2026, 0, 2, 14, 5).getTime(), new Date(2026, 0, 2, 14, 20).getTime()];
      const minutesOn = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
      vi.setSystemTime(starts[0]!);
      const room = await presentingGuest(kind);
      await settled();
      heldConfirmations = [];
      minutesOn(5);
      await endTake(room);
      vi.setSystemTime(starts[1]!);
      await startTake(room, 'take-2');
      await settled();
      await stopPresenting(room);
      minutesOn(5);
      await endTake(room);
      await startTake(room, 'take-3');
      await endTake(room);
      expect(screens(room)).toEqual([]);
      expect(room.current.state.earlierTakeBackups.map((f) => [f.kind, f.startedAtMs])).toEqual([
        ['screen', starts[0]],
        ['screen', starts[1]],
      ]);
      expect(room.current.state.heldInTab).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  }, 60_000);

  /** A guest whose screen arrived, and is offered to the host with a camera that did not. */
  async function offeredWithCamera() {
    // The folders open, so the backups have names, and take nothing.
    fullDisk = vi.spyOn(FakeFileHandle.prototype, 'createWritable').mockRejectedValue(new Error('full'));
    pieceBytes.camera = TOO_MUCH;
    const room = await presentingGuest('who is also on camera');
    await settled();
    await stopPresenting(room);
    await act(async () => void (await new Promise((r) => setTimeout(r, 250))));
    await endTake(room);
    pieceBytes.camera = 8;
    return room;
  }

  it('is listed under its name when it arrived and is offered with a camera that did not', async () => {
    const room = await offeredWithCamera();
    const offered = room.current.state.backupTransfers.find((t) => t.kind === 'screen')!;
    expect(screens(room)).toMatchObject([{ tabOnly: true, notArrived: false, transferId: offered.id }]);
  });

  /** Not now: the host answers every offer with a file of no bytes. */
  const hostTurnsDown = (room: Room, kinds = ['camera', 'screen']) =>
    act(async () => {
      for (const { id } of room.current.state.backupTransfers.filter((t) => kinds.includes(t.kind))) {
        backupChannels[id]!.deliver(
          JSON.stringify({ type: 'recording-finalized', recordingId: '', totalBytes: 0, sha256: '' })
        );
      }
      await new Promise((r) => setTimeout(r, 50));
    });
  async function cleanTake(room: Room) {
    await startTake(room, 'take-2');
    await settled();
    await endTake(room);
    expect(room.current.state.drained).toBe(true);
  }

  it.each(['before', 'only after'])(
    'stays on offer when it arrived and the host turned it down %s a clean second take ended',
    async (when) => {
      const room = await offeredWithCamera();
      const { url } = screens(room)[0]!;
      // The camera asks for itself; what is left to ask for is the screen.
      act(() => room.current.markBackupDownloaded(room.current.state.backupBlobUrl!));
      if (when === 'before') await hostTurnsDown(room);
      await cleanTake(room);
      if (when === 'only after') await hostTurnsDown(room);
      expect(room.current.state.backupTransfers.map((t) => t.status)).toEqual(['failed', 'failed']);
      expect(room.current.state.earlierTakeBackups.filter((f) => f.kind === 'screen').map((f) => f.url)).toEqual([url]);
      expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(url);
      expect(room.current.state.heldInTab).toBe(false);
    }
  );

  it('is let go of when it arrived and the host saved it before the second take ended', async () => {
    const room = await offeredWithCamera();
    const { url } = screens(room)[0]!;
    // The camera is past the cap above, so the host can take only the screen.
    await hostTurnsDown(room, ['camera']);
    const ch = backupChannels[room.current.state.backupTransfers.find((t) => t.kind === 'screen')!.id]!;
    await act(async () => {
      ch.deliver(JSON.stringify({ type: 'resume_offset', lastIdx: -1 }));
      const whole = await vi.waitFor(() => {
        const last = ch.sent.find((m) => typeof m === 'string' && m.includes('recording-finalized'));
        expect(last).toBeDefined();
        return last;
      });
      ch.deliver(whole);
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(room.current.state.backupTransfers.map((t) => t.status)).toEqual(['failed', 'saved']);
    await cleanTake(room);
    expect(room.current.state.earlierTakeBackups.map((f) => f.kind)).toEqual(['camera']);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
  });
});

describe('a shared screen whose copy is whole in this browser', () => {
  const screens = (room: Room) => room.current.state.lastTakeBackups.filter((f) => f.kind === 'screen');
  /** The guest stops presenting, and the host's word on it comes before the take ends. */
  async function screenArrives(room: Room) {
    await stopPresenting(room);
    await act(async () => void (await new Promise((r) => setTimeout(r, 250))));
    await endTake(room);
  }

  it.each(KINDS)('is on offer for a guest %s when it did not arrive, also after a good take, and holds no tab', async (kind) => {
    const room = await presentingGuest(kind);
    await settled();
    channels.screen.readyState = 'closed';
    await endTake(room);
    expect(screens(room)).toMatchObject([
      { tabOnly: false, notArrived: true, transferId: expect.stringContaining('-screen-') },
    ]);
    expect(vi.mocked(URL.createObjectURL).mock.calls.map(([blob]) => (blob as Blob).size).at(-1)).toBe(16);
    expect(room.current.state.heldInTab).toBe(false);

    const { url } = screens(room)[0]!;
    await startTake(room, 'take-2');
    await settled();
    await screenArrives(room);
    expect(screens(room)).toEqual([]);
    expect(room.current.state.earlierTakeBackups.map((f) => f.url)).toEqual([url]);
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(url);
    expect(room.current.state).toMatchObject({ backupUnsent: true, heldInTab: false });
  }, 60_000);

  it.each(KINDS)('is not on offer for a guest %s when it arrived', async (kind) => {
    const room = await presentingGuest(kind);
    await settled();
    await screenArrives(room);
    expect(screens(room)).toEqual([]);
  });
});

/** The page after leaving a take that did not all arrive. */
const afterLeaving = async (room: Room) => {
  await act(() => room.current.leave());
  expect(room.current.state.backupUnsent).toBe(true);
  return render(
    createElement(LeftScreen, { slug: ROOM, state: room.current.state, hostName: 'Hana', onDownload: () => {} })
  ).container;
};

describe('the page after leaving, for a guest whose camera arrived and whose shared screen did not', () => {
  const IN_BROWSER = 'Your recording is in this browser.';

  it('leads to the screen', async () => {
    const room = await presentingGuest('who is also on camera');
    await settled();
    channels.screen.readyState = 'closed';
    await endTake(room);
    const { url } = room.current.state.lastTakeBackups.find((f) => f.kind === 'screen')!;
    const page = await afterLeaving(room);
    expect(page).toHaveTextContent(IN_BROWSER);
    expect([...page.querySelectorAll('.bg-primary')].map((el) => el.getAttribute('href'))).toEqual([url]);
  }, 60_000);

  it('does not call the camera the missing recording when the browser kept nothing of the screen', async () => {
    const room = await presentingGuest('who is also on camera');
    await settled();
    channels.screen.readyState = 'closed';
    backupStop = vi.spyOn(BackupRecorder.prototype, 'stop').mockRejectedValueOnce(new Error('storage'));
    await stopPresenting(room);
    await endTake(room);
    const page = await afterLeaving(room);
    expect(page).toHaveTextContent('Part of your recording may not have reached Hana');
    expect(page).not.toHaveTextContent(IN_BROWSER);
    expect(page.querySelector('.bg-primary')).toHaveTextContent('Back to home');
    expect(page.querySelector('a[download]')).toHaveClass('underline');
  }, 60_000);
});

describe('a take whose channel opened late, so that its start is only in the guest’s own copy', () => {
  /** A take of a guest on camera, whose channel to the host opens this long after the press on Record. */
  async function takeOpening(afterMs: number) {
    const now = vi.spyOn(performance, 'now');
    try {
      const room = await joinedGuest('who is also on camera');
      channelsOpen = false;
      await emitSignal('recording-started', { recordingId: 'take-1' });
      await settled();
      const pressedAt = performance.now();
      now.mockReturnValue(pressedAt + afterMs);
      channels.camera.readyState = 'open';
      await act(async () => {
        for (const [type, opened] of channels.camera.addEventListener.mock.calls) if (type === 'open') opened();
      });
      await until(room, 'recording');
      return room;
    } finally {
      now.mockRestore();
    }
  }

  it('is offered to the host from the disk, and is not said to have arrived', async () => {
    const room = await takeOpening(3000);
    await endTake(room);
    expect(room.current.state).toMatchObject({ backupQueued: true, heldInTab: false, drained: false });
    expect(reachedHost(room.current.state)).toBe(false);
    expect(room.current.state.lastTakeBackups).toMatchObject([{ kind: 'camera', tabOnly: false, notArrived: true }]);
    expect(room.current.state.backupTransfers).toHaveLength(1);
  }, 60_000);

  it('is held in the tab when it is on no disk, and the page says so, also after leaving', async () => {
    Reflect.deleteProperty(navigator, 'storage');
    const room = await takeOpening(3000);
    await endTake(room);
    expect(room.current.state).toMatchObject({ backupUnsent: true, backupQueued: false, heldInTab: true });
    expect(room.current.state.lastTakeBackups).toMatchObject([{ kind: 'camera', tabOnly: true, notArrived: true }]);
    const page = await afterLeaving(room);
    expect(page).toHaveTextContent('Part of your recording may not have reached Hana');
    expect(page).not.toHaveTextContent('reached the host');
  }, 60_000);

  it('counts as arrived when the channel opened in time', async () => {
    const room = await takeOpening(1000);
    await endTake(room);
    await untilSafe(room);
    expect(room.current.state).toMatchObject({ backupUnsent: false, backupQueued: false, heldInTab: false, drained: true });
  }, 60_000);
});

describe('a guest the host removes just after they stopped presenting', () => {
  it('has the camera and the microphone off as soon as both are recorded, and keeps the camera and the screen', async () => {
    Reflect.deleteProperty(navigator, 'storage');
    const room = await joinedGuest('who is also on camera', stream(track('screen', 'video')), track('mic', 'audio'));
    const live = () => guestTracks.filter((t) => t.id !== 'screen' && !t.stop.mock.calls.length).map((t) => t.id);
    await startTake(room, 'take-1');
    await settled();
    heldStops = [];
    await stopPresenting(room);
    await act(async () => roomCloses(4007, 'removed'));
    await settled();
    // The take goes on until the guest presses Stop and save my recording.
    expect(room.current.state.phase).toBe('recording');
    expect(live()).toEqual(['mic', 'camera']);

    act(() => void room.current.endRecording());
    await settled();
    expect(room.current.state.phase).toBe('finalizing');
    expect(live()).toEqual([]);

    await act(async () => heldStops![0]!());
    await until(room, 'removed');
    expect(room.current.state.lastTakeBackups.map((f) => f.kind)).toEqual(['camera', 'screen']);
    expect(vi.mocked(URL.createObjectURL).mock.calls.map(([blob]) => (blob as Blob).size)).toEqual([16, 16]);
  });
});

// The host's own second page: the Room seats it as a guest beside the host, and as the host once it is back alone.
describe('a guest who only presents and becomes the host without a reload', () => {
  /** The screen's file did not reach the host and is only in this tab. */
  async function becomesHost() {
    Reflect.deleteProperty(navigator, 'storage');
    const room = await presentingGuest('who only presents');
    await settled();
    channels.screen.readyState = 'closed';
    await endTake(room);
    const [file] = room.current.state.lastTakeBackups;
    expect(file).toMatchObject({ kind: 'screen', tabOnly: true, notArrived: true });
    await emitSignal('role-assigned', { role: 'host', peerId: 'p-back', ordinal: 3, peers: [], recording: false });
    expect(room.current.state.role).toBe('host');
    return { room, url: file!.url };
  }
  const expectKept = (room: Room, url: string) => {
    expect(room.current.state.earlierTakeBackups.map((f) => f.url)).toEqual([url]);
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(url);
    expect(room.current.state.heldInTab).toBe(true);
  };

  it('keeps that file on offer when another take is asked for', async () => {
    const { room, url } = await becomesHost();
    act(() => room.current.newTake());
    expect(room.current.state.lastTakeBackups).toEqual([]);
    expectKept(room, url);
  });

  it('keeps that file on offer beside those of a take it records as the host', async () => {
    const { room, url } = await becomesHost();
    // A clean take, with nothing of its own that is only in this tab.
    const storage = new FakeDirectoryHandle();
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => storage } });
    const folder = new FakeDirectoryHandle('Podcast');
    vi.stubGlobal('showDirectoryPicker', async () => folder);
    await act(async () => void (await room.current.startRecording()));
    expect(room.current.state.phase).toBe('recording');
    await settled();
    await act(async () => void (await room.current.endRecording()));
    expect(room.current.state).toMatchObject({ phase: 'done', recordingError: null, sidecarFiles: { chapters: null } });
    expect(room.current.state.lastTakeBackups).toMatchObject([{ kind: 'screen', tabOnly: false }]);
    expectKept(room, url);
  });
});

describe('a shared screen that this browser did not record at all', () => {
  it.each(KINDS)('is known to be missing after the take of a guest %s, without a copy and without asking to share again', async (kind) => {
    vi.mocked(getScreenStream).mockImplementation(async () => stream(track('screen', 'video')));
    const room = await joinedGuest(kind);
    await startTake(room, 'take-1');
    noScreenChannel = true;
    await act(async () => void (await room.current.toggleScreenShare()));
    await settled();
    expect(room.current.state.recordingReason).toBe('own-screen');
    // The next share is recorded, and that does not bring this one back.
    noScreenChannel = false;
    await stopPresenting(room);
    await act(async () => void (await room.current.toggleScreenShare()));
    await settled();
    expect(room.current.state.recordingReason).toBeNull();
    await stopPresenting(room);
    await act(async () => void (await new Promise((r) => setTimeout(r, 250))));
    await endTake(room);
    expect(room.current.state).toMatchObject({ recordingReason: null, drained: true, backupUnsent: true });
    expect(room.current.state.lastTakeBackups.filter((f) => f.kind === 'screen')).toEqual([]);
  }, 60_000);

  it('leaves no red notice behind when nothing else was shared', async () => {
    vi.mocked(getScreenStream).mockImplementation(async () => stream(track('screen', 'video')));
    const room = await joinedGuest('who is also on camera');
    await startTake(room, 'take-1');
    noScreenChannel = true;
    await act(async () => void (await room.current.toggleScreenShare()));
    await settled();
    await endTake(room);
    expect(room.current.state).toMatchObject({ recordingError: null, recordingReason: null, backupUnsent: true });
  }, 60_000);

  it('is said after its own take and on the page after leaving, and not again after a later take that arrived', async () => {
    vi.mocked(getScreenStream).mockImplementation(async () => stream(track('screen', 'video')));
    const room = await joinedGuest('who is also on camera');
    await startTake(room, 'take-1');
    noScreenChannel = true;
    await act(async () => void (await room.current.toggleScreenShare()));
    await settled();
    await stopPresenting(room);
    await endTake(room);
    expect(room.current.state.backupUnsent).toBe(true);

    await startTake(room, 'take-2');
    await settled();
    await emitSignal('recording-stop', { recordingId: 'take-2' });
    await until(room, 'done');
    await untilSafe(room);
    const page = await afterLeaving(room);
    expect(page).toHaveTextContent('Part of your recording may not have reached Hana');
  }, 60_000);
});

describe('a take in which a guest who only presents recorded no screen', () => {
  it('is known to have recorded nothing when the guest never shared', async () => {
    const room = await joinedGuest('who only presents');
    await startTake(room, 'take-1');
    await endTake(room);
    expect(room.current.state.drained).toBe(true);
    expect(room.current.state.lastTakeRecorded).toBe(false);
  });

  it('is known to have recorded nothing when the screen’s channel never opened', async () => {
    channelsOpen = false;
    const room = await joinedGuest('who only presents', stream(track('screen', 'video')));
    await emitSignal('recording-started', { recordingId: 'take-1' });
    await settled();
    await endTake(room);
    expect(room.current.state.lastTakeRecorded).toBe(false);
  });
});
