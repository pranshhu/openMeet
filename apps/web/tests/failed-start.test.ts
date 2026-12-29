// A take that cannot start leaves nothing behind. Real here: useRoom, the
// recording controller, the recorders, the backups and the crash copy, over an
// in-memory browser storage. Faked: signalling, the connections, the folder
// and what the browser itself provides.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRoom } from '@/hooks/useRoom';
import { startHostRecording } from '@/hooks/recording-controller';
import { findBackups } from '@/lib/backup-recorder';
import { findTakeJournals } from '@/lib/take-journal';
import { getScreenStream } from '@/lib/screen';
import { pickRecordingDirectory } from '@/lib/fs-writer';
import { fakeFolder } from './backup-fakes';
import { FakeDirectoryHandle } from './fake-opfs';

const ROOM = 'abc-defg-hij';
let signalHandlers: Record<string, ((m: any) => void)[]> = {};
let signalSent: any[] = [];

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
    send: vi.fn((m) => signalSent.push(m)),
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
vi.mock('@/lib/fs-writer', async () => ({
  ...(await vi.importActual<typeof import('@/lib/fs-writer')>('@/lib/fs-writer')),
  pickRecordingDirectory: vi.fn(),
}));

/** Hands over one 8-byte piece as it starts and one as it stops. */
class FakeMediaRecorder {
  static isTypeSupported = () => true;
  static all: FakeMediaRecorder[] = [];
  /** How many recorders start before the browser refuses the next one. */
  static allowed = Infinity;
  static answersStop = true;
  state = 'inactive';
  ondataavailable: ((ev: any) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(readonly stream: any) {
    FakeMediaRecorder.all.push(this);
  }
  emit() {
    this.ondataavailable?.({ data: { size: 8, arrayBuffer: async () => new ArrayBuffer(8) } });
  }
  start() {
    if (FakeMediaRecorder.all.length > FakeMediaRecorder.allowed) throw named('NotSupportedError');
    this.state = 'recording';
    this.emit();
  }
  stop() {
    this.state = 'inactive';
    if (!FakeMediaRecorder.answersStop) return;
    this.emit();
    queueMicrotask(() => this.onstop?.());
  }
}

/** Every raw audio reader the page opened: the uncompressed audio and its spare copy. */
let pcmReaders: { cancelled: boolean }[] = [];
class FakeTrackProcessor {
  readable = {
    getReader: () => {
      const own = { cancelled: false };
      pcmReaders.push(own);
      return { read: () => new Promise(() => {}), cancel: async () => void (own.cancelled = true) };
    },
  };
}

class FakeStream {
  constructor(private tracks: any[] = []) {}
  getTracks = () => this.tracks;
  getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
  getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
}
const track = (kind: string) =>
  Object.assign(new EventTarget(), {
    kind,
    enabled: true,
    readyState: 'live',
    stop: vi.fn(),
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
  }) as any;

const named = (name: string) => Object.assign(new Error(`${name} says no`), { name });
const SCREEN = /^host-hana_screen_/;
const WAV = /\.wav$/;

/** The folder, with a switch for the files it refuses and one for a folder that is gone. */
function folderThatRefuses() {
  const base = fakeFolder();
  const mode: { refuse?: RegExp | undefined; error?: Error; gone?: boolean } = {};
  const dir = {
    ...base,
    name: 'Podcast',
    async getFileHandle(name: string, o?: { create?: boolean }) {
      if (o?.create && mode.refuse?.test(name)) throw mode.error;
      const handle = await base.getFileHandle(name, o);
      return {
        ...handle,
        async createWritable() {
          const w = await handle.createWritable();
          return {
            write: w.write,
            close: async () => {
              closes.push(name);
              if (mode.gone) throw named('NotFoundError');
              await w.close();
            },
          };
        },
      };
    },
  };
  const closes: string[] = [];
  return { dir, mode, closes, files: base.files };
}

let storage: FakeDirectoryHandle;
let folder: ReturnType<typeof folderThatRefuses>;

const EARLIER_TAKE = `openmeet-take-1700000000000-${ROOM}`;
const EARLIER_COPY = `openmeet-backup-host-1700000000001-${ROOM}`;
const OTHER_ROOM = 'openmeet-take-1700000000002-xyz-other-one';

/** What an interrupted take, and a take in another room, left in this browser. */
async function leaveEarlierTakes() {
  for (const [name, room] of [[EARLIER_TAKE, ROOM], [OTHER_ROOM, 'xyz-other-one']] as const) {
    const take = await storage.getDirectoryHandle(name, { create: true });
    const notes = { room, recordingId: 'earlier', take: 1, hostStartMs: 1700000000000, files: [], backups: [], markers: [] };
    (await take.getFileHandle('take.json', { create: true })).content = new TextEncoder().encode(JSON.stringify(notes));
    const file = await take.getDirectoryHandle('guest_earlier.mp4', { create: true });
    (await file.getFileHandle('000000-0-1.part', { create: true })).content = new Uint8Array(4);
  }
  const copy = await storage.getDirectoryHandle(EARLIER_COPY, { create: true });
  (await copy.getFileHandle('000000.part', { create: true })).content = new Uint8Array(4);
}
const EARLIER = [EARLIER_TAKE, OTHER_ROOM, EARLIER_COPY].sort();
const stored = () => [...storage.entries.keys()].sort();

type Room = { current: ReturnType<typeof useRoom> };

async function hostWithFolder(opts: { presenting?: boolean } = {}): Promise<Room> {
  const { result } = renderHook(() => useRoom(ROOM));
  await act(async () => {
    await result.current.join(new FakeStream([track('audio'), track('video')]) as unknown as MediaStream, 'Hana');
  });
  await act(async () => {
    for (const h of signalHandlers['role-assigned'] ?? []) {
      h({ type: 'role-assigned', role: 'host', peerId: 'me', ordinal: 1, peers: [], recording: false });
    }
  });
  await act(async () => {
    await result.current.chooseFolder();
  });
  if (opts.presenting) await present(result);
  return result;
}
const present = (room: Room) => act(async () => void (await room.current.toggleScreenShare()));
const record = (room: Room) => act(async () => void (await room.current.startRecording()));
const end = (room: Room) => act(async () => void (await room.current.endRecording()));

const recording = () => FakeMediaRecorder.all.filter((r) => r.state === 'recording').length;
const announced = () => signalSent.filter((m) => m.type === 'recording-started').length;
const openFiles = () => [...folder.files].filter(([, f]) => !f.closed).map(([name]) => name);

function expectNothingLeft(room: Room) {
  expect(recording()).toBe(0);
  expect(pcmReaders.filter((r) => !r.cancelled)).toEqual([]);
  expect(stored()).toEqual(EARLIER);
  expect(announced()).toBe(0);
  expect(room.current.state.phase).toBe('waiting');
  expect(room.current.state.take).toBe(0);
}

/** Record again, in a folder that takes everything: a first take, whole. */
async function expectNextTakeIsTheFirst(room: Room, screens: number) {
  folder.mode = Object.assign(folder.mode, { refuse: undefined, gone: false });
  FakeMediaRecorder.all = [];
  FakeMediaRecorder.allowed = Infinity;
  folder.files.clear();
  if (!room.current.state.folderName) await act(async () => void (await room.current.chooseFolder()));
  await record(room);
  expect(room.current.state.recordingError).toBeNull();
  expect(room.current.state.phase).toBe('recording');
  expect(room.current.state.take).toBe(1);
  // The camera, its spare copy, and the screen.
  expect(recording()).toBe(2 + screens);
  await end(room);
  expect(room.current.state.takes.map((t) => t.take)).toEqual([1]);
  expect(openFiles()).toEqual([]);
  expect([...folder.files.keys()].filter((n) => /^host/.test(n))).toHaveLength(2 + screens);
  expect([...folder.files.keys()].some((n) => /_take\d/.test(n))).toBe(false);
}

const GONE = 'That folder is not there any more. Press Record and choose a folder.';

beforeEach(async () => {
  signalHandlers = {};
  signalSent = [];
  pcmReaders = [];
  FakeMediaRecorder.all = [];
  FakeMediaRecorder.allowed = Infinity;
  FakeMediaRecorder.answersStop = true;
  storage = new FakeDirectoryHandle();
  folder = folderThatRefuses();
  await leaveEarlierTakes();
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  vi.stubGlobal('MediaStreamTrackProcessor', FakeTrackProcessor);
  vi.stubGlobal('MediaStream', FakeStream);
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => storage, estimate: async () => ({ quota: 1e12, usage: 0 }) },
  });
  vi.mocked(pickRecordingDirectory).mockResolvedValue(folder.dir as never);
  vi.mocked(getScreenStream).mockResolvedValue(new FakeStream([track('video')]) as unknown as MediaStream);
  globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:x');
  globalThis.URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, 'storage');
});

