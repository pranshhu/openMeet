import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { renderHook, act } from '@testing-library/react';
import { useRoom } from '@/hooks/useRoom';
import {
  bindHostGuestChannel,
  endHostRecording,
  resumeHostRecording,
  startHostRecording,
} from '@/hooks/recording-controller';
import { PeerConnection } from '@/lib/peer';
import { buildSyncReport } from '@/lib/sync-report';
import { findTakeJournals, type TakeJournal } from '@/lib/take-journal';

let signalHandlers: Record<string, ((m: any) => void)[]> = {};
// What Date.now() answers, so every time in the record is a known number.
let clock = 0;

const mic = { id: 'mic', kind: 'audio', enabled: true } as unknown as MediaStreamTrack;
const cam = { id: 'cam', kind: 'video', enabled: true } as unknown as MediaStreamTrack;

// jsdom has no MediaStream; this is just enough of one to hold tracks.
class FakeStream extends EventTarget {
  constructor(private tracks: MediaStreamTrack[] = []) {
    super();
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
}

vi.mock('@/lib/api', () => ({
  getTurnCred: vi.fn().mockResolvedValue({ urls: [], username: 'stub', credential: 'stub', ttl: 0 }),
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
  PeerConnection: vi.fn().mockImplementation(() => {
    const channel = () => ({ readyState: 'open', addEventListener: vi.fn(), send: vi.fn(), close: vi.fn() });
    return {
      start: vi.fn(),
      close: vi.fn(),
      setLocalStream: vi.fn(),
      setLocalStreamAfterFirstOffer: vi.fn(),
      createControlChannel: vi.fn(),
      replaceAudioTrack: vi.fn(),
      addTransceiver: vi.fn(),
      addTrack: vi.fn(),
      restartIce: vi.fn(),
      connectionState: 'connected',
      rawConnection: null,
      setPeerCount: vi.fn(),
      whenConnected: vi.fn().mockResolvedValue(undefined),
      createRecordingChannel: vi.fn().mockImplementation(channel),
      createRecordingAudioChannel: vi.fn().mockImplementation(channel),
      cpuLimited: vi.fn().mockResolvedValue(false),
      setLowPower: vi.fn(),
      setIncomingVideoOff: vi.fn(),
    };
  }),
}));

vi.mock('@/lib/recorder', async () => {
  const actual = await vi.importActual<typeof import('@/lib/recorder')>('@/lib/recorder');
  return { ...actual, pickRecordingMime: vi.fn().mockReturnValue('video/mp4') };
});

vi.mock('@/lib/backup-recorder', async () => {
  const actual = await vi.importActual<typeof import('@/lib/backup-recorder')>('@/lib/backup-recorder');
  return {
    ...actual,
    BackupRecorder: vi.fn().mockImplementation(() => ({ start: vi.fn(), stop: vi.fn().mockResolvedValue(null) })),
  };
});

// The host's join looks for a crash copy of the room's last take. A test that needs one sets it.
vi.mock('@/lib/take-journal', async () => {
  const actual = await vi.importActual<typeof import('@/lib/take-journal')>('@/lib/take-journal');
  return { ...actual, findTakeJournals: vi.fn().mockResolvedValue([]) };
});

vi.mock('@/lib/take-lock', () => ({
  isTakeLockHeld: vi.fn().mockResolvedValue(false),
}));

vi.mock('@/hooks/recording-controller', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/recording-controller')>(
    '@/hooks/recording-controller'
  );
  return {
    ...actual,
    // A new object for every take: the hook keeps state on the handles.
    startHostRecording: vi.fn().mockImplementation(async () => ({ recordingId: 'rec-host', hostStartMs: 1_000_000 })),
    endHostRecording: vi.fn().mockResolvedValue({ backup: null }),
    resumeHostRecording: vi.fn(),
    bindHostGuestChannel: vi.fn().mockResolvedValue(undefined),
    bindHostAudioChannel: vi.fn().mockResolvedValue(undefined),
    bindHostScreenChannel: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('@/lib/sync-report', async () => {
  const actual = await vi.importActual<typeof import('@/lib/sync-report')>('@/lib/sync-report');
  return { ...actual, buildSyncReport: vi.fn(actual.buildSyncReport) };
});

function emit(type: string, payload: any) {
  for (const h of signalHandlers[type] ?? []) h({ type, ...payload });
}

const ROOM = [
  { peerId: 'p-bob', ordinal: 2, role: 'guest', displayName: 'Bob' },
  { peerId: 'p-pat', ordinal: 3, role: 'producer', displayName: 'Pat' },
  { peerId: 'p-cam', ordinal: 4, role: 'guest', displayName: 'Cam', companion: true },
  { peerId: 'p-nora', ordinal: 5, role: 'guest', displayName: 'Nora', notRecorded: true },
];

/** A host in the room with `peers`, the lookups its join starts already answered. */
async function hostIn(peers: typeof ROOM = ROOM) {
  const { result } = renderHook(() => useRoom('abc-defg-hij'));
  await act(async () => {
    await result.current.join(new FakeStream([mic, cam]) as unknown as MediaStream, 'Hana');
  });
  await act(async () => {
    emit('role-assigned', { role: 'host', peerId: 'p-host', ordinal: 1, peers, recording: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return result;
}

/** Hand the hook a channel with this label, as if it arrived from `peerId`. */
function channelFrom(peerId: string, label: string) {
  const channel = Object.assign(new EventTarget(), { label, readyState: 'open', send: vi.fn(), close: vi.fn() });
  act(() => {
    vi.mocked(PeerConnection)
      .mock.calls.map(([options]) => options)
      .reverse()
      .find((options) => options.remotePeerId === peerId)!
      .onDataChannel!(channel as unknown as RTCDataChannel);
  });
  return channel as typeof channel & { onmessage?: (ev: { data: unknown }) => void };
}

/** The recordingNotice section of the last sync file the hook built. */
const lastNotice = () =>
  JSON.parse((vi.mocked(buildSyncReport).mock.results.at(-1)!.value as { json: string }).json).recordingNotice;

describe('the record of who was told, in a take', () => {
  let nowSpy: { mockRestore(): void };

  beforeEach(() => {
    signalHandlers = {};
    clock = 999_000;
    nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    vi.stubGlobal('MediaStream', FakeStream);
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    nowSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    // clearAllMocks keeps what a mock answers, and the next join must find no crash copy.
    vi.mocked(findTakeJournals).mockResolvedValue([]);
    vi.mocked(resumeHostRecording).mockReset();
  });

  it('writes who the room held at the announcement, who joined later and whose channel arrived into the sync file', async () => {
    const result = await hostIn();
    clock = 1_000_040;
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');

    clock = 1_000_400;
    channelFrom('p-bob', 'recording#K1');
    clock = 1_000_700;
    channelFrom('p-cam', 'recording-screen-1');
    // Closed before anything is opened for it, so it confirms nothing.
    channelFrom('p-nora', 'recording#K9');

    clock = 1_060_000;
    await act(async () => {
      emit('peer-joined', { peerId: 'p-dee', ordinal: 6, role: 'guest', displayName: 'Dee', userAgent: 'x' });
    });
    // The audio master's channel is not the proof; the camera's is.
    channelFrom('p-dee', 'recording-audio#K7');

    clock = 1_090_000;
    await act(async () => {
      await result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('done');

    const notice = lastNotice();
    expect(notice.announcedAtMs).toBe(40);
    expect(notice.people).toEqual([
      { name: 'Bob', role: 'guest', listedAtMs: 40, confirmedAtMs: 400 },
      { name: 'Pat', role: 'producer', listedAtMs: 40, confirmedAtMs: null },
      { name: 'Cam', role: 'guest', presentOnly: true, listedAtMs: 40, confirmedAtMs: 700 },
      { name: null, role: 'guest', setAsNotRecorded: true, listedAtMs: 40, confirmedAtMs: null },
      { name: 'Dee', role: 'guest', listedAtMs: 60_000, confirmedAtMs: null },
    ]);
  });

  it('starts the record again with each take', async () => {
    const result = await hostIn([ROOM[0]!]);
    clock = 1_000_040;
    await act(async () => {
      await result.current.startRecording();
    });
    clock = 1_000_400;
    channelFrom('p-bob', 'recording#K1');
    await act(async () => {
      await result.current.endRecording();
    });
    expect(lastNotice().people).toEqual([{ name: 'Bob', role: 'guest', listedAtMs: 40, confirmedAtMs: 400 }]);

    act(() => {
      result.current.newTake();
    });
    clock = 1_000_900;
    await act(async () => {
      await result.current.startRecording();
    });
    await act(async () => {
      await result.current.endRecording();
    });

    const notice = lastNotice();
    expect(notice.announcedAtMs).toBe(900);
    expect(notice.people).toEqual([{ name: 'Bob', role: 'guest', listedAtMs: 900, confirmedAtMs: null }]);
  });

  it('adds nothing to the record once End & save is pressed, while the guests send their last seconds', async () => {
    const result = await hostIn([ROOM[0]!]);
    clock = 1_000_040;
    await act(async () => {
      await result.current.startRecording();
    });

    // End & save waits here for the guests' last seconds.
    let closeFiles!: () => void;
    vi.mocked(endHostRecording).mockImplementationOnce(
      () => new Promise((resolve) => (closeFiles = () => resolve({ backup: null } as never)))
    );
    let saved!: Promise<void>;
    await act(async () => {
      saved = result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('finalizing');

    clock = 1_030_000;
    await act(async () => {
      emit('peer-joined', { peerId: 'p-dee', ordinal: 6, role: 'guest', displayName: 'Dee', userAgent: 'x' });
    });
    channelFrom('p-bob', 'recording#K1');

    await act(async () => {
      closeFiles();
      await saved;
    });
    expect(result.current.state.phase).toBe('done');
    // Bob's line as the stop found it, and no line for Dee.
    expect(lastNotice().people).toEqual([{ name: 'Bob', role: 'guest', listedAtMs: 40, confirmedAtMs: null }]);
  });

  it('gives a take resumed in this page no record from before the resume, also after a save that failed', async () => {
    const result = await hostIn([ROOM[0]!]);
    clock = 1_000_040;
    await act(async () => {
      await result.current.startRecording();
    });
    clock = 1_000_400;
    channelFrom('p-bob', 'recording#K1');
    // A full disk: the files do not close and the take's crash copy stays in browser storage. The report is asked
    // only for what the guests' files lack, without the record.
    vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
    await act(async () => {
      await result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('done');
    expect(vi.mocked(buildSyncReport).mock.lastCall?.[0]).not.toHaveProperty('recordingNotice');

    // The Room hands out roles again (a reconnect), the page offers that take
    // and the host resumes it.
    const interrupted = {
      dirName: 'openmeet-take-1',
      notes: {
        room: 'abc-defg-hij',
        recordingId: 'rec-host',
        take: 1,
        hostStartMs: 1_000_000,
        files: [],
        backups: [],
        markers: [],
      },
      notesOk: true,
      dead: false,
      bytes: 0,
    } as unknown as TakeJournal;
    vi.mocked(findTakeJournals).mockResolvedValue([interrupted]);
    vi.mocked(resumeHostRecording).mockResolvedValue({
      recordingId: 'rec-host',
      take: 1,
      hostStartMs: 1_000_000,
    } as never);
    await act(async () => {
      emit('role-assigned', { role: 'host', peerId: 'p-host', ordinal: 1, peers: [ROOM[0]!], recording: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.state.resumeOffer).not.toBeNull();

    clock = 1_200_000;
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    await act(async () => {
      await result.current.endRecording();
    });

    // The resumed take has a record of its own, with nothing from before the
    // resume: Bob's channel of 400 ms is not in it.
    const resumed = lastNotice();
    expect(resumed.resumed).toBe(true);
    expect(resumed.announcedAtMs).toBe(200_000);
    expect(resumed.people).toEqual([{ name: 'Bob', role: 'guest', listedAtMs: 200_000, confirmedAtMs: null }]);
  });

  // The host's badge reads the number of the take that runs.
  it('puts each take’s number in state as it records, from 0 before any', async () => {
    const result = await hostIn([ROOM[0]!]);
    expect(result.current.state.take).toBe(0);
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.take).toBe(1);
    await act(async () => {
      await result.current.endRecording();
    });
    act(() => {
      result.current.newTake();
    });
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.take).toBe(2);
  });
});

describe('the record of who was told, after an interrupted take is resumed', () => {
  let nowSpy: { mockRestore(): void };

  beforeEach(() => {
    signalHandlers = {};
    clock = 999_000;
    nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    vi.stubGlobal('MediaStream', FakeStream);
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    nowSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    // The next test's join must find no crash copy again.
    vi.mocked(findTakeJournals).mockResolvedValue([]);
    vi.mocked(resumeHostRecording).mockReset();
  });

  it('starts again at the resume, confirms a guest whose channel the resume took up and names the guests the crash copy holds', async () => {
    const journal = {
      dirName: 'openmeet-take-1',
      notes: {
        room: 'abc-defg-hij',
        recordingId: 'rec-1',
        take: 1,
        hostStartMs: 1_000_000,
        files: [
          { file: 'guest_rec-1.mp4', kind: 'camera', key: 'K1', slot: 0, who: 'Bob' },
          { file: 'guest2_rec-1.mp4', kind: 'camera', key: 'K2', slot: 1, who: 'Gail' },
        ],
        backups: [],
        markers: [],
      },
      notesOk: true,
      dead: false,
      bytes: 0,
    } as unknown as TakeJournal;
    vi.mocked(findTakeJournals).mockResolvedValue([journal]);
    // What the resume bound: Bob's camera, from the channel that was waiting,
    // and the channel of a connection that left while it waited.
    vi.mocked(resumeHostRecording).mockResolvedValue({
      recordingId: 'rec-1',
      take: 1,
      hostStartMs: 1_000_000,
      slotPeerIds: new Map([
        [0, 'p-bob'],
        [1, 'p-gone'],
      ]),
    } as never);
    const result = await hostIn([ROOM[0]!, ROOM[1]!]);
    expect(result.current.state.resumeOffer).not.toBeNull();

    clock = 1_095_000;
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    // For the names of the host's own files, when the crash copy holds none.
    expect(resumeHostRecording).toHaveBeenCalledWith(expect.objectContaining({ hostName: 'Hana' }));

    clock = 1_120_000;
    await act(async () => {
      await result.current.endRecording();
    });

    const notice = lastNotice();
    expect(notice.resumed).toBe(true);
    expect(notice.announcedAtMs).toBe(95_000);
    // Two lines: the connection that left has none.
    expect(notice.people).toEqual([
      { name: 'Bob', role: 'guest', listedAtMs: 95_000, confirmedAtMs: 95_000 },
      { name: 'Pat', role: 'producer', listedAtMs: 95_000, confirmedAtMs: null },
    ]);
    expect(notice.fromCrashCopy).toEqual([
      { name: 'Bob', file: 'guest_rec-1.mp4' },
      { name: 'Gail', file: 'guest2_rec-1.mp4' },
    ]);
  });

  it('puts the resumed take’s number in state', async () => {
    const journal = {
      dirName: 'openmeet-take-3',
      notes: { room: 'abc-defg-hij', recordingId: 'rec-3', take: 3, hostStartMs: 1_000_000, files: [], backups: [], markers: [] },
      notesOk: true,
      dead: false,
      bytes: 0,
    } as unknown as TakeJournal;
    vi.mocked(findTakeJournals).mockResolvedValue([journal]);
    vi.mocked(resumeHostRecording).mockResolvedValue({ recordingId: 'rec-3', take: 3, hostStartMs: 1_000_000 } as never);
    const result = await hostIn([ROOM[0]!]);
    expect(result.current.state.take).toBe(0);
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.take).toBe(3);
  });
});

describe('whom the summary names because no recording of them arrived', () => {
  beforeEach(async () => {
    signalHandlers = {};
    vi.stubGlobal('MediaStream', FakeStream);
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
    // Guests' files are really opened, in a folder that takes everything.
    const actual = await vi.importActual<typeof import('@/hooks/recording-controller')>('@/hooks/recording-controller');
    vi.mocked(bindHostGuestChannel).mockImplementation(actual.bindHostGuestChannel);
    const stream = { write: async () => {}, close: async () => {} };
    const dir = { getFileHandle: async (name: string) => ({ name, createWritable: async () => stream }) };
    vi.mocked(startHostRecording).mockImplementationOnce(
      async () => ({ recordingId: 'rec-host', hostStartMs: Date.now(), dir }) as never
    );
  });

  afterEach(() => {
    vi.mocked(bindHostGuestChannel).mockResolvedValue(undefined);
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const COMPLETE = 'Every file is complete.';
  const NO_MP4 = 'Finn was not recorded: their browser can’t record MP4.';
  const notArrived = (name: string) =>
    `No recording from ${name} arrived. Their browser may still have a safety copy: ask them to open the room link again.`;
  const guest = (peerId: string, displayName: string, more: object = {}) =>
    ({ peerId, ordinal: 2, role: 'guest', displayName, ...more }) as (typeof ROOM)[number];

  /** What the summary and sync.json say of a take with these people in the room; `before` and `during` run around Record. */
  async function take(peers: typeof ROOM, during: () => Promise<void> | void = () => {}, before: () => void = () => {}) {
    const result = await hostIn(peers);
    await act(async () => before());
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    // Not in an act of its own: that would hold back every render until all of it is over.
    await during();
    await act(async () => {
      await result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('done');
    const text = result.current.state.summary!.integrity.text;
    const report = vi.mocked(buildSyncReport).mock.results.at(-1)!.value as { json: string };
    expect(JSON.parse(report.json).integrity).toBe(text);
    return text;
  }

  /** A guest whose whole camera file arrives. */
  async function sendsAll(peerId: string, key: string) {
    const channel = channelFrom(peerId, `recording#${key}`);
    await vi.waitFor(() => expect(channel.onmessage).toBeTypeOf('function'));
    const sha256 = createHash('sha256').update(new Uint8Array(4)).digest('hex');
    channel.onmessage!({ data: JSON.stringify({ idx: 0, offset: 0, size: 4, ts: 0 }) });
    channel.onmessage!({ data: new ArrayBuffer(4) });
    channel.onmessage!({ data: JSON.stringify({ type: 'recording-finalized', recordingId: key, totalBytes: 4, sha256 }) });
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  const leaves = (peerId: string) => act(async () => emit('peer-left', { peerId, role: 'guest' }));
  const joins = (peerId: string, displayName: string) =>
    act(async () => emit('peer-joined', { peerId, ordinal: 7, role: 'guest', displayName, userAgent: 'x' }));
  const cannotRecord = (fromPeerId: string) => emit('recording-capability', { fromPeerId, mp4: false, wav: false });

  it('names a guest whose recording channel never reached the host', async () => {
    const text = await take([guest('p-bob', 'Bob'), guest('p-ana', 'Ana')], () => sendsAll('p-ana', 'K1'));
    expect(text).toBe(notArrived('Bob'));
  });

  it('names one who left during the take without ever being connected', async () => {
    const text = await take([guest('p-bob', 'Bob'), guest('p-ana', 'Ana')], async () => {
      await sendsAll('p-ana', 'K1');
      await leaves('p-bob');
    });
    expect(text).toBe(notArrived('Bob'));
  });

  it('names a guest whose browser cannot record MP4', async () => {
    const text = await take(
      [guest('p-fox', 'Finn'), guest('p-ana', 'Ana')],
      () => sendsAll('p-ana', 'K1'),
      () => cannotRecord('p-fox')
    );
    expect(text).toBe(NO_MP4);
  });

  it('still knows that browser when the guest left during the take', async () => {
    expect(await take([guest('p-fox', 'Finn')], () => leaves('p-fox'), () => cannotRecord('p-fox'))).toBe(NO_MP4);
  });

  it('learns it also of a guest who joined during the take', async () => {
    const text = await take([], async () => {
      await joins('p-fox', 'Finn');
      await act(async () => cannotRecord('p-fox'));
      await leaves('p-fox');
    });
    expect(text).toBe(NO_MP4);
  });

  it('names one of two guests with the same name who are in the room together', async () => {
    const text = await take([guest('p-1', 'Sam'), guest('p-2', 'Sam')], () => sendsAll('p-1', 'K1'));
    expect(text).toBe(notArrived('Sam'));
  });

  it('names one of two guests with the same name also when that one left before End & save', async () => {
    const text = await take([guest('p-1', 'Sam'), guest('p-2', 'Sam')], async () => {
      await sendsAll('p-1', 'K1');
      await leaves('p-2');
    });
    expect(text).toBe(notArrived('Sam'));
  });

  it('still names that one when the recorded one came back later and went on with the same file', async () => {
    const text = await take([guest('p-1', 'Sam'), guest('p-2', 'Sam')], async () => {
      channelFrom('p-1', 'recording#K1');
      await new Promise((resolve) => setTimeout(resolve, 20));
      await leaves('p-2');
      await leaves('p-1');
      await joins('p-3', 'Sam');
      await sendsAll('p-3', 'K1');
    });
    expect(text).toBe(notArrived('Sam'));
  });

  it('does not name a guest whose old connection is still listed for a moment after the new one came', async () => {
    const text = await take([guest('p-old', 'Bob')], async () => {
      await sendsAll('p-old', 'K1');
      await joins('p-new', 'Bob');
      await leaves('p-old');
    });
    expect(text).toBe(COMPLETE);
  });

  it.each([
    ['only the new connection', ['p-new']],
    ['the old connection as well, for a moment', ['p-old', 'p-new']],
  ])('does not name a guest who came back while the host was away, when the list then has %s', async (_what, ids) => {
    const text = await take([guest('p-old', 'Bob')], async () => {
      await sendsAll('p-old', 'K1');
      await act(async () => {
        const peers = ids.map((id) => guest(id, 'Bob'));
        emit('role-assigned', { role: 'host', peerId: 'p-host-2', ordinal: 1, peers, recording: false });
      });
      await leaves('p-old');
    });
    expect(text).toBe(COMPLETE);
  });

  it('says that every file is complete after a normal take of two', async () => {
    expect(await take([guest('p-bob', 'Bob')], () => sendsAll('p-bob', 'K1'))).toBe(COMPLETE);
  });

  it('does not name a guest who came back on a new connection and was recorded on one of them', async () => {
    const text = await take([guest('p-old', 'Bob')], async () => {
      await leaves('p-old');
      await joins('p-new', 'Bob');
      await sendsAll('p-new', 'K1');
      await leaves('p-new');
      await joins('p-newest', 'Bob');
    });
    expect(text).toBe(COMPLETE);
  });

  it.each([
    ['a producer', { role: 'producer' }],
    ['a present-only device', { companion: true }],
    ['a guest set as not recorded', { notRecorded: true }],
  ])('does not name %s', async (_who, more) => {
    const text = await take([guest('p-bob', 'Bob'), guest('p-x', 'Xan', more)], () => sendsAll('p-bob', 'K1'));
    expect(text).toBe(COMPLETE);
  });

  it('leaves a guest who sends their recording later to the verdict of their file', async () => {
    // Such a guest opens the channel as every guest does and streams nothing on it.
    const text = await take([guest('p-bob', 'Bob')], async () => {
      channelFrom('p-bob', 'recording#K1');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(text).toBe("Not every file is complete and verified (1 of 1). Each file's verdict says why.");
  });
});
