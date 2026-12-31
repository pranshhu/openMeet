import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRoom } from '@/hooks/useRoom';

// Real PeerConnection over a fake RTCPeerConnection, as in stale-connection-warning.test.ts.
let signalHandlers: Record<string, ((m: any) => void)[]> = {};
let pcs: FakePC[] = [];
let turnUrls: string[] = [];

class FakePC {
  connectionState: RTCPeerConnectionState = 'new';
  signalingState = 'stable';
  onconnectionstatechange: (() => void) | null = null;
  onnegotiationneeded: (() => unknown) | null = null;
  restartIce = vi.fn();
  createDataChannel = vi.fn(() => ({ readyState: 'connecting', addEventListener: vi.fn() }));
  setLocalDescription = vi.fn(() => Promise.reject(new Error('no offer')));
  getSenders = () => [];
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
  getTurnCred: vi.fn(async () => ({ urls: turnUrls, username: 'u', credential: 'c', ttl: 60 })),
  getRoom: vi.fn().mockResolvedValue({ slug: 'test-room', expires_at: Date.now() + 10000 }),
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
vi.mock('@/lib/media', () => ({
  MediaManager: vi.fn().mockImplementation(() => ({
    adopt: vi.fn(),
    stop: vi.fn(),
    setAudioEnabled: vi.fn(),
    setVideoEnabled: vi.fn(),
  })),
}));

const emit = (type: string, payload: any) => act(() => (signalHandlers[type] ?? []).forEach((h) => h(payload)));
const become = (pc: number, state: RTCPeerConnectionState) => act(() => pcs[pc]!.become(state));

const sam = { peerId: 'p-sam', ordinal: 2, role: 'guest', displayName: 'Sam' };
const ana = { peerId: 'p-ana', ordinal: 3, role: 'guest', displayName: 'Ana' };
const assign = (peers: unknown[]) =>
  emit('role-assigned', { type: 'role-assigned', role: 'host', peerId: 'p-host', ordinal: 1, peers, recording: false });
const gone = (peerId: string, reason: string) => emit('peer-left', { type: 'peer-left', role: 'guest', reason, peerId });

/** A host in a room with these people, each connected. */
async function room(peers: unknown[] = [sam, ana]) {
  const { result } = renderHook(() => useRoom('xyz-test-room'));
  const stream = { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream;
  await act(async () => {
    await result.current.join(stream, 'Maya');
  });
  assign(peers);
  return result;
}

describe('RoomState.links', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('RTCPeerConnection', FakePC);
    signalHandlers = {};
    pcs = [];
    turnUrls = ['stun:stun.example.com'];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.mocked(console.error).mockRestore();
  });

  it('has an entry for each person: not up and nothing lost until the first connection, then up', async () => {
    const result = await room([sam]);
    expect(result.current.state.links).toEqual({ 'p-sam': { up: false, lostAt: null } });
    // The first connection is slow and fails once: nothing was lost yet.
    act(() => void vi.advanceTimersByTime(10_000));
    become(0, 'disconnected');
    expect(result.current.state.links['p-sam']).toEqual({ up: false, lostAt: null });
    become(0, 'connected');
    expect(result.current.state.links['p-sam']).toEqual({ up: true, lostAt: null });

    emit('peer-joined', { type: 'peer-joined', ...ana });
    expect(result.current.state.links['p-ana']).toEqual({ up: false, lostAt: null });
  });

  it('keeps the time of the first loss over disconnected, failed, a restart and a rebuild, until it is connected', async () => {
    const result = await room([sam]);
    become(0, 'connected');
    become(0, 'disconnected');
    for (const step of [
      () => become(0, 'failed'),
      () => become(0, 'disconnected'),
      () => become(0, 'failed'),
      () => assign([sam]),
      () => become(1, 'disconnected'),
    ]) {
      act(() => void vi.advanceTimersByTime(5_000));
      step();
      expect(result.current.state.links['p-sam']).toMatchObject({ up: false, lostAt: 1_000_000 });
    }
    become(1, 'connected');
    expect(result.current.state.links['p-sam']).toEqual({ up: true, lostAt: null });
  });

  it('counts a connection that this page rebuilds as lost from then on', async () => {
    const result = await room([sam]);
    become(0, 'connected');
    assign([sam]);
    expect(result.current.state.links['p-sam']).toEqual({ up: false, lostAt: 1_000_000 });
  });

  it('keeps one person’s loss when another one connects', async () => {
    const result = await room();
    become(0, 'connected');
    become(0, 'disconnected');
    become(1, 'connected');
    expect(result.current.state.links).toEqual({
      'p-sam': { up: false, lostAt: 1_000_000 },
      'p-ana': { up: true, lostAt: null },
    });
  });

  it.each([
    ['no-relay', ['stun:stun.example.com']],
    ['relay', ['turn:turn.example.com']],
  ])('is blocked (%s) by a second failure in a row, until it is connected', async (blocked, urls) => {
    turnUrls = urls;
    const result = await room([sam]);
    become(0, 'connected');
    become(0, 'failed');
    expect(result.current.state.links['p-sam']).toEqual({ up: false, lostAt: 1_000_000 });
    become(0, 'failed');
    expect(result.current.state.links['p-sam']).toEqual({ up: false, lostAt: 1_000_000, blocked });
    // The rebuilt one has not connected either.
    assign([sam]);
    expect(result.current.state.links['p-sam']).toEqual({ up: false, lostAt: 1_000_000, blocked });
    become(1, 'connected');
    expect(result.current.state.links['p-sam']).toEqual({ up: true, lostAt: null });
  });

  it.each([
    ['this page could not make an offer', async () => void (await pcs[0]!.onnegotiationneeded?.())],
    // The fake has no setRemoteDescription.
    ['this page could not take theirs', async () => emit('webrtc-offer', { type: 'webrtc-offer', fromPeerId: 'p-sam', sdp: 'v=0' })],
  ])('is blocked by a negotiation that failed: %s', async (_, fails) => {
    const result = await room();
    await act(fails);
    expect(result.current.state.connectionWarning).toBe('Negotiation failed while connecting. Try rejoining the room.');
    expect(result.current.state.links).toEqual({
      'p-sam': { up: false, lostAt: null, blocked: 'negotiation' },
      'p-ana': { up: false, lostAt: null },
    });
  });

  it('forgets who left, and who is not listed any more after this page reconnects', async () => {
    const result = await room();
    gone('p-sam', 'disconnect');
    expect(Object.keys(result.current.state.links)).toEqual(['p-ana']);
    assign([sam]);
    expect(Object.keys(result.current.state.links)).toEqual(['p-sam']);
    gone('p-sam', 'user-exit');
    expect(result.current.state.links).toEqual({});
  });

  it('is changed by nobody this page never knew', async () => {
    const result = await room();
    const before = result.current.state;
    gone('p-stranger', 'disconnect');
    emit('webrtc-offer', { type: 'webrtc-offer', fromPeerId: 'p-stranger', sdp: 'v=0' });
    expect(result.current.state.links).toBe(before.links);
    // A connection that reports after its person left brings nobody back.
    gone('p-sam', 'disconnect');
    become(0, 'failed');
    expect(Object.keys(result.current.state.links)).toEqual(['p-ana']);
  });
});