describe('a take that cannot start', () => {
  it.each([
    { error: 'NotFoundError', says: GONE, folderName: null },
    { error: 'NoModificationAllowedError', says: 'Recording failed: NoModificationAllowedError says no', folderName: 'Podcast' },
    // Not a dismissed folder prompt: the folder was chosen long before.
    { error: 'AbortError', says: 'Recording failed: AbortError says no', folderName: 'Podcast' },
  ])('records nothing when the shared screen’s file is refused ($error)', async ({ error, says, folderName }) => {
    const room = await hostWithFolder({ presenting: true });
    Object.assign(folder.mode, { refuse: SCREEN, error: named(error) });
    await record(room);

    expectNothingLeft(room);
    expect(folder.closes).toHaveLength(2);
    expect(openFiles()).toEqual([]);
    expect(room.current.state.recordingError).toBe(says);
    expect(room.current.state.folderName).toBe(folderName);
    expect(room.current.state.screenSharing).toBe(true);
    await expectNextTakeIsTheFirst(room, 1);
  });

  it('records nothing when the uncompressed audio file is refused', async () => {
    const room = await hostWithFolder();
    Object.assign(folder.mode, { refuse: WAV, error: named('NotFoundError') });
    await record(room);

    expectNothingLeft(room);
    expect(folder.closes).toHaveLength(1);
    expect(openFiles()).toEqual([]);
    expect(room.current.state.recordingError).toBe(GONE);
    await expectNextTakeIsTheFirst(room, 0);
  });

  it.each([
    { which: 'the camera’s', allowed: 0 },
    { which: 'the spare copy’s', allowed: 1 },
    { which: 'the shared screen’s', allowed: 2 },
  ])('records nothing when $which recorder does not start', async ({ allowed }) => {
    const room = await hostWithFolder({ presenting: true });
    FakeMediaRecorder.allowed = allowed;
    await record(room);

    expectNothingLeft(room);
    expect(openFiles()).toEqual([]);
    expect(room.current.state.recordingError).toBe('Recording failed: NotSupportedError says no');
    await expectNextTakeIsTheFirst(room, 1);
  });

  it.each([
    { file: 'shared screen', refuse: SCREEN, closes: 2 },
    { file: 'uncompressed audio', refuse: WAV, closes: 1 },
  ])('undoes the rest, and says the first reason, when the folder is gone and no file closes ($file)', async ({ refuse, closes }) => {
    const room = await hostWithFolder({ presenting: true });
    Object.assign(folder.mode, { refuse, error: named('TypeMismatchError'), gone: true });
    await record(room);

    expectNothingLeft(room);
    expect(folder.closes).toHaveLength(closes);
    expect(room.current.state.recordingError).toBe('Recording failed: TypeMismatchError says no');
    expect(room.current.state.folderName).toBeNull();
    await expectNextTakeIsTheFirst(room, 1);
  });

  it('undoes the rest when a spare copy cannot be removed, and the lobby does not offer it', async () => {
    const room = await hostWithFolder({ presenting: true });
    Object.assign(folder.mode, { refuse: SCREEN, error: named('NotFoundError') });
    const remove = storage.removeEntry.bind(storage);
    storage.removeEntry = async (name) => {
      if (name.startsWith('openmeet-backup-')) throw named('NoModificationAllowedError');
      await remove(name);
    };
    await record(room);
    expect(recording()).toBe(0);
    expect(openFiles()).toEqual([]);
    expect(room.current.state.recordingError).toBe(GONE);
    expect(stored().filter((n) => n.startsWith('openmeet-take-'))).toEqual([EARLIER_TAKE, OTHER_ROOM].sort());

    storage.removeEntry = remove;
    expect((await findBackups()).map((f) => f.name)).toEqual([`${EARLIER_COPY}.mp4`]);
    expect((await findTakeJournals()).map((j) => j.dirName).sort()).toEqual([EARLIER_TAKE, OTHER_ROOM].sort());
  });

  it('says why, with every file closed, when no recorder answers its stop', async () => {
    const room = await hostWithFolder({ presenting: true });
    Object.assign(folder.mode, { refuse: SCREEN, error: named('NotFoundError') });
    FakeMediaRecorder.answersStop = false;
    vi.useFakeTimers();
    await act(async () => {
      const started = room.current.startRecording();
      await vi.advanceTimersByTimeAsync(15_000);
      await started;
    });
    expectNothingLeft(room);
    expect(folder.closes).toHaveLength(2);
    expect(room.current.state.recordingError).toBe(GONE);
  });

  it('leaves a take alone that Leave ended and saved while the screen file was opening', async () => {
    const room = await hostWithFolder({ presenting: true });
    let refuse: () => void = () => {};
    const waiting = new Promise<never>((_, reject) => {
      refuse = () => reject(named('NotFoundError'));
    });
    const getFileHandle = folder.dir.getFileHandle;
    folder.dir.getFileHandle = (name, o) => (SCREEN.test(name) ? waiting : getFileHandle(name, o));
    const removed = vi.spyOn(storage, 'removeEntry');
    let started = Promise.resolve();
    await act(async () => {
      started = room.current.startRecording();
      await vi.waitFor(() => expect(recording()).toBe(2));
    });
    await act(async () => {
      await room.current.leave();
      refuse();
      await started;
    });
    expect(room.current.state.phase).toBe('left');
    expect(room.current.state.takes.map((t) => t.take)).toEqual([1]);
    expect(room.current.state.recordingError).toBeNull();
    // End & save removes the crash copy and only marks the spare copies.
    expect(removed.mock.calls.filter(([n]) => n.startsWith('openmeet-backup-'))).toEqual([]);
  });
});

