// Whether what a guest shares is being saved, as the recorder knows it, and
// what the guest reads when the host lets go of the share. Real here: useRoom,
// the recording controller, the recorders, the chunk senders and the backups,
// over an in-memory browser storage. Faked: signalling, the connections, the
// picker and what the browser itself provides.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, renderHook, act } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { useRoom } from '@/hooks/useRoom';
import { baseProps } from './helpers/call-stage';
import { getScreenStream } from '@/lib/screen';
import { SignalClient } from '@/lib/signal';
import { FakeDirectoryHandle } from './fake-opfs';

let signalHandlers: Record<string, ((m: any) => void)[]> = {};
let channelsOpen = true;

/** A channel as the browser has it: `close` is fired here too, whichever end closed it. */
class Channel extends EventTarget {
  readyState = channelsOpen ? 'open' : 'connecting';
  bufferedAmount = 0;
  send = vi.fn();
  constructor(readonly label: string) {
    super();
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
}

/** Every connection to the host this page made, oldest first, with the channels it opened. */
let connections: { sctp: string; screens: Channel[]; all: Channel[] }[] = [];
const latest = () => connections.at(-1)!;
const screenChannel = () => latest().screens.at(-1)!;
/** The whole connection ends at the host. As in Chromium its channels close first, and `connectionState` stays `connected` for seconds. */
const farEndGoes = (c = latest()) => {
  for (const channel of [...c.all].reverse()) channel.close();
  setTimeout(() => (c.sctp = 'closed'), 5);
};

vi.mock('@openmeet/protocol', async () => ({
  ...(await vi.importActual<typeof import('@openmeet/protocol')>('@openmeet/protocol')),
  STREAM_BACKLOG_CAP_BYTES: 1000,
}));
vi.mock('@/lib/api', () => ({
  getTurnCred: vi.fn().mockResolvedValue({ iceServers: [] }),
  getRoom: vi.fn().mockResolvedValue({ slug: 'abc-defg-hij', expires_at: Date.now() + 10_000_000 }),
  patchRecording: vi.fn().mockResolvedValue({}),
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
vi.mock('@/lib/screen', async () => ({
  ...(await vi.importActual<typeof import('@/lib/screen')>('@/lib/screen')),
  getScreenStream: vi.fn(),
}));
vi.mock('@/lib/peer', () => ({
  PeerConnection: vi.fn().mockImplementation(() => {
    const own = { sctp: 'connected', screens: [] as Channel[], all: [] as Channel[] };
    connections.push(own);
    let closed = false;
    const open = (label: string) => {
      const channel = new Channel(label);
      own.all.push(channel);
      return channel;
    };
    return {
      start: vi.fn(),
      close: vi.fn(() => {
        closed = true;
        farEndGoes(own);
      }),
      setLocalStream: vi.fn(),
      setLocalStreamAfterFirstOffer: vi.fn(),
      setPeerCount: vi.fn(),
      createControlChannel: vi.fn(),
      addTrack: vi.fn(),
      removeTrack: vi.fn(),
      get connectionState() {
        return closed ? null : 'connected';
      },
      get rawConnection() {
        return closed ? null : { sctp: { state: own.sctp } };
      },
      whenConnected: vi.fn().mockResolvedValue(undefined),
      createRecordingChannel: vi.fn(() => open('recording')),
      createRecordingScreenChannel: vi.fn(() => {
        const channel = open('screen');
        own.screens.push(channel);
        return channel;
      }),
      createBackupChannel: vi.fn(() => open('backup')),
    };
  }),
}));

let pieceBytes = 8;
let recorders: FakeMediaRecorder[] = [];
class FakeMediaRecorder {
  static isTypeSupported = () => true;
  state = 'inactive';
  ondataavailable: ((ev: any) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((ev: { error: Error }) => void) | null = null;
  constructor(readonly stream: any) {
    recorders.push(this);
  }
  emit() {
    const size = this.stream.getVideoTracks()[0].id === 'screen' ? pieceBytes : 8;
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
const recordingScreens = () =>
  recorders.filter((r) => r.state === 'recording' && r.stream.getVideoTracks()[0].id === 'screen');

const track = (id: string) => {
  const own: any = Object.assign(new EventTarget(), {
    id,
    kind: 'video',
    enabled: true,
    readyState: 'live',
    stop: vi.fn(() => void (own.readyState = 'ended')),
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
  });
  return own;
};
const stream = (...tracks: any[]) =>
  Object.assign(new EventTarget(), {
    getTracks: () => tracks,
    getAudioTracks: () => [],
    getVideoTracks: () => tracks,
  }) as unknown as MediaStream;

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const tell = async (type: string, payload: Record<string, unknown> = {}) => {
  await act(async () => {
    for (const h of signalHandlers[type] ?? []) h({ type, from: 'host', ...payload });
  });
  await wait(50);
};

const HOST = { peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Maya' };
const TAKE = { recordingId: 'take-1' };
const hostGoes = () => tell('peer-left', { peerId: 'p-host', role: 'host', recordingEnded: true });
const hostIsBack = () => tell('peer-joined', HOST);

async function guestInTake({ companion = false, sendLater = false } = {}) {
  const { result } = renderHook(() => useRoom('abc-defg-hij'));
  await act(async () => {
    await result.current.join(companion ? stream() : stream(track('camera')), 'Gita', false, companion);
  });
  await tell('role-assigned', { role: 'guest', peerId: 'me', ordinal: 2, peers: [HOST], recording: false });
  if (sendLater) act(() => result.current.setSendLater(true));
  await tell('recording-started', TAKE);
  expect(result.current.state.phase).toBe('recording');
  return result;
}
type Room = Awaited<ReturnType<typeof guestInTake>>;
const press = async (room: Room) => {
  await act(async () => void (await room.current.toggleScreenShare()));
  await wait(50);
};
async function sharingGuest(opts?: Parameters<typeof guestInTake>[0]) {
  const room = await guestInTake(opts);
  await press(room);
  return room;
}
const read = (room: Room) => room.current.readOwnShare();
const alertOf = (room: Room) => room.current.state.recordingError;
const reasonOf = (room: Room) => room.current.state.recordingReason;
/** What the page of this guest says now. */
const pageOf = (room: Room, companion = false) => {
  const { recordingError, recordingReason, recordingWho, phase, screenSharing, localScreenStream, backupUnsent } = room.current.state;
  const page = render(
    createElement(CallStage, {
      ...baseProps,
      role: 'guest', localName: 'Gita', hostName: 'Maya', companion,
      remotePeers: [{ peerId: 'p-host', name: 'Maya', stream: null, role: 'host' }],
      recordingError, recordingReason, recordingWho, screenSharing, localScreenStream, backupUnsent,
      phase: phase as 'recording' | 'done',
      roomRecording: phase === 'recording',
      readOwnShare: () => read(room),
    })
  );
  const text = document.body.textContent!;
  page.unmount();
  return text;
};

let storage: FakeDirectoryHandle;
beforeEach(() => {
  signalHandlers = {};
  connections = [];
  recorders = [];
  channelsOpen = true;
  pieceBytes = 8;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  vi.mocked(getScreenStream).mockImplementation(async () => stream(track('screen')));
  storage = new FakeDirectoryHandle();
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => storage } });
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
  globalThis.URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'storage');
});

describe('whether what a guest shares is being saved', () => {
  it.each([{ companion: false }, { companion: true }])('is saved while it is recorded and sent (Present only: $companion)', async (who) => {
    const room = await guestInTake(who);
    expect(read(room)).toBeNull();
    await press(room);
    expect(read(room)).toBe('saved');
    await press(room);
    expect(read(room)).toBeNull();
    expect(alertOf(room)).toBeNull();
  });

  it('is not while its channel waits to open, nor when it never does', async () => {
    const room = await guestInTake();
    channelsOpen = false;
    await press(room);
    expect(read(room)).toBeNull();
    await wait(60_000);
    expect(alertOf(room)).toContain('did not open');
    expect(read(room)).toBeNull();
    expect(pageOf(room)).toContain('Your screen isn’t being recorded');

    // The next share is recorded, and nothing says that it is not.
    channelsOpen = true;
    await press(room);
    await press(room);
    expect(read(room)).toBe('saved');
    expect(alertOf(room)).toBeNull();
  });

  it('is not once its sender gave up on a slow connection', async () => {
    pieceBytes = 2000;
    const room = await sharingGuest();
    expect(alertOf(room)).toContain('Upload backlog exceeded');
    expect(read(room)).toBeNull();
  });

  it('is not once the browser’s recorder failed', async () => {
    const room = await sharingGuest();
    act(() => recordingScreens()[0]!.onerror?.({ error: new Error('encoder') }));
    expect(read(room)).toBeNull();
  });

  it('is offered later when the guest sends the take afterwards', async () => {
    const room = await sharingGuest({ sendLater: true });
    expect(read(room)).toBe('later');
    expect(alertOf(room)).toBeNull();
  });

  it('is saved now when the guest sends later but its Backup is only in memory', async () => {
    const make = storage.getDirectoryHandle.bind(storage);
    storage.getDirectoryHandle = async (name: string, o?: { create?: boolean }) => {
      if (name.includes('screen')) throw new Error('no room');
      return make(name, o);
    };
    const room = await sharingGuest({ sendLater: true });
    expect(room.current.state.sendLater).toBe(true);
    expect(read(room)).toBe('saved');
  });
});

it('does not say that the files of a guest whom the host removed are sent later', async () => {
  const room = await sharingGuest({ sendLater: true });
  const own = () => room.current.readTrackHealth().map(({ track, stopped, deferred }) => ({ track, stopped, deferred }));
  expect(own()).toEqual([
    { track: 'camera', stopped: true, deferred: true },
    { track: 'screen', stopped: true, deferred: true },
  ]);
  act(() => vi.mocked(SignalClient).mock.calls.at(-1)![0].onFatalClose!(4007, 'removed'));
  expect(room.current.state.phase).toBe('recording');
  expect(own()).toEqual([
    { track: 'camera', stopped: true, deferred: undefined },
    { track: 'screen', stopped: true, deferred: undefined },
  ]);
});

it('does not say that the shared screen of a guest whom the host removed is sent later', async () => {
  const room = await sharingGuest({ sendLater: true });
  expect(read(room)).toBe('later');
  act(() => vi.mocked(SignalClient).mock.calls.at(-1)![0].onFatalClose!(4007, 'removed'));
  expect(room.current.state.phase).toBe('recording');
  expect(read(room)).toBeNull();
});

describe('a guest who shares while the host drops out', () => {
  it('reads nothing of a save until the host resumes, and then that this share is not in the take', async () => {
    const room = await sharingGuest();
    farEndGoes();
    await wait(2000);
    expect(alertOf(room)).toBeNull();
    await hostGoes();
    expect(read(room)).toBeNull();

    await hostIsBack();
    await wait(6000);
    expect(screenChannel().readyState).toBe('open');
    expect(read(room)).toBeNull();
    expect(alertOf(room)).toBeNull();

    const [sharing] = recordingScreens();
    const opened = latest().screens.length;
    screenChannel().close();
    await tell('recording-started', TAKE);
    expect(read(room)).toBeNull();
    await wait(1000);
    expect(reasonOf(room)).toBe('screen-not-reaching');

    // The recorder and its Backup go on, and the page opens no other channel by itself.
    const parts = () => [...storage.entries].filter(([n]) => n.includes('screen')).flatMap(([, d]) => [...(d as FakeDirectoryHandle).entries.keys()]);
    const before = parts().length;
    act(() => sharing!.emit());
    await wait(1000);
    expect(parts().length).toBe(before + 1);
    expect(recordingScreens()).toEqual([sharing]);
    expect(latest().screens).toHaveLength(opened);

    await press(room);
    await press(room);
    expect(alertOf(room)).toBeNull();
    expect(read(room)).toBe('saved');
  });

  it('reads nothing of a save after its own reconnect, while the host is back and has not resumed', async () => {
    const room = await sharingGuest();
    await hostGoes();
    await hostIsBack();
    await tell('role-assigned', { role: 'guest', peerId: 'me-2', ordinal: 3, peers: [HOST], recording: false });
    await wait(6000);
    expect(screenChannel().readyState).toBe('open');
    expect(read(room)).toBeNull();
    await tell('recording-started', TAKE);
    expect(read(room)).toBe('saved');
  });

  it('gets the claim back, and no alert, when only the host’s socket dropped', async () => {
    const room = await sharingGuest();
    await hostGoes();
    expect(read(room)).toBeNull();
    await hostIsBack();
    await tell('recording-started', TAKE);
    await wait(6000);
    expect(read(room)).toBe('saved');
    expect(alertOf(room)).toBeNull();
  });

  it('is told again when the host turns the next share away too', async () => {
    const room = await sharingGuest();
    for (let i = 0; i < 2; i += 1) {
      screenChannel().close();
      await wait(1000);
      expect(reasonOf(room)).toBe('screen-not-reaching');
      expect(read(room)).toBeNull();
      await press(room);
      await press(room);
      expect(alertOf(room)).toBeNull();
    }
  });

  // Its recorder and its Backup go on, and the host can be offered them after the take.
  it.each([false, true])('is never told that a share the host turned away is not recorded (Present only: %s)', async (companion) => {
    const room = await sharingGuest({ companion });
    screenChannel().close();
    await wait(1000);
    expect(recordingScreens()).toHaveLength(1);
    const text = pageOf(room, companion);
    expect(text).toContain('Your screen isn’t reaching Maya');
    expect(text).toContain('This browser still records it. Stop sharing, then share again.');
    expect(text).not.toMatch(/isn’t (being )?(recorded|saved)|not being recorded/);
  });

  it('is told nothing more of it once the host takes the share on a rebuilt connection', async () => {
    const room = await sharingGuest();
    screenChannel().close();
    await wait(1000);
    expect(reasonOf(room)).toBe('screen-not-reaching');
    const before = screenChannel();
    await tell('role-assigned', { role: 'guest', peerId: 'me-2', ordinal: 3, peers: [HOST], recording: true });
    await wait(1000);
    const rebuilt = screenChannel() as Channel & { onmessage?: (ev: { data: string }) => void };
    expect(rebuilt).not.toBe(before);
    // Nobody has taken it yet.
    expect(reasonOf(room)).toBe('screen-not-reaching');
    await act(async () => rebuilt.onmessage!({ data: JSON.stringify({ type: 'resume_offset', lastIdx: -1 }) }));
    await wait(1000);
    expect(read(room)).toBe('saved');
    expect(alertOf(room)).toBeNull();
  });

  it('reads no more that this browser still records the share once it is stopped', async () => {
    const room = await sharingGuest();
    screenChannel().close();
    await wait(1000);
    await press(room);
    await wait(1000);
    expect(alertOf(room)).toBeNull();
  });

  it('is not asked to share again once the take is over, and reads that a part may be missing', async () => {
    const room = await sharingGuest();
    screenChannel().close();
    await wait(1000);
    await tell('recording-stop', TAKE);
    await wait(60_000);
    expect(room.current.state.phase).toBe('done');
    expect(alertOf(room)).toBeNull();
    const text = pageOf(room);
    expect(text).toContain('Part of your recording may not have reached Maya');
    expect(text).not.toContain('share again');
  });

  it.each([
    { how: 'the share ends', act: (room: Room) => press(room) },
    {
      how: 'the host closes the channel of a share that has ended and is still being sent',
      act: async (room: Room) => {
        screenChannel().bufferedAmount = 8;
        await press(room);
        screenChannel().close();
      },
    },
    {
      how: 'the channel of the share before this one closes',
      act: async (room: Room) => {
        const before = screenChannel();
        await press(room);
        await press(room);
        before.close();
      },
    },
    { how: 'the take ends', act: () => tell('recording-stop', TAKE) },
    {
      how: 'the guest chose to send later',
      act: async (room: Room) => {
        act(() => room.current.setSendLater(true));
        screenChannel().close();
      },
    },
    { how: 'the connection ends at the host and is still being rebuilt', act: async () => farEndGoes() },
  ])('is told nothing when $how', async ({ act: happens }) => {
    const room = await sharingGuest();
    await happens(room);
    await wait(10_000);
    expect(alertOf(room)).toBeNull();
  });
});
