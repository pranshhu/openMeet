import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRoom } from '@/hooks/useRoom';

// Real PeerConnection over a fake RTCPeerConnection: what a connection reads as
// once it is closed is the wrapper's own doing, so it must not be a stand-in.
let signalHandlers: Record<string, ((m: any) => void)[]> = {};
let pcs: FakePC[] = [];

class FakePC {
  connectionState: RTCPeerConnectionState = 'new';
  onconnectionstatechange: (() => void) | null = null;
  restartIce = vi.fn();
  createDataChannel = vi.fn(() => ({ readyState: 'connecting', addEventListener: vi.fn() }));
  getSenders = () => [];
  constructor() {
    pcs.push(this);
  }
  // A browser closes quietly: the state becomes 'closed' and no event is fired.
  close() {
    this.connectionState = 'closed';
  }
  connect() {
    this.become('connected');
  }
  become(state: RTCPeerConnectionState) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

vi.mock('@/lib/api', () => ({
  getTurnCred: vi.fn().mockResolvedValue({ urls: ['stun:stun.example.com'], username: 'u', credential: 'c', ttl: 60 }),
  getRoom: vi.fn().mockResolvedValue({ slug: 'test-room', expires_at: Date.now() + 10000 }),
  patchRecording: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/lib/host-token', () => ({
  getHostToken: vi.fn().mockReturnValue(null),
}));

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

vi.mock('@/lib/media', () => ({
  MediaManager: vi.fn().mockImplementation(() => ({
    adopt: vi.fn(),
    stop: vi.fn(),
    setAudioEnabled: vi.fn(),
    setVideoEnabled: vi.fn(),
  })),
}));

const emit = (type: string, payload: any) => {
  for (const handler of signalHandlers[type] ?? []) handler(payload);
};

const bo = { peerId: 'p-bo', ordinal: 2, role: 'guest', displayName: 'Bo' };
const host = { peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' };

const roleAssigned = (peers: unknown[]) => ({
  type: 'role-assigned',
  role: 'guest',
  peerId: 'p-guest',
  ordinal: 3,
  peers,
  recording: false,
});

const peerJoined = (p: typeof host) => ({ type: 'peer-joined', ...p });

async function joinedGuest() {
  const { result } = renderHook(() => useRoom('xyz-test-room'));
  const stream = { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream;
  await act(async () => {
    await result.current.join(stream, 'Guest Alice');
  });
  return result;
}

describe('the connection warning after a connection that never connected is closed', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('RTCPeerConnection', FakePC);
    signalHandlers = {};
    pcs = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // When a Room comes back, everyone's socket joins at once, so the Room can
  // announce someone to a tab before the tab's own role-assigned, or after it
  // listed them. Either way the tab opens a second connection for the same
  // person and closes the first, which has not connected.
  it.each([
    ['peer-joined', 'role-assigned'],
    ['role-assigned', 'peer-joined'],
  ])('is not set by the connection a %s then %s replaced', async (first, second) => {
    const message = (kind: string) =>
      kind === 'peer-joined' ? peerJoined(host) : roleAssigned([host]);
    const result = await joinedGuest();

    act(() => emit(first, message(first)));
    act(() => emit(second, message(second)));
    expect(pcs).toHaveLength(2);
    act(() => pcs[1]!.connect());

    // The time the first connection was given to connect runs out.
    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    expect(result.current.state.connectionWarning).toBeNull();
  });

  it('is not set by the connection to a person who left before it connected', async () => {
    const result = await joinedGuest();
    act(() => emit('role-assigned', roleAssigned([host, bo])));
    act(() => pcs[0]!.connect());

    act(() => emit('peer-left', { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-bo' }));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    expect(result.current.state.remotePeers.map((p) => p.peerId)).toEqual(['p-host']);
    expect(result.current.state.connectionWarning).toBeNull();
  });

  describe('when the person with the bad connection has left', () => {
    const UNSTABLE = 'Connection unstable — reconnecting…';
    const boLeft = { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-bo' };

    /** A guest connected to the host and to Bo, whose connection then drops. */
    async function boDrops() {
      const result = await joinedGuest();
      act(() => emit('role-assigned', roleAssigned([host, bo])));
      act(() => pcs.forEach((pc) => pc.connect()));
      act(() => pcs[1]!.become('disconnected'));
      expect(result.current.state.connectionWarning).toBe(UNSTABLE);
      return result;
    }

    it('goes when everyone still in the call is connected', async () => {
      const result = await boDrops();
      act(() => emit('peer-left', boLeft));
      expect(result.current.state.remotePeers.map((p) => p.peerId)).toEqual(['p-host']);
      expect(result.current.state.connectionWarning).toBeNull();
    });

    it('stays while someone still in the call is not connected', async () => {
      const result = await boDrops();
      act(() => pcs[0]!.become('disconnected'));
      act(() => emit('peer-left', boLeft));
      expect(result.current.state.connectionWarning).toBe(UNSTABLE);
      act(() => pcs[0]!.connect());
      expect(result.current.state.connectionWarning).toBeNull();
    });

    it('goes when this page reconnects and nobody is left in the room', async () => {
      const result = await boDrops();
      act(() => emit('role-assigned', roleAssigned([])));
      expect(result.current.state.remotePeers).toEqual([]);
      expect(result.current.state.connectionWarning).toBeNull();
    });
  });

  it('still warns when a connection has not connected 10 seconds after it opened', async () => {
    const result = await joinedGuest();
    act(() => emit('role-assigned', roleAssigned([host])));

    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    expect(result.current.state.connectionWarning).toBe('Connection lost — retrying…');
    expect(pcs[0]!.restartIce).toHaveBeenCalledTimes(1);
  });
});