describe('a shared screen that cannot be saved while a take runs', () => {
  it.each([{ error: 'NotFoundError' }, { error: 'NoModificationAllowedError' }])(
    'stops nothing and forgets no folder ($error)',
    async ({ error }) => {
      const room = await hostWithFolder();
      await record(room);
      Object.assign(folder.mode, { refuse: SCREEN, error: named(error) });
      await present(room);

      expect(room.current.state.recordingError).toBe(
        'Your screen isn’t being saved in this take. Stop presenting, then present again to retry.'
      );
      expect(room.current.state.phase).toBe('recording');
      expect(room.current.state.folderName).toBe('Podcast');
      expect(recording()).toBe(2);
      expect(openFiles()).toHaveLength(2);

      // Presenting again is what the sentence says to do.
      folder.mode.refuse = undefined;
      await present(room);
      await present(room);
      expect(recording()).toBe(3);
      await end(room);
      expect(room.current.state.phase).toBe('done');
      expect(recording()).toBe(0);
      expect(openFiles()).toEqual([]);
      expect(folder.closes.filter((n) => SCREEN.test(n))).toHaveLength(1);
    }
  );
});

describe('startHostRecording on its own', () => {
  it('rejects with the reason the file was refused for, not with the one the undoing met', async () => {
    Object.assign(folder.mode, { refuse: WAV, error: named('SecurityError'), gone: true });
    await expect(
      startHostRecording({
        recordingId: 'rec-1',
        localStream: new FakeStream([track('audio'), track('video')]) as unknown as MediaStream,
        dir: folder.dir,
        room: ROOM,
      })
    ).rejects.toThrow('SecurityError says no');
    expect(stored()).toEqual(EARLIER);
  });
});
