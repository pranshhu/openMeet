import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { CONNECT_GIVE_UP_MS, useRoom, waitsForFirstConnection, type RoomPhase, type RoomState } from '@/hooks/useRoom';
import { endGuestRecording } from '@/hooks/recording-controller';
import { getTurnCred } from '@/lib/api';
import { getHostToken } from '@/lib/host-token';
import { SignalClient } from '@/lib/signal';

// A guest's first connection may be given up, and nothing else may. The real PeerConnection and the real
// media classes, over a fake RTCPeerConnection and fake tracks.
let signalHandlers: Record<string, ((m: any) => void)[]> = {};
let pcs: FakePC[] = [];
const recorders: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = [];

class FakePC {
  connectionState: RTCPeerConnectionState = 'new';
  signalingState = 'stable';
  onconnectionstatechange: (() => void) | null = null;
  restartIce = vi.fn();
  addTrack = vi.fn(() => ({ getParameters: () => ({ encodings: [] }), setParameters: async () => {} }));
  removeTrack = vi.fn();
  addTransceiver = vi.fn(() => ({}));
  createDataChannel = vi.fn((label: string) =>
    Object.assign(new EventTarget(), { label, readyState: 'open', bufferedAmount: 0, send: vi.fn(), close: vi.fn() })
  );
  getSenders = () => [];
  getTransceivers = () => [];
  getStats = async () => new Map();
  constructor() {
    pcs.push(this);
  }
  close() {
    this.connectionState = 'closed';
  }
  become(state: RTCPeerConnectionState) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

vi.mock('@/lib/api', () => ({
  getTurnCred: vi.fn(),
  getRoom: vi.fn().mockResolvedValue({ slug: 'xyz-test-room', expires_at: Date.now() + 10000 }),
  patchRecording: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/lib/host-token', () => ({ getHostToken: vi.fn().mockReturnValue(null) }));

vi.mock('@/lib/signal', () => ({
  SignalClient: vi.fn().mockImplementation(() => ({
    connect: vi.fn(),
    close: vi.fn(),
    reconnect: vi.fn(),
    send: vi.fn(),
    on: vi.fn((type: string, handler: (m: any) => void) => {
      (signalHandlers[type] ??= []).push(handler);
    }),
  })),
}));

vi.mock('@/lib/recorder', async () => ({
  ...(await vi.importActual<typeof import('@/lib/recorder')>('@/lib/recorder')),
  pickRecordingMime: vi.fn().mockReturnValue('video/mp4'),
}));

vi.mock('@/lib/backup-recorder', async () => ({
  ...(await vi.importActual<typeof import('@/lib/backup-recorder')>('@/lib/backup-recorder')),
  BackupRecorder: vi.fn().mockImplementation(() => {
    const recorder = {
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(new Blob(['backup-bytes'])),
      whenFlushed: vi.fn().mockResolvedValue(undefined),
      markFinalized: vi.fn().mockResolvedValue(undefined),
    };
    recorders.push(recorder);
    return recorder;
  }),
}));

vi.mock('@/hooks/recording-controller', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/recording-controller')>('@/hooks/recording-controller');
  return {
    ...actual,
    startGuestRecording: vi.fn().mockReturnValue({ recordingId: 'rec-local' }),
    endGuestRecording: vi.fn(actual.endGuestRecording),
  };
});

const HOST = { peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Hana' };
const BO = { peerId: 'p-bo', ordinal: 2, role: 'guest', displayName: 'Bo' };

const emit = (type: string, m: object = {}) => {
  for (const handler of signalHandlers[type] ?? []) handler({ type, ...m });
};
const roleAssigned = (peers: unknown[], over: object = {}) =>
  act(() => emit('role-assigned', { role: 'guest', peerId: 'p-me', ordinal: 3, peers, recording: false, ...over }));
const started = () => emit('recording-started', { from: 'host', recordingId: 'rec-1', kind: 'camera', filename: 'a.mp4' });
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

function fakeTracks() {
  return ['audio', 'video'].map((kind) =>
    Object.assign(new EventTarget(), {
      kind,
      enabled: true,
      readyState: 'live',
      stop() {
        this.readyState = 'ended';
      },
    })
  );
}

async function joined() {
  const { result, unmount } = renderHook(() => useRoom('xyz-test-room'));
  const tracks = fakeTracks();
  await act(async () => {
    await result.current.join(new MediaStream(tracks as unknown as MediaStreamTrack[]), 'Ana');
  });
  return { result, unmount, tracks, live: () => tracks.map((t) => t.readyState) };
}

const LIVE = ['live', 'live'];
const ENDED = ['ended', 'ended'];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('RTCPeerConnection', FakePC);
  URL.createObjectURL = vi.fn().mockReturnValue('blob:backup');
  URL.revokeObjectURL = vi.fn();
  vi.mocked(getHostToken).mockReturnValue(null);
  vi.mocked(getTurnCred).mockResolvedValue({ urls: ['stun:stun.example.com'], username: 'u', credential: 'c', ttl: 60 });
  signalHandlers = {};
  pcs = [];
  recorders.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('waitsForFirstConnection', () => {
  const waiting = { phase: 'connecting', role: 'guest', remotePeers: [HOST] } as unknown as RoomState;

  it('is true for a guest who connects while a host is in the room', () => {
    expect(waitsForFirstConnection(waiting)).toBe(true);
    expect(waitsForFirstConnection({ ...waiting, remotePeers: [BO, HOST] as never })).toBe(true);
  });

  it.each<RoomPhase>(['waiting', 'in-call', 'recording', 'finalizing', 'done', 'peer-left', 'left', 'error'])(
    'is false in phase %s',
    (phase) => expect(waitsForFirstConnection({ ...waiting, phase })).toBe(false)
  );

  it.each(['host', 'producer', null] as const)('is false for the role %s', (role) =>
    expect(waitsForFirstConnection({ ...waiting, role })).toBe(false)
  );

  it('is false with no host in the room', () => {
    expect(waitsForFirstConnection({ ...waiting, remotePeers: [BO] as never })).toBe(false);
    expect(waitsForFirstConnection({ ...waiting, remotePeers: [] })).toBe(false);
  });
});

describe('a guest whose first connection never comes up', () => {
  it.each([
    ['a firewall', 'turn:turn.example.com', /^Can’t connect to the other person\. A firewall on one of your networks/],
    ['a server with no relay', 'stun:stun.example.com', /this server has no relay \(TURN\)/],
  ])('is told after 25 s, gets the camera back, and the reason is %s', async (_, url, reason) => {
    vi.mocked(getTurnCred).mockResolvedValue({ urls: [url], username: 'u', credential: 'c', ttl: 60 });
    const { result, live } = await joined();
    roleAssigned([HOST]);
    expect(result.current.state.connectFailed).toBe(false);

    await wait(CONNECT_GIVE_UP_MS - 1);
    expect(result.current.state).toMatchObject({ phase: 'connecting', connectFailed: false });
    expect(result.current.state.connectionWarning).not.toBeNull();
    expect(live()).toEqual(LIVE);

    await wait(1);
    expect(CONNECT_GIVE_UP_MS).toBe(25_000);
    expect(result.current.state).toMatchObject({ phase: 'error', connectFailed: true, connectionWarning: null });
    expect(result.current.state.error).toMatch(reason);
    expect(live()).toEqual(ENDED);
    expect(pcs[0]!.connectionState).toBe('closed');
  });

  it('stops the screen of a present-only device too', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const [, screen] = fakeTracks();
    await act(async () => {
      await result.current.join(new MediaStream(), 'Ana', false, true, new MediaStream([screen as never]));
    });
    roleAssigned([HOST]);
    await wait(CONNECT_GIVE_UP_MS);
    expect(result.current.state.connectFailed).toBe(true);
    expect(screen!.readyState).toBe('ended');
  });

  // Before the page has drawn the end screen: what stops the take is the release, not the phase.
  it('makes no recorder for a take that starts the moment it gives up', async () => {
    const { result, live } = await joined();
    roleAssigned([HOST]);
    act(() => {
      vi.advanceTimersByTime(CONNECT_GIVE_UP_MS);
      expect(result.current.state.phase).toBe('connecting');
      expect(live()).toEqual(ENDED);
      started();
    });
    act(started);
    await wait(1_000);
    expect(recorders).toHaveLength(0);
    expect(result.current.state).toMatchObject({ phase: 'error', connectFailed: true });
  });

  it('counts on from the start when the page reconnects', async () => {
    const { result } = await joined();
    roleAssigned([HOST]);
    await wait(15_000);
    // The host is out of the room for a moment as well.
    roleAssigned([BO]);
    await wait(1_000);
    roleAssigned([HOST, BO]);
    await wait(8_999);
    expect(result.current.state.phase).toBe('connecting');
    await wait(1);
    expect(result.current.state.connectFailed).toBe(true);
  });

  it('counts from the start again after everyone had left', async () => {
    const { result } = await joined();
    roleAssigned([HOST]);
    await wait(20_000);
    act(() => emit('peer-left', { role: 'host', reason: 'disconnect', peerId: 'p-host' }));
    await wait(60_000);
    expect(result.current.state.phase).toBe('peer-left');
    act(() => emit('peer-joined', { ...HOST, peerId: 'p-host-2' }));
    await wait(CONNECT_GIVE_UP_MS - 1);
    expect(result.current.state.phase).toBe('connecting');
    await wait(1);
    expect(result.current.state.connectFailed).toBe(true);
  });

  it.each(['waiting', 'passcode'])('does not count while a reconnect holds them at the door (%s), and counts anew once let in', async (door) => {
    const { result, live } = await joined();
    const socket = vi.mocked(SignalClient).mock.results.at(-1)!.value;
    roleAssigned([HOST]);
    await wait(12_000);
    act(() => emit('door', { state: door }));
    await wait(60_000);
    expect(result.current.state).toMatchObject({ phase: 'connecting', connectFailed: false, door });
    expect(live()).toEqual(LIVE);
    expect(socket.close).not.toHaveBeenCalled();

    roleAssigned([HOST]);
    await wait(CONNECT_GIVE_UP_MS - 1);
    expect(result.current.state).toMatchObject({ phase: 'connecting', connectFailed: false, door: null });
    expect(live()).toEqual(LIVE);
    await wait(1);
    expect(result.current.state).toMatchObject({ phase: 'error', connectFailed: true });
    expect(live()).toEqual(ENDED);
  });

  it('stays gone when they leave before that', async () => {
    const { result } = await joined();
    roleAssigned([HOST]);
    await wait(20_000);
    await act(() => result.current.leave());
    await wait(60_000);
    expect(result.current.state).toMatchObject({ phase: 'left', connectFailed: false });
  });

  it('goes on waiting for another guest while no host is in the room', async () => {
    const { result, live } = await joined();
    roleAssigned([BO]);
    await wait(60_000);
    expect(result.current.state.phase).toBe('connecting');
    expect(live()).toEqual(LIVE);
  });
});

describe('a guest who is recorded, or is about to be', () => {
  /** Still on the connecting page, camera on, with a Backup that runs. */
  function expectRecorded({ result, live }: Awaited<ReturnType<typeof joined>>) {
    expect(result.current.state).toMatchObject({ phase: 'connecting', connectFailed: false, peerRecording: true });
    expect(result.current.state.connectionWarning).not.toBeNull();
    expect(live()).toEqual(LIVE);
    expect(recorders.length).toBeGreaterThan(0);
    for (const r of recorders) {
      expect(r.start).toHaveBeenCalledTimes(1);
      expect(r.stop).not.toHaveBeenCalled();
    }
  }

  it('is never thrown out of a take they joined, and has their downloads when it ends', async () => {
    const page = await joined();
    roleAssigned([HOST], { recording: true });
    await wait(CONNECT_GIVE_UP_MS + 1_000);
    expectRecorded(page);
    await wait(40_000);
    expectRecorded(page);

    act(() => emit('recording-stop', { from: 'host', recordingId: 'rec-1' }));
    await wait(10_000);
    expect(page.result.current.state).toMatchObject({ phase: 'done', connectFailed: false, backupBlobUrl: 'blob:backup' });
  });

  it.each([
    ['falls into the count', 24_000],
    ['falls between the end of the count and the start of the take', 20_500],
  ])('is waited for when the 25 s end %s', async (_, countAt) => {
    const page = await joined();
    roleAssigned([HOST]);
    await wait(countAt);
    act(() => emit('recording-countdown', { seconds: 3 }));
    await wait(25_500 - countAt);
    expect(page.result.current.state.phase).toBe('connecting');
    expect(page.live()).toEqual(LIVE);

    await wait(2_000);
    act(started);
    await wait(60_000);
    expectRecorded(page);
  });

  it('is given up at the next ask when the count is cancelled', async () => {
    const { result, live } = await joined();
    roleAssigned([HOST]);
    await wait(24_000);
    act(() => emit('recording-countdown', { seconds: 3 }));
    await wait(2_000);
    act(() => emit('recording-countdown', { seconds: 0 }));
    await wait(3_999);
    expect(result.current.state.phase).toBe('connecting');
    await wait(1);
    expect(result.current.state.connectFailed).toBe(true);
    expect(live()).toEqual(ENDED);
  });

  it('is asked about again and again while counts follow each other', async () => {
    const { result } = await joined();
    roleAssigned([HOST]);
    for (const at of [24_000, 5_000, 5_000]) {
      await wait(at);
      act(() => emit('recording-countdown', { seconds: 3 }));
    }
    await wait(2_000);
    expect(result.current.state.phase).toBe('connecting');
    await wait(15_000);
    expect(result.current.state.connectFailed).toBe(true);
  });
});

describe('a call that runs', () => {
  /** A guest connected to the host, in the given phase, while Bo's connection never comes up. */
  async function inPhase(phase: RoomPhase) {
    const page = await joined();
    roleAssigned([HOST, BO]);
    act(() => pcs[0]!.become('connected'));
    if (phase !== 'in-call') {
      act(started);
      await wait(100);
    }
    if (phase === 'finalizing') vi.mocked(endGuestRecording).mockReturnValueOnce(new Promise(() => {}));
    if (phase === 'finalizing' || phase === 'done') {
      act(() => emit('recording-stop', { from: 'host', recordingId: 'rec-1' }));
      await wait(100);
    }
    expect(page.result.current.state.phase).toBe(phase);
    return page;
  }

  it.each<RoomPhase>(['in-call', 'recording', 'finalizing', 'done'])(
    'goes on in phase %s with a second person who never connects',
    async (phase) => {
      const { result, live } = await inPhase(phase);
      await wait(60_000);
      expect(result.current.state).toMatchObject({ phase, connectFailed: false });
      expect(live()).toEqual(LIVE);
    }
  );

  it('goes on for a guest who was connected once and whose host left and came back', async () => {
    const { result, live } = await joined();
    roleAssigned([HOST]);
    act(() => pcs[0]!.become('connected'));
    act(() => emit('peer-left', { role: 'host', reason: 'disconnect', peerId: 'p-host' }));
    act(() => emit('peer-joined', { ...HOST, peerId: 'p-host-2' }));
    expect(result.current.state.phase).toBe('connecting');
    await wait(60_000);
    expect(result.current.state.phase).toBe('connecting');
    expect(live()).toEqual(LIVE);
  });

  it.each(['waiting', 'peer-left'])('never gives up for a host, from phase %s, whose guest never connects', async (from) => {
    vi.mocked(getHostToken).mockReturnValue('host-token');
    const { result, live } = await joined();
    roleAssigned(from === 'waiting' ? [] : [BO], { role: 'host' });
    if (from === 'peer-left') act(() => emit('peer-left', { role: 'guest', reason: 'disconnect', peerId: 'p-bo' }));
    expect(result.current.state.phase).toBe(from);
    await wait(30_000);
    expect(result.current.state.phase).toBe(from);
    act(() => emit('peer-joined', { ...BO, peerId: 'p-bo-2' }));
    await wait(60_000);
    expect(result.current.state).toMatchObject({ phase: 'connecting', connectFailed: false });
    expect(live()).toEqual(LIVE);
  });
});
