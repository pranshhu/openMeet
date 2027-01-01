// A take that cannot start leaves nothing behind. Real here: useRoom, the
// recording controller, the recorders, the backups and the crash copy, over an
// in-memory browser storage. Faked: signalling, the connections, the folder
// and what the browser itself provides.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, renderHook, act } from '@testing-library/react';
import { LeftScreen } from '@/components/LeftScreen';
import { useRoom } from '@/hooks/useRoom';
import {
  bindHostAudioChannel,
  bindHostGuestChannel,
  closeAllWriters,
  startHostRecording,
  startScreenRecording,
  undoHostStart,
  type RecordingHandles,
} from '@/hooks/recording-controller';
import { RECORDER_STOP_TIMEOUT_MS } from '@/lib/recorder';
import { BackupRecorder, findBackups, isFinalized } from '@/lib/backup-recorder';
import { findTakeJournals } from '@/lib/take-journal';
import { getScreenStream } from '@/lib/screen';
import { FileWriter, pickRecordingDirectory } from '@/lib/fs-writer';
import { problemWords } from '@/lib/problem';
import { wavHeader } from '@/lib/wav';
import { fakeChannel, fakeFolder, flush, framesFor } from './backup-fakes';
import { FakeDirectoryHandle, FakeFileHandle } from './fake-opfs';

const ROOM = 'abc-defg-hij';
let signalHandlers: Record<string, ((m: any) => void)[]> = {};
let signalSent: any[] = [];
let fatalClose: (code: number, reason: string) => void = () => {};
/** The kind of message the signalling refuses to take. */
let refusedMessage: string | undefined;
/** What the page let go of. */
let released: string[] = [];
/** A channel of the guest arrives at the host's page. */
let channelArrives: (channel: RTCDataChannel) => void = () => {};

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
      close: vi.fn(() => released.push('signal')),
      send: vi.fn((m) => {
        if (m.type === refusedMessage) throw named('DataCloneError');
        signalSent.push(m);
      }),
      on: vi.fn((type: string, handler: (m: any) => void) => {
        (signalHandlers[type] ??= []).push(handler);
      }),
    };
  }),
}));
vi.mock('@/lib/peer', () => ({
  PeerConnection: vi.fn().mockImplementation((opts: { onDataChannel: typeof channelArrives }) => {
    channelArrives = opts.onDataChannel;
    return {
      start: vi.fn(),
      close: vi.fn(() => released.push('connection')),
      setLocalStream: vi.fn(),
      setLocalStreamAfterFirstOffer: vi.fn(),
      setPeerCount: vi.fn(),
      createControlChannel: vi.fn(),
      addTrack: vi.fn(),
      removeTrack: vi.fn(),
      connectionState: 'connected',
      whenConnected: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));
vi.mock('@/lib/media', () => ({
  MediaManager: vi.fn().mockImplementation(() => ({
    adopt: vi.fn(),
    stop: vi.fn(() => released.push('camera and microphone')),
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
  /** How late the answer to a stop comes, and the last piece with it. */
  static answersAfter = 0;
  state = 'inactive';
  ondataavailable: ((ev: any) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((ev: { error: Error }) => void) | null = null;
  constructor(readonly stream: any) {
    FakeMediaRecorder.all.push(this);
  }
  emit() {
    // A Blob, for the Backup that keeps it in memory; its bytes come at once, as no timer brings them.
    this.ondataavailable?.({ data: Object.assign(new Blob([new ArrayBuffer(8)]), { arrayBuffer: async () => new ArrayBuffer(8) }) });
  }
  start() {
    if (FakeMediaRecorder.all.length > FakeMediaRecorder.allowed) throw named('NotSupportedError');
    // As the browser does with a stream that is dead.
    const tracks: { readyState: string }[] = this.stream.getTracks();
    if (tracks.length && tracks.every((t) => t.readyState === 'ended')) throw named('NotSupportedError');
    this.state = 'recording';
    this.emit();
  }
  stop() {
    this.state = 'inactive';
    if (!FakeMediaRecorder.answersStop) return;
    const answer = () => {
      this.emit();
      queueMicrotask(() => this.onstop?.());
    };
    if (FakeMediaRecorder.answersAfter) setTimeout(answer, FakeMediaRecorder.answersAfter);
    else answer();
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
const track = (kind: string) => {
  const own: any = Object.assign(new EventTarget(), {
    kind,
    enabled: true,
    readyState: 'live',
    stop: vi.fn(() => void (own.readyState = 'ended')),
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
  });
  return own;
};

const named = (name: string) => Object.assign(new Error(`${name} says no`), { name });
const SCREEN = /^host-hana_screen_/;
const WAV = /\.wav$/;

/** The folder, with a switch for the files it refuses and one for a folder that is gone. */
function folderThatRefuses() {
  const base = fakeFolder();
  const mode: {
    refuse?: RegExp | undefined;
    error?: Error;
    gone?: boolean;
    /** Files whose next piece is refused with this error. As in the browser, such a file cannot be closed either. */
    refuseWrites?: { files: RegExp; error: Error } | undefined;
    /** The same for one piece only: the file takes the next one, and closes. */
    refuseOne?: { files: RegExp; error: Error } | undefined;
  } = {};
  const dir = {
    ...base,
    name: 'Podcast',
    async getFileHandle(name: string, o?: { create?: boolean }) {
      if (o?.create && mode.refuse?.test(name)) throw mode.error;
      const handle = await base.getFileHandle(name, o);
      return {
        ...handle,
        // As in the browser, the bytes of a file stay as they are until `close()`.
        getFile: async () => ({ size: base.files.get(name)?.closed ? base.files.get(name)!.bytes.length : 0 }),
        async createWritable() {
          const held = base.files.get(name)!.bytes;
          const w = await handle.createWritable();
          let broken: Error | undefined;
          return {
            write: async (d: Parameters<typeof w.write>[0]) => {
              if (mode.refuseOne?.files.test(name)) {
                const { error } = mode.refuseOne;
                mode.refuseOne = undefined;
                throw error;
              }
              if (mode.refuseWrites?.files.test(name)) broken ??= mode.refuseWrites.error;
              if (broken) throw broken;
              await w.write(d);
            },
            abort: async () => void base.files.set(name, { bytes: held, closed: true }),
            close: async () => {
              closes.push(name);
              if (broken) throw broken;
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

const GUEST = { peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Gita' };

type Room = { current: ReturnType<typeof useRoom> };

/** Takes the page away, as going to another page of the site does. */
let unmount: () => void = () => {};

/** `guest` can be the name of the guest. */
async function hostWithFolder(opts: { presenting?: boolean; guest?: boolean | string } = {}): Promise<Room> {
  const { result, unmount: gone } = renderHook(() => useRoom(ROOM));
  unmount = gone;
  await joinAsHost(result, opts);
  return result;
}
async function joinAsHost(result: Room, opts: { presenting?: boolean; guest?: boolean | string } = {}) {
  signalHandlers = {};
  await act(async () => {
    await result.current.join(new FakeStream([track('audio'), track('video')]) as unknown as MediaStream, 'Hana');
  });
  await roomTells(opts.guest);
  await act(async () => {
    await result.current.chooseFolder();
  });
  if (opts.presenting) await present(result);
}
const roomTells = (guest: boolean | string | undefined) =>
  act(async () => {
    const peers = guest ? [{ ...GUEST, ...(typeof guest === 'string' ? { displayName: guest } : {}) }] : [];
    for (const h of signalHandlers['role-assigned'] ?? []) {
      h({ type: 'role-assigned', role: 'host', peerId: 'me', ordinal: 1, peers, recording: false });
    }
  });
const present = (room: Room) => act(async () => void (await room.current.toggleScreenShare()));
const record = (room: Room) => act(async () => void (await room.current.startRecording()));
const end = (room: Room) => act(async () => void (await room.current.endRecording()));

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const channelOf = (label: string) => {
  const channel = Object.assign(fakeChannel(label), { addEventListener: vi.fn() });
  act(() => channelArrives(channel));
  return channel;
};

const recording = () => FakeMediaRecorder.all.filter((r) => r.state === 'recording').length;
const announced = () => signalSent.filter((m) => m.type === 'recording-started').length;
const openFiles = () => [...folder.files].filter(([, f]) => !f.closed).map(([name]) => name);

/** The folder takes its time over files like `match`: they open, or are refused, once the returned function is called. */
function holdBack(match: RegExp): () => void {
  let answer: () => void = () => {};
  const waiting = new Promise<void>((r) => (answer = r));
  const open = folder.dir.getFileHandle;
  folder.dir.getFileHandle = async (name, o) => {
    if (match.test(name)) await waiting;
    return open(name, o);
  };
  return answer;
}

/** Record is pressed, and the take waits for the shared screen's file until the returned function is called. */
async function startThatWaits(room: Room) {
  const answer = holdBack(SCREEN);
  let started = Promise.resolve();
  await act(async () => {
    started = room.current.startRecording();
    await vi.waitFor(() => expect(recording()).toBe(2));
  });
  return () =>
    act(async () => {
      answer();
      await started;
    });
}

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

const NOT_SAVED = 'Your screen isn’t being saved in this take. Stop sharing, then share again to retry.';
const GONE = 'That folder is not there any more. Press Record and choose a folder.';

beforeEach(async () => {
  signalHandlers = {};
  signalSent = [];
  pcmReaders = [];
  FakeMediaRecorder.all = [];
  FakeMediaRecorder.allowed = Infinity;
  FakeMediaRecorder.answersStop = true;
  FakeMediaRecorder.answersAfter = 0;
  refusedMessage = undefined;
  released = [];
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
  // A browser never hands out a share again that has ended.
  vi.mocked(getScreenStream).mockImplementation(
    async () => new FakeStream([track('video')]) as unknown as MediaStream
  );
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

  it.each([
    { then: 'is refused', refuse: SCREEN },
    { then: 'opens', refuse: undefined },
  ])('leaves a take alone that Leave ended and saved, when the screen file then $then', async ({ refuse }) => {
    const room = await hostWithFolder({ presenting: true });
    Object.assign(folder.mode, { refuse, error: named('NotFoundError') });
    const removed = vi.spyOn(storage, 'removeEntry');
    const fileAnswers = await startThatWaits(room);
    await act(async () => void (await room.current.leave()));
    await fileAnswers();
    expect(room.current.state.phase).toBe('left');
    expect(room.current.state.peerRecording).toBe(false);
    expect(room.current.state.takes.map((t) => t.take)).toEqual([1]);
    expect(room.current.state.recordingError).toBeNull();
    expect(announced()).toBe(0);
    expect(recording()).toBe(0);
    // End & save removes the crash copy and only marks the spare copies.
    expect(removed.mock.calls.filter(([n]) => n.startsWith('openmeet-backup-'))).toEqual([]);
  });

  it('saves no take, and tells nobody that one ended, when the host leaves while a failed start is undone', async () => {
    const room = await hostWithFolder({ presenting: true });
    Object.assign(folder.mode, { refuse: SCREEN, error: named('NotFoundError') });
    FakeMediaRecorder.answersStop = false;
    vi.useFakeTimers();
    await act(async () => {
      const started = room.current.startRecording();
      await vi.advanceTimersByTimeAsync(1000);
      expect(recording()).toBe(0);
      void room.current.leave();
      await vi.advanceTimersByTimeAsync(20_000);
      await started;
    });
    expect(signalSent.filter((m) => m.type === 'recording-stop')).toEqual([]);
    expect(room.current.state.takes).toEqual([]);
    expect(room.current.state.phase).toBe('left');
  });

  it('stops a shared screen that was already being recorded when a later step fails', async () => {
    const room = await hostWithFolder({ presenting: true });
    refusedMessage = 'recording-started';
    await record(room);
    expectNothingLeft(room);
    expect(folder.closes.filter((n) => SCREEN.test(n))).toHaveLength(1);
    expect(openFiles()).toEqual([]);
    expect(room.current.state.recordingError).toBe('Recording failed: DataCloneError says no');
    refusedMessage = undefined;
    await expectNextTakeIsTheFirst(room, 1);
  });

  it('says why the screen’s recorder did not start, not that its file cannot be closed either', async () => {
    const room = await hostWithFolder({ presenting: true });
    FakeMediaRecorder.allowed = 2;
    folder.mode.gone = true;
    await record(room);
    expect(folder.closes.filter((n) => SCREEN.test(n))).toHaveLength(1);
    expect(room.current.state.recordingError).toBe('Recording failed: NotSupportedError says no');
    await expectNextTakeIsTheFirst(room, 1);
  });

  // The first fails inside startHostRecording, which hands over no handles; the others after it.
  const FAILS = [
    { at: 'the spare copy’s recorder', set: () => void (FakeMediaRecorder.allowed = 1) },
    { at: 'the shared screen’s file', set: () => void Object.assign(folder.mode, { refuse: SCREEN, error: named('TimeoutError') }) },
    { at: 'the message to the room', set: () => void (refusedMessage = 'recording-started') },
  ];
  const WHY = /^Recording failed: (NotSupportedError|TimeoutError|DataCloneError) says no$/;

  it.each(FAILS)('says why at once, and takes a new press only when all is undone, after a failure at $at', async ({ set }) => {
    const room = await hostWithFolder({ presenting: true });
    set();
    FakeMediaRecorder.answersStop = false;
    vi.useFakeTimers();
    const press = async () => {
      act(() => void room.current.recordWithCountdown());
      await wait(0);
      return room.current.state.countdownEndsAt !== null;
    };
    expect(await press()).toBe(true);
    await wait(3100);
    expect(room.current.state.recordingError).toMatch(WHY);
    expect(await press()).toBe(false);
    await wait(10_000);
    expect(room.current.state.recordingError).toMatch(WHY);
    expect(await press()).toBe(true);
  });

  it.each(FAILS)('keeps that reason, and the next take clean, when a recorder answers late after a failure at $at', async ({ set }) => {
    const room = await hostWithFolder({ presenting: true });
    set();
    FakeMediaRecorder.answersAfter = 7000;
    vi.useFakeTimers();
    let started = Promise.resolve();
    act(() => void (started = room.current.startRecording()));
    await wait(6000);
    expect(room.current.state.recordingError).toMatch(WHY);

    FakeMediaRecorder.allowed = Infinity;
    FakeMediaRecorder.answersAfter = 0;
    folder.mode.refuse = undefined;
    refusedMessage = undefined;
    // The uncompressed audio here is never fed, and an empty file also keeps the spare copies.
    Reflect.deleteProperty(globalThis, 'MediaStreamTrackProcessor');
    await started;
    act(() => void room.current.startRecording());
    await wait(500);
    expect(room.current.state.phase).toBe('recording');
    // The failed start's recorders hand over their last piece now.
    await wait(2000);
    expect(room.current.state.recordingError).toBeNull();
    act(() => void room.current.endRecording());
    await wait(1000);
    expect(room.current.state.phase).toBe('done');
    // A take with trouble keeps its spare copies, and the tab with them.
    expect(room.current.state.heldInTab).toBe(false);
  });

  it('keeps that reason when browser storage gives up on a spare copy later', async () => {
    const room = await hostWithFolder();
    // Too little room for a crash copy, and no answer for the spare one.
    Object.assign(navigator.storage, {
      estimate: async () => ({ quota: 1, usage: 0 }),
      getDirectory: () => new Promise(() => {}),
    });
    FakeMediaRecorder.allowed = 1;
    vi.useFakeTimers();
    act(() => void room.current.startRecording());
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
    expect(room.current.state.recordingError).toMatch(WHY);
  });

  it.each([
    { and: 'nothing else had been said', saysBefore: null },
    { and: 'the camera’s recorder had already given the same reason', saysBefore: 'Recording failed: TimeoutError says no' },
  ])('lets go of the camera, the screen and every connection when the room closed this tab in the meantime, and $and', async ({ saysBefore }) => {
    const room = await hostWithFolder({ presenting: true, guest: true });
    const [screen] = (await vi.mocked(getScreenStream).mock.results[0]!.value).getTracks();
    Object.assign(folder.mode, { refuse: SCREEN, error: named('TimeoutError') });
    const fileAnswers = await startThatWaits(room);
    act(() => fatalClose(4006, 'replaced'));
    if (saysBefore) act(() => FakeMediaRecorder.all[0]!.onerror!({ error: named('TimeoutError') }));
    expect(room.current.state.recordingError).toBe(saysBefore);
    expect(room.current.state.phase).toBe('replaced');
    // The take may still start, and End & save needs what it records.
    expect(released).toEqual([]);
    expect(screen.stop).not.toHaveBeenCalled();

    await fileAnswers();
    expect(room.current.state.phase).toBe('replaced');
    expect(room.current.state.recordingError).toBe(saysBefore);
    expect(new Set(released)).toEqual(new Set(['signal', 'connection', 'camera and microphone']));
    expect(screen.stop).toHaveBeenCalled();
    expect(recording()).toBe(0);
  });

  it('removes a guest’s camera file that opens while the failed start is undone', async () => {
    const room = await hostWithFolder({ presenting: true, guest: true });
    const CAMERA = /^guest-gita_/;
    const cameraOpens = holdBack(CAMERA);
    Object.assign(folder.mode, { refuse: SCREEN, error: named('NotFoundError') });
    const fileAnswers = await startThatWaits(room);
    await act(async () => {
      channelArrives(Object.assign(fakeChannel('recording#g-0'), { addEventListener: vi.fn() }));
      await flush();
    });
    // Late enough for an undo that did not wait for it to have closed the other files by then.
    void vi.waitFor(() => expect(folder.closes).not.toEqual([]), 1500).then(cameraOpens, cameraOpens);
    await fileAnswers();
    // The undo does not wait for the guest's file: it removes itself.
    await vi.waitFor(() => expect(folder.dir.removed.filter((n) => CAMERA.test(n))).toHaveLength(1));
    expect(folder.closes.filter((n) => CAMERA.test(n))).toHaveLength(0);
    expect(openFiles()).toEqual([]);
  });

  it('leaves a crash copy alone that another take made in the same millisecond', async () => {
    const at = 1_800_000_000_000;
    const name = `openmeet-take-${at}-${ROOM}`;
    const other = await storage.getDirectoryHandle(name, { create: true });
    const notes = { room: ROOM, recordingId: 'other', take: 1, hostStartMs: at, files: [], backups: [], markers: [] };
    (await other.getFileHandle('take.json', { create: true })).content = new TextEncoder().encode(JSON.stringify(notes));
    Object.assign(folder.mode, { refuse: WAV, error: named('SecurityError') });
    const now = vi.spyOn(Date, 'now').mockReturnValue(at);
    await expect(
      startHostRecording({
        recordingId: 'rec-1',
        localStream: new FakeStream([track('audio'), track('video')]) as unknown as MediaStream,
        dir: folder.dir,
        room: ROOM,
      })
    ).rejects.toThrow('SecurityError says no');
    now.mockRestore();
    expect(stored()).toEqual([...EARLIER, name].sort());
  });
});

describe('a take that ends or is left before anybody was told of it', () => {
  it.each([
    { by: 'Leave', ends: (room: Room) => room.current.leave() },
    { by: 'End & save', ends: (room: Room) => room.current.endRecording() },
  ])('tells nobody that it stopped ($by)', async ({ ends }) => {
    // Removal that must fail this test: sending the stop only for a take that was announced.
    const room = await hostWithFolder({ presenting: true });
    const fileAnswers = await startThatWaits(room);
    await act(async () => void (await ends(room)));
    await fileAnswers();
    expect(announced()).toBe(0);
    expect(signalSent.filter((m) => m.type === 'recording-stop')).toEqual([]);
    expect(room.current.state.takes.map((t) => t.take)).toEqual([1]);
  });

  const HOST_CAMERA = /^host-hana_[^_]+\.mp4$/;
  const hostFiles = () => [...folder.files.keys()].filter((n) => /^host/.test(n));

  /** Record is pressed while the browser still has to answer; the returned function gives the answer. */
  async function pressedRecord(room: Room, answer: () => void) {
    let started = Promise.resolve();
    await act(async () => {
      started = room.current.startRecording();
      await flush();
    });
    return () =>
      act(async () => {
        answer();
        await started;
      });
  }
  function expectNoTrace() {
    expect(recording()).toBe(0);
    expect(pcmReaders.filter((r) => !r.cancelled)).toEqual([]);
    expect(announced()).toBe(0);
    expect(stored()).toEqual(EARLIER);
    expect(openFiles()).toEqual([]);
  }

  it('stays left, and leaves nothing behind, when Leave comes while the camera’s file opens', async () => {
    // Removal that must fail this test: removing the host's own files when the page left.
    const room = await hostWithFolder({ guest: true });
    const fileAnswers = await pressedRecord(room, holdBack(HOST_CAMERA));
    await act(async () => void (await room.current.leave()));
    await fileAnswers();
    expectNoTrace();
    expect(hostFiles()).toEqual([]);
    expect(room.current.state.phase).toBe('left');
    expect(room.current.state.recordingError).toBeNull();

    await joinAsHost(room);
    await expectNextTakeIsTheFirst(room, 0);
  });

  it('stays closed, and leaves nothing behind, when the room closes this tab while the camera’s file opens', async () => {
    const room = await hostWithFolder({ guest: true });
    const fileAnswers = await pressedRecord(room, holdBack(HOST_CAMERA));
    // In a step of its own, so that the page has let go of the camera when the file opens.
    await act(async () => fatalClose(4006, 'replaced'));
    await fileAnswers();
    expectNoTrace();
    expect(hostFiles()).toEqual([]);
    expect(room.current.state.phase).toBe('replaced');
    expect(room.current.state.recordingError).toBeNull();
  });

  it('opens no file when Leave comes while the browser still counts its free space', async () => {
    // Removal that must fail this test: asking whether the page left, before startHostRecording.
    const room = await hostWithFolder();
    let answer: () => void = () => {};
    const estimate = new Promise<StorageEstimate>((r) => (answer = () => r({ quota: 1e12, usage: 0 })));
    Object.assign(navigator.storage, { estimate: () => estimate });
    const counted = await pressedRecord(room, answer);
    await act(async () => void (await room.current.leave()));
    await counted();
    expectNoTrace();
    expect(folder.dir.calls).toEqual([]);
    expect(room.current.state.phase).toBe('left');

    await joinAsHost(room);
    await expectNextTakeIsTheFirst(room, 0);
  });

  it('stays closed, and lets go of everything, when the room closes this tab while the shared screen’s file opens', async () => {
    // Removals that must fail this test: writing the phase as the room closes the tab, and asking for it after startScreenRecording.
    const room = await hostWithFolder({ presenting: true, guest: true });
    const [screen] = (await vi.mocked(getScreenStream).mock.results[0]!.value).getTracks();
    const answer = holdBack(SCREEN);
    let started = Promise.resolve();
    await act(async () => {
      started = room.current.startRecording();
      await vi.waitFor(() => expect(recording()).toBe(2));
    });
    // In one step, so that the page has not been drawn again when the file opens.
    await act(async () => {
      fatalClose(4006, 'replaced');
      answer();
      await started;
    });
    expectNoTrace();
    expect(hostFiles()).toEqual([]);
    expect(room.current.state.phase).toBe('replaced');
    expect(room.current.state.recordingError).toBeNull();
    expect(new Set(released)).toEqual(new Set(['signal', 'connection', 'camera and microphone']));
    expect(screen.stop).toHaveBeenCalled();
  });

  it('opens no file for the shared screen when the room closes this tab while the camera’s file opens', async () => {
    // Removal that must fail this test: asking whether the page left, after startHostRecording.
    const room = await hostWithFolder({ presenting: true });
    const answer = holdBack(HOST_CAMERA);
    let started = Promise.resolve();
    await act(async () => {
      started = room.current.startRecording();
      await flush();
    });
    // In one step, so that the shared screen is still there when the file opens.
    await act(async () => {
      fatalClose(4006, 'replaced');
      answer();
      await started;
    });
    expectNoTrace();
    expect(folder.dir.calls.filter(({ name }) => SCREEN.test(name))).toEqual([]);
    expect(hostFiles()).toEqual([]);
    expect(room.current.state.phase).toBe('replaced');
  });

  it('records nothing on a page that is gone when the camera’s file opens', async () => {
    const room = await hostWithFolder();
    const fileAnswers = await pressedRecord(room, holdBack(HOST_CAMERA));
    unmount();
    await fileAnswers();
    expectNoTrace();
    expect(hostFiles()).toEqual([]);
  });

  it('records nothing on a page that is gone when the shared screen’s file opens', async () => {
    const room = await hostWithFolder({ presenting: true });
    const fileAnswers = await startThatWaits(room);
    unmount();
    await fileAnswers();
    expectNoTrace();
    expect(hostFiles()).toEqual([]);
  });

  it.each([
    { reason: 'the shared screen’s file', set: () => void Object.assign(folder.mode, { refuse: SCREEN, error: named('TimeoutError') }) },
    { reason: 'the camera’s recorder', set: () => void (FakeMediaRecorder.allowed = 0) },
  ])('removes no file from the folder when the start failed for another reason ($reason)', async ({ set }) => {
    // Removal that must fail this test: removing the host's files only when the page left.
    const room = await hostWithFolder({ presenting: true });
    set();
    await record(room);
    expect(folder.dir.removed).toEqual([]);
    expect(hostFiles()).toHaveLength(2);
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

      expect(room.current.state.recordingError).toBe(NOT_SAVED);
      expect(room.current.state.phase).toBe('recording');
      expect(room.current.state.folderName).toBe('Podcast');
      expect(recording()).toBe(2);
      expect(openFiles()).toHaveLength(2);

      // Presenting again is what the sentence says to do.
      folder.mode.refuse = undefined;
      await present(room);
      await present(room);
      expect(recording()).toBe(3);
      expect(room.current.state.recordingError).toBeNull();
      await end(room);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.recordingError).toBeNull();
      expect(recording()).toBe(0);
      expect(openFiles()).toEqual([]);
      expect(folder.closes.filter((n) => SCREEN.test(n))).toHaveLength(1);
    }
  );

  it('tells whether the host’s own share is being written', async () => {
    const room = await hostWithFolder();
    await record(room);
    const read = () => room.current.readOwnShare();
    expect(read()).toBeNull();
    await present(room);
    expect(read()).toBe('saved');
    await present(room);
    expect(read()).toBeNull();
    for (let i = 0; i < 2; i += 1) {
      Object.assign(folder.mode, { refuse: SCREEN, error: named('NotFoundError') });
      await present(room);
      expect(read()).toBeNull();
      await present(room);
    }
    await end(room);
    expect(read()).toBeNull();
  });

  it('knows that the host’s own share is not being written once the disk is full', async () => {
    const room = await hostWithFolder();
    await record(room);
    const open = folder.dir.getFileHandle;
    folder.dir.getFileHandle = async (name, o) => {
      const handle = await open(name, o);
      const full = async () => {
        throw named('QuotaExceededError');
      };
      return { ...handle, createWritable: async () => ({ ...(await handle.createWritable()), write: full }) };
    };
    await present(room);
    const screen = FakeMediaRecorder.all.at(-1)!;
    // One piece that is not in the file yet is only on its way.
    expect(room.current.readOwnShare()).toBe('saved');
    const size = 17 * 1024 * 1024;
    screen.ondataavailable?.({ data: { size, arrayBuffer: async () => new ArrayBuffer(size) } });
    await act(flush);
    expect(room.current.readOwnShare()).toBeNull();
    expect(room.current.state.recordingError).toContain('Disk full');
  });

  describe('when it was not the share that is on now', () => {
    const FIRST = /^host-hana_screen_[^_]+\.mp4$/;
    const SECOND = /^host-hana_screen_[^_]+_2\.mp4$/;
    const EARLIER_NOT_SAVED = 'One of your screen shares wasn’t saved in this take.';
    /** A take whose first share waits for its file; the returned function refuses that file. */
    async function firstShareWaits() {
      const room = await hostWithFolder();
      await record(room);
      const answer = holdBack(FIRST);
      await present(room);
      const refuse = () =>
        act(async () => {
          Object.assign(folder.mode, { refuse: FIRST, error: named('NotFoundError') });
          answer();
          await flush();
        });
      return { room, refuse };
    }

    it('says that one share was lost, and goes on saying so, while the second is recorded', async () => {
      // Removal that must fail this test: telling the share that is on from an earlier one.
      const { room, refuse } = await firstShareWaits();
      await present(room);
      await present(room);
      expect(recording()).toBe(3);
      await refuse();
      expect(room.current.state.recordingError).toBe(EARLIER_NOT_SAVED);
      expect(recording()).toBe(3);
    });

    it('still says so once the second share, whose file was opening too, is recorded', async () => {
      const { room, refuse } = await firstShareWaits();
      await present(room);
      const secondOpens = holdBack(SECOND);
      await present(room);
      await refuse();
      expect(room.current.state.recordingError).toBe(EARLIER_NOT_SAVED);
      await act(async () => {
        secondOpens();
        await flush();
      });
      expect(recording()).toBe(3);
      expect(room.current.state.recordingError).toBe(EARLIER_NOT_SAVED);
    });

    it('says so after the take was saved', async () => {
      const { room, refuse } = await firstShareWaits();
      await end(room);
      await refuse();
      expect(room.current.state.recordingError).toBe(EARLIER_NOT_SAVED);
    });

    it('says nothing on the next take, which records the same share', async () => {
      // Removal that must fail this test: saying nothing when another take runs.
      const { room, refuse } = await firstShareWaits();
      await end(room);
      await record(room);
      expect(room.current.state.take).toBe(2);
      expect(recording()).toBe(3);
      await refuse();
      expect(room.current.state.recordingError).toBeNull();
      expect(recording()).toBe(3);
    });
  });

  /** A take whose shared screen was refused; the host has stopped presenting, and the folder takes files again. */
  async function refusedOnce() {
    const room = await hostWithFolder();
    await record(room);
    Object.assign(folder.mode, { refuse: SCREEN, error: named('NotFoundError') });
    await present(room);
    folder.mode.refuse = undefined;
    await present(room);
    expect(room.current.state.recordingError).toBe(NOT_SAVED);
    return room;
  }

  it('still says so after the take when the host never tried again', async () => {
    const room = await refusedOnce();
    await end(room);
    expect(room.current.state.phase).toBe('done');
    expect(room.current.state.recordingError).toBe(NOT_SAVED);
  });

  it('still says so when the second share ended before its file was open', async () => {
    const room = await refusedOnce();
    const fileOpens = holdBack(SCREEN);
    const shared = track('video');
    vi.mocked(getScreenStream).mockResolvedValue(new FakeStream([shared]) as unknown as MediaStream);
    await present(room);
    shared.readyState = 'ended';
    await act(async () => {
      fileOpens();
      await flush();
    });
    expect(recording()).toBe(2);
    expect(room.current.state.recordingError).toBe(NOT_SAVED);
  });

  it('leaves another message where it is when a share is saved', async () => {
    const room = await refusedOnce();
    await act(async () => fatalClose(4003, 'expired'));
    const other = 'The connection to the room ended. Press End & save to keep this recording.';
    expect(room.current.state.recordingError).toBe(other);
    await present(room);
    expect(recording()).toBe(3);
    expect(room.current.state.recordingError).toBe(other);
  });
});

it('stops asking the host to press End & save once the take is saved', async () => {
  // Removal that must fail this test: clearing, in the host's part of endTake, what asks to keep the take.
  const room = await hostWithFolder();
  await record(room);
  await act(async () => fatalClose(4003, 'expired'));
  expect(room.current.state.recordingError).toBe(
    'The connection to the room ended. Press End & save to keep this recording.'
  );
  await end(room);
  expect(room.current.state.phase).toBe('done');
  expect(room.current.state.recordingError).toBeNull();
});

describe('a guest’s camera or uncompressed audio whose file is slow to open', () => {
  const GUEST_FILE = /^guest-gita_/;
  /** The faked raw audio takes half a second to stop, which would count beside the limits here. */
  const withoutRawAudio = () => Reflect.deleteProperty(globalThis, 'MediaStreamTrackProcessor');
  it.each([
    { file: 'camera', label: 'recording#g-0' },
    { file: 'uncompressed audio', label: 'recording-audio#g-0' },
  ])('drops and removes it when it opens after a save that failed has closed the files ($file)', async ({ label }) => {
    // Removal that must fail this test: the check, once the file is open, that the take's files are closed.
    const room = await hostWithFolder({ presenting: true, guest: true });
    await record(room);
    const guestOpens = holdBack(GUEST_FILE);
    const channel = channelOf(label);
    // The shared screen's file does not close, so nothing waits for the guest's.
    folder.mode.gone = true;
    await end(room);
    expect(room.current.state.phase).toBe('done');
    folder.mode.gone = false;

    await act(async () => {
      guestOpens();
      await flush();
    });
    expect(folder.closes.filter((n) => GUEST_FILE.test(n))).toHaveLength(0);
    expect([...folder.files.keys()].filter((n) => GUEST_FILE.test(n))).toEqual([]);
    // Closed, it would keep the guest's page waiting for bytes it can no longer send.
    expect(channel.readyState).toBe('open');
    expect(channel.onmessage).toBeNull();
  });

  it.each([
    { file: 'camera', label: 'recording#g-0' },
    { file: 'uncompressed audio', label: 'recording-audio#g-0' },
  ])('holds up no undo of a failed start, and is dropped and removed when it opens later ($file)', async ({ label }) => {
    // Change that must fail this test: making undoHostStart wait for the guests' files that are opening.
    const room = await hostWithFolder({ presenting: true, guest: true });
    const guestOpens = holdBack(GUEST_FILE);
    const screenAnswers = holdBack(SCREEN);
    Object.assign(folder.mode, { refuse: SCREEN, error: named('NotFoundError') });
    withoutRawAudio();
    vi.useFakeTimers();
    const undone = vi.fn();
    act(() => void room.current.startRecording().then(undone));
    await wait(100);
    const channel = channelOf(label);
    await act(async () => screenAnswers());
    await wait(100);
    expect(undone).toHaveBeenCalled();
    expect(room.current.state.recordingError).toBe(GONE);

    await act(async () => guestOpens());
    await wait(0);
    expect(folder.closes.filter((n) => GUEST_FILE.test(n))).toHaveLength(0);
    expect([...folder.files.keys()].filter((n) => GUEST_FILE.test(n))).toEqual([]);
    expect(channel.readyState).toBe('open');
    expect(room.current.state.recordingError).toBe(GONE);
  });

  describe('when the take is saved', () => {
    const NOT_IN_TIME =
      'The folder did not open every file for Gita in time, so a file is missing or incomplete here. They may still have it in their own backup.';
    const LOST_SHARE =
      'A screen share was not saved here: the folder did not open its file in time. The sharer may still have it in their own backup.';
    const sends = async (channel: ReturnType<typeof channelOf>) => {
      const { frames, sha256 } = await framesFor(new Uint8Array([1, 2, 3]));
      for (const frame of frames) channel.deliver(frame);
      await wait(0);
      channel.deliver(JSON.stringify({ type: 'recording-finalized', recordingId: 'g', totalBytes: 3, sha256 }));
      await wait(0);
    };
    /** A take with a guest that runs on fake timers. */
    const running = async (guest: boolean | string = true) => {
      const room = await hostWithFolder({ guest });
      withoutRawAudio();
      vi.useFakeTimers();
      act(() => void room.current.startRecording());
      await wait(100);
      expect(room.current.state.phase).toBe('recording');
      return room;
    };

    it('waits 10 s for it, then says once whose file is missing', async () => {
      // Removal that must fail this test: the limit on the wait for guests' files that are opening.
      const room = await running();
      const guestOpens = holdBack(GUEST_FILE);
      channelOf('recording#g-0');
      channelOf('recording-audio#g-0');
      act(() => void room.current.endRecording());
      await wait(9_900);
      expect(room.current.state.phase).toBe('finalizing');
      await wait(200);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.recordingError).toBe(NOT_IN_TIME);
      expect(room.current.state.summary?.integrity.ok).toBe(false);
      expect(room.current.state.summary?.integrity.text.endsWith(NOT_IN_TIME)).toBe(true);

      await act(async () => guestOpens());
      await wait(0);
      expect([...folder.files.keys()].filter((n) => GUEST_FILE.test(n))).toEqual([]);
    });

    it('names the guest in the summary when the folder refused the file during the take', async () => {
      const room = await running();
      Object.assign(folder.mode, { refuse: GUEST_FILE, error: named('NoModificationAllowedError') });
      channelOf('recording#g-0');
      await wait(0);
      folder.mode.refuse = undefined;
      act(() => void room.current.endRecording());
      await wait(100);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.summary?.integrity.ok).toBe(false);
      expect(room.current.state.summary?.integrity.text.endsWith(NOT_IN_TIME)).toBe(true);
    });

    it('names nobody in the summary when a file that was refused once opens on the guest’s next channel', async () => {
      // Removal that must fail this test: forgetting the refusal once the file is open.
      const room = await running();
      Object.assign(folder.mode, { refuse: GUEST_FILE, error: named('NoModificationAllowedError') });
      channelOf('recording#g-0');
      await wait(0);
      folder.mode.refuse = undefined;
      const channel = channelOf('recording#g-0');
      await wait(0);
      await sends(channel);
      act(() => void room.current.endRecording());
      await wait(100);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.summary?.integrity.text).not.toContain('Gita');
    });

    it('names nobody when the camera and audio files opened late and all of them still came', async () => {
      // Removal that must fail this test: asking `guestReceivers`, or for the camera of slot 0, in cameWhole.
      const room = await running();
      const filesOpen = holdBack(/^guest-gita_[^_]+\.(mp4|wav)$/);
      const screenOpens = holdBack(/^guest-gita_screen_/);
      const camera = channelOf('recording#g-0');
      const audio = channelOf('recording-audio#g-0');
      const share = channelOf('recording-screen#g-1');
      act(() => void room.current.endRecording());
      await wait(12_000);
      await act(async () => filesOpen());
      await wait(0);
      await sends(camera);
      await sends(audio);
      await wait(3_000);
      expect(room.current.state.phase).toBe('finalizing');
      await act(async () => screenOpens());
      await wait(0);
      await sends(share);
      await wait(1_000);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.summary?.fileList.filter((f) => /^guest/.test(f.name)).map((f) => f.verdict?.status)).toEqual([
        'complete',
        'complete',
        'complete',
      ]);
      expect(room.current.state.recordingError).toBeNull();
      expect(room.current.state.summary?.integrity.text).not.toContain('Gita');
    });

    it('names a guest whose audio file began to open only during the wait, although the camera’s came whole', async () => {
      // Removals that must fail this test: asking again at the end which files are opening, and telling the two files of a guest apart.
      const room = await running();
      const camera = channelOf('recording#g-0');
      await wait(0);
      holdBack(WAV);
      act(() => void room.current.endRecording());
      await wait(1_000);
      channelOf('recording-audio#g-0');
      await wait(0);
      await sends(camera);
      await wait(100);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.recordingError).toBe(NOT_IN_TIME);
    });

    it('says that a share was lost as well, in front of whose camera file is missing', async () => {
      const room = await running();
      holdBack(GUEST_FILE);
      channelOf('recording#g-0');
      channelOf('recording-screen#g-1');
      act(() => void room.current.endRecording());
      await wait(20_200);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.recordingError).toBe(`${LOST_SHARE} ${NOT_IN_TIME}`);
      expect(room.current.state.summary?.integrity.text.endsWith(`${LOST_SHARE} ${NOT_IN_TIME}`)).toBe(true);
    });

    it('does not call every file complete when only a share was lost', async () => {
      const room = await running();
      holdBack(/^guest-gita_screen_/);
      channelOf('recording-screen#g-1');
      act(() => void room.current.endRecording());
      await wait(20_200);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.recordingError).toBe(LOST_SHARE);
      expect(room.current.state.summary?.integrity).toMatchObject({ ok: false });
      expect(room.current.state.summary?.integrity.text).toContain(LOST_SHARE);
    });

    it('uses the name the guest has now', async () => {
      // Change that must fail this test: making guestNameForKey prefer the name the slot was bound with.
      const room = await running();
      holdBack(GUEST_FILE);
      channelOf('recording#g-0');
      await roomTells('Gita Rao');
      act(() => void room.current.endRecording());
      await wait(10_100);
      expect(room.current.state.recordingError).toBe(NOT_IN_TIME.replace('Gita', 'Gita Rao'));
    });

    it('leaves out what would turn the writing around in a guest’s name', async () => {
      const room = await running('Gi\u202Eta');
      holdBack(/^guest-/);
      channelOf('recording#g-0');
      act(() => void room.current.endRecording());
      await wait(10_100);
      expect(room.current.state.recordingError).toBe(NOT_IN_TIME.replace('Gita', 'Gi ta'));
    });

    it('goes on naming a guest whose name reads like the page’s own words', async () => {
      const room = await running('keep this recording');
      holdBack(/^guest-/);
      channelOf('recording#g-0');
      act(() => void room.current.endRecording());
      await wait(10_100);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.recordingError).toBe(NOT_IN_TIME.replace('Gita', 'keep this recording'));
    });

    it('keeps the sound that still came, with a header that declares it, and the last word is about that guest', async () => {
      // Change that must fail this test: making endHostRecording mend the header, or say whose file is missing, before the wait for the shared screens.
      const room = await running();
      const audioOpens = holdBack(/^guest-gita_[^_]+\.wav$/);
      holdBack(/^guest-gita_screen_/);
      const audio = channelOf('recording-audio#g-0');
      channelOf('recording-screen#g-1');
      act(() => void room.current.endRecording());
      await wait(12_000);
      expect(room.current.state.phase).toBe('finalizing');
      await act(async () => audioOpens());
      await wait(0);
      const head = wavHeader({ sampleRate: 48_000, channels: 1, bitDepth: 24 }, 0);
      const sound = new Uint8Array(300).fill(7).buffer;
      for (const [idx, offset, data] of [[0, 0, head], [1, head.byteLength, sound]] as const) {
        audio.deliver(JSON.stringify({ idx, offset, size: data.byteLength, ts: 1 }));
        audio.deliver(data);
        await wait(0);
      }
      await wait(8_200);
      expect(room.current.state.phase).toBe('done');
      const wav = [...folder.files].find(([name]) => /^guest-gita_.*\.wav$/.test(name))![1];
      expect(wav.closed).toBe(true);
      expect(wav.bytes).toHaveLength(head.byteLength + 300);
      expect(new DataView(wav.bytes.buffer).getUint32(head.byteLength - 4, true)).toBe(300);
      expect(room.current.state.recordingError).toBe(`${LOST_SHARE} ${NOT_IN_TIME}`);
    });

    it('waits 10 s in all for the side files, then keeps them in this tab', async () => {
      // Removal that must fail this test: the limit on writing the side files.
      const room = await running();
      holdBack(/./);
      act(() => void room.current.endRecording());
      await wait(9_900);
      expect(room.current.state.phase).toBe('finalizing');
      await wait(200);
      expect(room.current.state.phase).toBe('done');
      expect(room.current.state.sidecarFiles).toBeNull();
      expect(room.current.state.heldInTab).toBe(true);
      expect(room.current.state.syncReportUrl).toBe('blob:x');
    });
  });

  it.each([
    { file: 'camera', label: 'recording#g-0', bind: bindHostGuestChannel },
    { file: 'uncompressed audio', label: 'recording-audio#g-0', bind: bindHostAudioChannel },
  ])('gives it no note in the crash copy and no receiver when it opens after the files were closed ($file)', async ({ label, bind }) => {
    // Removal that must fail this test: making that check before the note is written.
    const opens = holdBack(GUEST_FILE);
    const channel = fakeChannel(label);
    const note = vi.fn();
    const journal = { notes: { files: [] }, note, file: () => ({ dead: false }) } as never;
    const h: RecordingHandles = { recordingId: 'rec-1', dir: folder.dir, journal };
    const bound = bind(channel, h, 'p-guest', undefined, 'Gita');
    await closeAllWriters(h);
    opens();
    await bound;
    expect([...folder.files.keys()]).toEqual([]);
    expect(note).not.toHaveBeenCalled();
    expect(h.receiver ?? h.wavReceiver).toBeUndefined();
    expect(channel.onmessage).toBeNull();
    expect(channel.readyState).toBe('open');
  });

  it.each([
    { file: 'camera', label: 'recording#g-0', bind: bindHostGuestChannel },
    { file: 'uncompressed audio', label: 'recording-audio#g-0', bind: bindHostAudioChannel },
  ])('opens no file, and leaves the channel open, when its channel comes after that ($file)', async ({ label, bind }) => {
    // Removal that must fail this test: the check at the head of the two bind functions.
    const channel = fakeChannel(label);
    const h: RecordingHandles = { recordingId: 'rec-1', dir: folder.dir, filesClosed: true };
    await bind(channel, h, 'p-guest', undefined, 'Gita');
    expect([...folder.files.keys()]).toEqual([]);
    expect(h.guestSlots).toBeUndefined();
    expect(channel.readyState).toBe('open');
  });
});

describe('a guest’s camera file that opens after another writer has saved one under its name', () => {
  it('leaves the saved one as it is', async () => {
    // Removals that must fail this test: dropping the stream instead of closing it, and asking whether the file is empty.
    const open = folder.dir.getFileHandle;
    const opens = holdBack(/^guest-gita_/);
    const h: RecordingHandles = { recordingId: 'rec-1', dir: folder.dir };
    const bound = bindHostGuestChannel(fakeChannel('recording#g-0'), h, 'p-guest', undefined, 'Gita');
    await closeAllWriters(h);
    const saved = new FileWriter();
    await saved.openIn({ getFileHandle: open }, 'guest-gita_rec-1.mp4');
    await saved.write(0, new Uint8Array(1000).fill(7));
    await saved.close();
    opens();
    await bound;
    expect(folder.files.get('guest-gita_rec-1.mp4')).toEqual({ bytes: new Uint8Array(1000).fill(7), closed: true });
  });
});

describe('what a guest’s file still reports about a take that is over', () => {
  // Removals that must fail these tests: the check in `fail` that its take is still the one on the page, and
  // handing `fail` to every channel of a guest.
  it.each([
    { file: 'camera', label: 'recording#g-0' },
    { file: 'uncompressed audio', label: 'recording-audio#g-0' },
    { file: 'shared screen', label: 'recording-screen#g-1' },
  ])('leaves the reason why a start failed, when its file is refused meanwhile ($file)', async ({ label }) => {
    const room = await hostWithFolder({ presenting: true, guest: true });
    const guestAnswers = holdBack(/^guest-gita_/);
    const screenAnswers = holdBack(SCREEN);
    Object.assign(folder.mode, { refuse: SCREEN, error: named('NotFoundError') });
    // The undo waits 5 s for the recorders.
    FakeMediaRecorder.answersStop = false;
    vi.useFakeTimers();
    act(() => void room.current.startRecording());
    await wait(100);
    channelOf(label);
    await act(async () => screenAnswers());
    await wait(100);
    expect(room.current.state.recordingError).toBe(GONE);

    Object.assign(folder.mode, { refuse: /^guest-gita_/, error: named('NoModificationAllowedError') });
    await act(async () => guestAnswers());
    await wait(100);
    expect(room.current.state.recordingError).toBe(GONE);
    await wait(20_000);
    expect(room.current.state.recordingError).toBe(GONE);
  });

  it.each([{ late: 'its file is refused' }, { late: 'a piece of it cannot be written' }])(
    'says nothing on the next take when $late only then',
    async ({ late }) => {
      const room = await hostWithFolder({ presenting: true, guest: true });
      await record(room);
      const refused = late === 'its file is refused';
      let fails: () => void = () => {};
      const failing = new Promise<never>((_, reject) => (fails = () => reject(named('NoModificationAllowedError'))));
      failing.catch(() => {});
      const open = folder.dir.getFileHandle;
      folder.dir.getFileHandle = async (name, o) => {
        if (!/^guest-gita_/.test(name)) return open(name, o);
        if (refused) return failing;
        return { ...(await open(name, o)), createWritable: async () => ({ write: () => failing, abort: async () => {}, close: async () => {} }) };
      };
      const channel = channelOf('recording#g-0');
      await act(flush);
      if (!refused) {
        const { frames } = await framesFor(new Uint8Array([1, 2, 3]));
        for (const frame of frames) channel.deliver(frame);
      }
      // The shared screen's file does not close: the save fails at once and waits for nobody.
      folder.mode.gone = true;
      await end(room);
      expect(room.current.state.phase).toBe('done');
      folder.mode.gone = false;
      await record(room);
      expect(room.current.state.phase).toBe('recording');
      expect(room.current.state.recordingError).toBeNull();

      await act(async () => {
        fails();
        await flush();
      });
      expect(room.current.state.recordingError).toBeNull();
      await end(room);
    }
  );
});

describe('a guest’s shared screen whose file is slow to open', () => {
  const GUEST_SCREEN = /^guest-gita_screen_/;
  const guestFile = () => [...folder.files].find(([name]) => GUEST_SCREEN.test(name))?.[1];
  const arrives = async (label: string) => {
    const channel = channelOf(label);
    await act(flush);
    return channel;
  };
  /** The guest sends `bytes` as a whole recording. */
  const sends = async (channel: ReturnType<typeof fakeChannel>, bytes: Uint8Array) => {
    const { frames, sha256 } = await framesFor(bytes);
    await act(async () => {
      for (const frame of frames) channel.deliver(frame);
      await flush();
      channel.deliver(JSON.stringify({ type: 'recording-finalized', recordingId: 'g', totalBytes: bytes.length, sha256 }));
      await flush();
    });
  };

  it('says on the page that its file was refused while the take runs', async () => {
    // Removal that must fail this test: the `.catch(fail)` behind bindHostScreenChannel.
    const room = await hostWithFolder({ guest: true });
    await record(room);
    Object.assign(folder.mode, { refuse: GUEST_SCREEN, error: named('NoModificationAllowedError') });
    await arrives('recording-screen#g-1');
    expect(room.current.state.recordingError).toBe('Recording failed: NoModificationAllowedError says no');
    expect(room.current.state.phase).toBe('recording');
  });

  it('keeps it when the page is gone before the host’s own screen file opens, and removes only the host’s files', async () => {
    // Removal that must fail this test: picking the host's files out of `screenWriters` in undoHostStart.
    const room = await hostWithFolder({ presenting: true, guest: true });
    const fileAnswers = await startThatWaits(room);
    await sends(await arrives('recording-screen#g-1'), new Uint8Array([1, 2, 3]));
    unmount();
    await fileAnswers();
    expect(guestFile()).toEqual({ bytes: new Uint8Array([1, 2, 3]), closed: true });
    expect([...folder.files.keys()].filter((n) => n.startsWith('host'))).toEqual([]);
  });

  it('drops and removes it, and takes no byte, when it opens after a failed start was undone', async () => {
    const room = await hostWithFolder({ presenting: true, guest: true });
    const guestOpens = holdBack(GUEST_SCREEN);
    Object.assign(folder.mode, { refuse: SCREEN, error: named('NotFoundError') });
    const fileAnswers = await startThatWaits(room);
    const channel = await arrives('recording-screen#g-1');
    await fileAnswers();
    expect(room.current.state.recordingError).toBe(GONE);

    await act(async () => {
      guestOpens();
      await flush();
    });
    await sends(channel, new Uint8Array([1, 2, 3]));
    expect(folder.closes.filter((n) => GUEST_SCREEN.test(n))).toHaveLength(0);
    expect(guestFile()).toBeUndefined();
    expect(room.current.state.recordingError).toBe(GONE);
  });

  it('drops and removes it, and takes no byte, when it opens after a save that failed has closed the files', async () => {
    const room = await hostWithFolder({ guest: true });
    await record(room);
    const guestOpens = holdBack(GUEST_SCREEN);
    const channel = await arrives('recording-screen#g-1');
    folder.mode.gone = true;
    await end(room);
    expect(room.current.state.phase).toBe('done');
    folder.mode.gone = false;

    await act(async () => {
      guestOpens();
      await flush();
    });
    await sends(channel, new Uint8Array([1, 2, 3]));
    expect(folder.closes.filter((n) => GUEST_SCREEN.test(n))).toHaveLength(0);
    expect(guestFile()).toBeUndefined();
  });

  it.each([{ closes: 'waits for the host’s word' }, { closes: 'closes its channel' }])(
    'saves it whole when all of it came before the file opened, after End & save, and the guest $closes',
    async ({ closes }) => {
      const room = await hostWithFolder({ guest: true });
      await record(room);
      const guestOpens = holdBack(GUEST_SCREEN);
      const channel = await arrives('recording-screen#g-1');
      let ended = Promise.resolve();
      await act(async () => {
        ended = room.current.endRecording();
        await flush();
      });
      await sends(channel, new Uint8Array([1, 2, 3]));
      if (closes === 'closes its channel') channel.close();
      expect(room.current.state.phase).toBe('finalizing');
      await act(async () => {
        guestOpens();
        await ended;
      });
      expect(guestFile()).toEqual({ bytes: new Uint8Array([1, 2, 3]), closed: true });
      expect(room.current.state.recordingError).toBeNull();
      expect(room.current.state.summary?.fileList.find((f) => f.kind === 'screen')?.verdict?.status).toBe('complete');
    }
  );
});

/** What the host reads about the problem on the page. */
const words = ({ current: { state } }: Room) =>
  problemWords({
    reason: state.recordingReason!,
    raw: state.recordingError!,
    role: state.role,
    recording: false,
    who: state.recordingWho,
    recordingFolder: state.recordingFolder,
    hostName: null,
    folderName: state.folderName,
    safeCopy: state.safeCopy,
  });
const PART_WAY = { title: 'Saving stopped part-way', text: 'Some files in Podcast may be incomplete.' };
/** Every recorder of the take that runs hands over one more piece. */
const morePieces = () =>
  act(async () => {
    for (const r of FakeMediaRecorder.all) if (r.state === 'recording') r.emit();
    await flush();
  });

describe('a save that failed', () => {
  beforeEach(async () => {
    // The uncompressed audio here is never fed. And only the take of the test is in this browser.
    Reflect.deleteProperty(globalThis, 'MediaStreamTrackProcessor');
    await storage.removeEntry(EARLIER_TAKE);
  });

  /** A take in which Gita's page has sent three bytes, and all of them. */
  async function takeWithGuest() {
    const room = await hostWithFolder({ guest: true });
    await record(room);
    const channel = channelOf('recording#g-0');
    await act(flush);
    const { frames, sha256 } = await framesFor(new Uint8Array([1, 2, 3]));
    await act(async () => {
      for (const frame of frames) channel.deliver(frame);
      await flush();
      channel.deliver(JSON.stringify({ type: 'recording-finalized', recordingId: 'g', totalBytes: 3, sha256 }));
      await flush();
    });
    return room;
  }
  async function failedSave() {
    const room = await takeWithGuest();
    folder.mode.gone = true;
    await end(room);
    folder.mode.gone = false;
    return room;
  }
  const save = (room: Room) => act(async () => void (await room.current.saveRecordingFromCall()));
  const OFFER = {
    take: 1,
    canResume: false,
    failed: 'NotFoundError: NotFoundError says no',
    lengthMs: expect.any(Number),
  };
  const nextTakeWorks = async (room: Room) => {
    await record(room);
    expect(room.current.state).toMatchObject({ phase: 'recording', take: 2, recordingError: null, resumeOffer: null });
    await end(room);
    expect(room.current.state.takes.map((t) => t.take)).toEqual([1, 2]);
  };

  it.each([
    {
      when: 'it failed after the crash copy was removed',
      set: async () => {},
      fails: () =>
        vi.mocked(URL.createObjectURL).mockImplementationOnce(() => {
          throw new Error('no room for a link');
        }),
    },
    {
      when: 'the crash copy had stopped',
      set: async () => {
        const open = storage.getDirectoryHandle.bind(storage);
        storage.getDirectoryHandle = async (name, o) => {
          const dir = await open(name, o);
          if (name.startsWith('openmeet-take-')) dir.getDirectoryHandle = () => Promise.reject(named('QuotaExceededError'));
          return dir;
        };
      },
      fails: () => (folder.mode.gone = true),
    },
    {
      when: 'the take had no crash copy',
      set: async () => void (navigator.storage.estimate = async () => ({ quota: 1, usage: 1 })),
      fails: () => (folder.mode.gone = true),
    },
  ])('promises nothing and leaves Record on when $when', async ({ set, fails }) => {
    await set();
    const room = await takeWithGuest();
    fails();
    await end(room);
    folder.mode.gone = false;
    expect(room.current.state).toMatchObject({ phase: 'done', recordingReason: 'save-failed', resumeOffer: null });
    expect(words(room)).toEqual(PART_WAY);
    await nextTakeWorks(room);
  });

  it('offers the take, and saves all of it when the host asks', async () => {
    const room = await failedSave();
    expect(room.current.state).toMatchObject({
      phase: 'done',
      recordingReason: 'save-failed',
      resumeOffer: OFFER,
      heldInTab: true,
      backupBlobUrl: 'blob:x',
    });

    // A folder prompt that is dismissed changes nothing.
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('AbortError'));
    await save(room);
    expect(room.current.state).toMatchObject({ resumeOffer: OFFER, recordingReason: 'save-failed', recoveryBusy: false });

    await save(room);
    expect(room.current.state).toMatchObject({
      phase: 'done',
      resumeOffer: null,
      recordingError: null,
      recordingReason: null,
      takeNotice: { take: 1, saved: 2, total: 2, missing: [], syncSaved: true },
      // All of it is in the folder, so the tab closes without a question.
      heldInTab: false,
    });
    const saved = (name: RegExp) => [...folder.files].find(([n]) => name.test(n))?.[1];
    expect(saved(/^guest-gita_/)).toMatchObject({ closed: true, bytes: new Uint8Array([1, 2, 3]) });
    // Its first piece and its last, from the host's own Backup.
    expect(saved(/^host-hana_[^_]+\.mp4$/)).toMatchObject({ closed: true, bytes: new Uint8Array(16) });
    expect((await findTakeJournals()).map((j) => j.dirName)).toEqual([OTHER_ROOM]);
    await nextTakeWorks(room);
  });

  it('names the folder that the take was saved into in the end, and only for that take', async () => {
    const room = await hostWithFolder();
    await record(room);
    await end(room);
    act(() => room.current.newTake());
    await record(room);
    folder.mode.gone = true;
    await end(room);
    folder.mode.gone = false;
    expect(room.current.state.takes.map((t) => t.folder)).toEqual(['Podcast', 'Podcast']);
    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce({ ...folder.dir, name: 'Show' } as never);
    await save(room);
    expect(room.current.state.takes).toMatchObject([{ take: 1, folder: 'Podcast' }, { take: 2, folder: 'Show', verdict: 'saved' }]);
  });

  it('goes on holding the sync file of an earlier take that no folder has', async () => {
    const room = await hostWithFolder();
    await record(room);
    Object.assign(folder.mode, { refuse: /^sync_/, error: named('NoModificationAllowedError') });
    await end(room);
    folder.mode.refuse = undefined;
    expect(room.current.state).toMatchObject({ sidecarFiles: null, heldInTab: true });
    act(() => room.current.newTake());
    await record(room);
    folder.mode.gone = true;
    await end(room);
    folder.mode.gone = false;
    await save(room);
    expect(room.current.state).toMatchObject({ resumeOffer: null, takeNotice: { take: 2, missing: [], syncSaved: true }, heldInTab: true });
  });

  it('goes on offering the take when the folder still takes nothing', async () => {
    const room = await failedSave();
    folder.mode.gone = true;
    await save(room);
    expect(room.current.state).toMatchObject({ resumeOffer: OFFER, recordingReason: 'save-failed' });
    expect(room.current.state.takeNotice).toMatchObject({ take: 1, missing: expect.arrayContaining([expect.stringMatching(/^guest-gita_/)]) });
  });

  it('rebuilds no file before the ones of the failed save have closed', async () => {
    // Removal that must fail this test: the wait for the files of the failed save. One that closes late lands on top of the rebuilt one.
    const room = await hostWithFolder({ presenting: true });
    await record(room);
    let closes = () => {};
    const closing = new Promise<void>((r) => (closes = r));
    const slow = vi.spyOn(FileWriter.prototype, 'close').mockImplementation(function (this: FileWriter) {
      return SCREEN.test(this.fileName) ? Promise.reject(named('NotFoundError')) : closing;
    });
    await end(room);
    expect(room.current.state.resumeOffer).toEqual(OFFER);
    slow.mockRestore();
    const opened = vi.spyOn(FileWriter.prototype, 'openIn');
    let saving = Promise.resolve();
    await act(async () => {
      saving = room.current.saveRecordingFromCall();
      await flush();
    });
    expect(opened).not.toHaveBeenCalled();
    await act(async () => {
      closes();
      await saving;
    });
    expect(opened).toHaveBeenCalled();
    expect(room.current.state.resumeOffer).toBeNull();
    opened.mockRestore();
  });

  it('is offered as it was after a reconnect, also when a guest’s channel arrives', async () => {
    const room = await failedSave();
    const { resumeOffer } = room.current.state;
    // An older take that could be resumed must not take its place.
    await leaveEarlierTakes();
    await roomTells(true);
    channelOf('recording#g-0');
    await act(flush);
    expect(room.current.state.resumeOffer).toEqual(OFFER);
    expect(room.current.state.resumeOffer).toEqual(resumeOffer);
    await save(room);
    expect([...folder.files.keys()].some((n) => n.includes('earlier'))).toBe(false);
  });

  it('is not offered again once it was left for later, and stays in this browser', async () => {
    const room = await failedSave();
    act(() => room.current.leaveRecordingForLater());
    expect(room.current.state).toMatchObject({ resumeOffer: null, recordingReason: 'save-failed' });
    expect(words(room)).toEqual(PART_WAY);

    await roomTells(true);
    await act(flush);
    expect(room.current.state.resumeOffer).toBeNull();
    // Its guest is not told that the take is over: it can still be saved.
    expect(signalSent.filter((m) => m.type === 'recording-stop')).toHaveLength(1);
    expect((await findTakeJournals()).some((j) => j.notes.room === ROOM)).toBe(true);
    await nextTakeWorks(room);
  });

  const OWN = /^host-hana_[^_]+\.mp4$/;
  const QUOTA = { files: OWN, error: named('QuotaExceededError') };
  const ownFile = () => [...folder.files].find(([n]) => OWN.test(n))?.[1];
  const ownBytesInReport = () => {
    const sync = [...folder.files].find(([n]) => n.startsWith('sync_'))![1];
    const { verification } = JSON.parse(new TextDecoder().decode(sync.bytes)) as { verification: { file: string; bytes: number }[] };
    return verification.find((v) => OWN.test(v.file))?.bytes;
  };
  const takeStored = async () => (await findTakeJournals()).find((j) => j.notes.room === ROOM);
  /** A take of the host alone, or one with Gita's three bytes. */
  async function takeWith(guest: boolean) {
    if (guest) return takeWithGuest();
    const room = await hostWithFolder();
    await record(room);
    await act(flush);
    return room;
  }

  describe.each([{ guest: false }, { guest: true }])('and the host’s own file (guest: $guest)', ({ guest }) => {
    const files = guest ? 2 : 1;
    const SAVED = { take: 1, saved: files, total: files, missing: [], syncSaved: true };

    it('is saved with every piece when browser storage filled up in the take as well', async () => {
      // Removal that must fail this test: handing the Backup's own Blob to saveRecoveredTake.
      const room = await takeWith(guest);
      folder.mode.refuseWrites = QUOTA;
      const copies = [...storage.entries].filter(([n]) => n.startsWith('openmeet-backup-host-') && n !== EARLIER_COPY);
      for (const [, dir] of copies) (dir as FakeDirectoryHandle).getFileHandle = () => Promise.reject(named('QuotaExceededError'));
      await morePieces();
      await morePieces();
      await end(room);
      const offer = room.current.state.resumeOffer;
      folder.mode.refuseWrites = undefined;
      await save(room);
      // The first, two more and the last.
      expect(ownFile()).toEqual({ closed: true, bytes: new Uint8Array(32) });
      expect(ownBytesInReport()).toBe(32);
      expect(offer).toEqual({ ...OFFER, failed: expect.any(String), tabOnly: true });
      expect(room.current.state).toMatchObject({ resumeOffer: null, recordingError: null, takeNotice: SAVED });
    });

    it('is saved from this tab when browser storage never opened for it', async () => {
      const open = storage.getDirectoryHandle.bind(storage);
      storage.getDirectoryHandle = (name, o) =>
        name.startsWith('openmeet-backup-') ? Promise.reject(named('QuotaExceededError')) : open(name, o);
      const room = await takeWith(guest);
      folder.mode.gone = true;
      await end(room);
      folder.mode.gone = false;
      const offer = room.current.state.resumeOffer;
      // No space at first: the only copy stays on offer.
      folder.mode.refuseWrites = QUOTA;
      await save(room);
      expect(room.current.state.resumeOffer).toEqual(offer);
      folder.mode.refuseWrites = undefined;
      await save(room);
      expect(offer).toMatchObject({ tabOnly: true });
      expect(ownFile()).toEqual({ closed: true, bytes: new Uint8Array(16) });
      expect(ownBytesInReport()).toBe(16);
      expect(room.current.state).toMatchObject({ resumeOffer: null, takeNotice: SAVED });
    });

    it('keeps the offer, the problem and the crash copy when the folder takes all but that file', async () => {
      // Removal that must fail this test: asking, in saveRecoveredTake, whether a host file could not be written.
      const room = await takeWith(guest);
      folder.mode.gone = true;
      await end(room);
      folder.mode.gone = false;
      folder.mode.refuseWrites = QUOTA;
      await save(room);
      expect([...folder.files].find(([n]) => n.startsWith('sync_'))?.[1].closed).toBe(true);
      expect(room.current.state).toMatchObject({ resumeOffer: OFFER, recordingReason: 'save-failed' });
      expect(room.current.state.takeNotice).toMatchObject({ missing: expect.arrayContaining([expect.stringMatching(/^host-hana_/)]), syncSaved: true });
      expect(await takeStored()).toBeDefined();

      folder.mode.refuseWrites = undefined;
      await save(room);
      expect(ownFile()).toEqual({ closed: true, bytes: new Uint8Array(16) });
      expect(ownBytesInReport()).toBe(16);
      expect(room.current.state).toMatchObject({ resumeOffer: null, recordingError: null, takeNotice: SAVED });
      expect(await takeStored()).toBeUndefined();
    });
  });

  it.each([{ full: false }, { full: true }])('of a host alone stays in this browser once it was left for later (storage full at the save: $full)', async ({ full }) => {
    // Removals that must fail this test: writing the notes as the save fails, and again as the take is left.
    const room = await takeWith(false);
    const [, dir] = [...storage.entries].find(([n]) => n.startsWith('openmeet-take-') && n !== OTHER_ROOM)! as [string, FakeDirectoryHandle];
    const open = dir.getFileHandle;
    if (full) dir.getFileHandle = () => Promise.reject(named('QuotaExceededError'));
    folder.mode.gone = true;
    await end(room);
    dir.getFileHandle = open;
    // A reload here finds it too, unless there was no space.
    if (!full) expect(await takeStored()).toBeDefined();
    await act(async () => {
      room.current.leaveRecordingForLater();
      await flush();
    });
    const left = await takeStored();
    expect(left?.notes.backups).toEqual([{ dir: expect.any(String), file: expect.stringMatching(OWN), kind: 'camera' }]);
    // Without the mark: the call may offer it after a reload.
    expect(left?.ended).toBe(false);
  });

  it('goes on naming its own folder when the host chooses another one afterwards', async () => {
    const room = await failedSave();
    act(() => room.current.leaveRecordingForLater());
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('NotAllowedError'));
    await act(async () => void (await room.current.chooseFolder()));
    expect(room.current.state.recordingFolder).toBeNull();
    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce({ ...folder.dir, name: 'Folder B' } as never);
    await act(async () => void (await room.current.chooseFolder()));
    expect(room.current.state.folderName).toBe('Folder B');
    expect(words(room)).toEqual(PART_WAY);
    await record(room);
    expect(room.current.state.recordingFolder).toBeNull();
    await end(room);
  });

  describe('and the host’s own shared screen', () => {
    const copiesOf = (kind: string) =>
      [...storage.entries].filter(([n]) => n.startsWith(`openmeet-backup-${kind}-`) && n !== EARLIER_COPY).map(([, dir]) => dir as FakeDirectoryHandle);
    /** The host's shared screens in the folder, in the order they were opened. */
    const screens = () => [...folder.files].filter(([n]) => SCREEN.test(n));
    const report = () => {
      const sync = [...folder.files].find(([n]) => n.startsWith('sync_'))![1];
      return JSON.parse(new TextDecoder().decode(sync.bytes)) as {
        verification: { file: string; bytes: number }[];
        screenSegments?: { file: string; offsetMs: number }[];
        hostParts?: unknown;
      };
    };
    const bytesInReport = () => screens().map(([n]) => report().verification.find((v) => v.file === n)?.bytes);

    it('is saved with every piece of every stretch when browser storage filled up in the take as well', async () => {
      // Removal that must fail this test: the screen's note, or handing its Backup's own Blob to saveRecoveredTake.
      const room = await hostWithFolder({ presenting: true });
      await record(room);
      await act(flush);
      folder.mode.refuseWrites = { files: SCREEN, error: named('QuotaExceededError') };
      for (const dir of copiesOf('screen')) dir.getFileHandle = () => Promise.reject(named('QuotaExceededError'));
      await morePieces();
      await morePieces();
      await present(room);
      // Two more stretches, for which browser storage opens nothing.
      const open = storage.getDirectoryHandle.bind(storage);
      storage.getDirectoryHandle = (name, o) =>
        name.startsWith('openmeet-backup-') ? Promise.reject(named('QuotaExceededError')) : open(name, o);
      await present(room);
      await act(flush);
      await morePieces();
      await present(room);
      await present(room);
      await act(flush);
      await end(room);
      storage.getDirectoryHandle = open;
      folder.mode.refuseWrites = undefined;
      expect(room.current.state.resumeOffer).toMatchObject({ take: 1, tabOnly: true });

      await save(room);
      expect(screens().map(([, f]) => [f.closed, f.bytes.length])).toEqual([[true, 32], [true, 24], [true, 16]]);
      expect(bytesInReport()).toEqual([32, 24, 16]);
      expect(ownFile()).toEqual({ closed: true, bytes: new Uint8Array(40) });
      expect(room.current.state).toMatchObject({
        resumeOffer: null,
        recordingError: null,
        takeNotice: { take: 1, saved: 4, total: 4, missing: [], syncSaved: true },
      });
    });

    it('is read from browser storage when that holds all of it', async () => {
      const room = await hostWithFolder({ presenting: true });
      await record(room);
      await act(flush);
      folder.mode.gone = true;
      await end(room);
      folder.mode.gone = false;
      expect(room.current.state.resumeOffer).toEqual(OFFER);
      await save(room);
      expect(ownFile()).toEqual({ closed: true, bytes: new Uint8Array(16) });
      expect(screens().map(([, f]) => [f.closed, f.bytes.length])).toEqual([[true, 16]]);
      expect(bytesInReport()).toEqual([16]);
      // A share that began later in the take is no sign of a resume.
      expect(report().screenSegments).toEqual([{ file: screens()[0]![0], offsetMs: expect.any(Number) }]);
      expect(report().hostParts).toBeUndefined();
      expect(room.current.state).toMatchObject({ resumeOffer: null, takeNotice: { saved: 2, total: 2, missing: [] } });
    });

    it('does not take the name of a stretch from before a reload, in another folder', async () => {
      const dir = `openmeet-backup-screen-1700000000003-${ROOM}`;
      const copy = await storage.getDirectoryHandle(dir, { create: true });
      (await copy.getFileHandle('000000.part', { create: true })).content = new Uint8Array(4);
      const room = await resumedTake([{ dir, file: 'host-hana_screen_earlier.mp4', kind: 'screen', offsetMs: 0 }]);
      await present(room);
      await act(flush);
      folder.mode.gone = true;
      await end(room);
      folder.mode.gone = false;
      await save(room);
      expect(screens().map(([n, f]) => [n, f.bytes.length])).toEqual([
        ['host-hana_screen_earlier_2.mp4', 16],
        ['host-hana_screen_earlier.mp4', 4],
      ]);
    });
  });

  /** The take an earlier page left in this browser, resumed; `prepare` runs before this page reads it. */
  async function resumedTake(backups: object[], prepare: () => void = () => {}) {
    await leaveEarlierTakes();
    const notes = { room: ROOM, recordingId: 'earlier', take: 1, hostStartMs: 1700000000000, files: [], backups, markers: [] };
    const take = await storage.getDirectoryHandle(EARLIER_TAKE);
    (await take.getFileHandle('take.json')).content = new TextEncoder().encode(JSON.stringify(notes));
    prepare();
    const room = await hostWithFolder();
    await vi.waitFor(async () => {
      await act(flush);
      expect(room.current.state.resumeOffer).toMatchObject({ take: 1 });
    });
    await act(async () => void (await room.current.resumeRecording()));
    expect(room.current.state.phase).toBe('recording');
    return room;
  }

  it('is saved with the part after a reload that only this tab holds, also when the crash copy is read again', async () => {
    // Removal that must fail this test: adding the notes that the copy read again lacks.
    const open = storage.getDirectoryHandle.bind(storage);
    const room = await resumedTake([], () => {
      const take = storage.entries.get(EARLIER_TAKE) as FakeDirectoryHandle;
      const part = (take.entries.get('guest_earlier.mp4') as FakeDirectoryHandle).entries.get('000000-0-1.part') as FakeFileHandle;
      vi.spyOn(part, 'getFile').mockRejectedValueOnce(named('NotReadableError'));
      storage.getDirectoryHandle = (name, o) =>
        name.startsWith('openmeet-backup-') ? Promise.reject(named('QuotaExceededError')) : open(name, o);
    });
    await act(flush);
    await morePieces();
    folder.mode.gone = true;
    await end(room);
    folder.mode.gone = false;
    expect(room.current.state.resumeOffer).toMatchObject({ take: 1, tabOnly: true });
    await save(room);
    expect(folder.files.get('host-hana_earlier_resumed.mp4')).toEqual({ closed: true, bytes: new Uint8Array(24) });
    expect(room.current.state).toMatchObject({ resumeOffer: null, takeNotice: { take: 1, saved: 2, total: 2, missing: [] } });
  });

  it.each([{ when: 'the crash copy had stopped' }, { when: 'the take had no crash copy' }])(
    'leaves the host’s own files on offer when Record is pressed and nothing else holds them: $when',
    async ({ when }) => {
      // Removal that must fail this test: keeping, over Record, what no offer can save.
      const { getDirectoryHandle } = storage;
      const { estimate } = navigator.storage;
      if (when.includes('stopped')) {
        const open = getDirectoryHandle.bind(storage);
        storage.getDirectoryHandle = async (name, o) => {
          if (name.startsWith('openmeet-backup-')) throw named('QuotaExceededError');
          const dir = await open(name, o);
          if (name.startsWith('openmeet-take-')) dir.getDirectoryHandle = () => Promise.reject(named('QuotaExceededError'));
          return dir;
        };
      } else {
        navigator.storage.estimate = async () => ({ quota: 1, usage: 1 });
        storage.getDirectoryHandle = () => Promise.reject(named('QuotaExceededError'));
      }
      let links = 0;
      vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:${++links}`);
      const room = await takeWithGuest();
      await present(room);
      await act(flush);
      folder.mode.gone = true;
      await end(room);
      folder.mode.gone = false;
      const { resumeOffer, backupBlobUrl, lastTakeBackups } = room.current.state;
      expect(resumeOffer).toBeNull();
      const screen = lastTakeBackups.find((f) => f.kind === 'screen')!.url;

      const expectOnOffer = () => {
        expect(room.current.state.earlierTakeBackups).toMatchObject([
          { url: backupBlobUrl, kind: 'camera', tabOnly: true },
          { url: screen, kind: 'screen', tabOnly: true },
        ]);
        for (const url of [backupBlobUrl, screen]) expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(url);
        expect(room.current.state.heldInTab).toBe(true);
      };
      act(() => room.current.newTake());
      expect(room.current.state.backupBlobUrl).toBeNull();
      expectOnOffer();
      // There is space again.
      Object.assign(storage, { getDirectoryHandle });
      Object.assign(navigator.storage, { estimate });
      await nextTakeWorks(room);
      expectOnOffer();

      // The lobby lists neither, and Rejoin would drop them.
      await act(async () => void (await room.current.leave()));
      const { container } = render(
        createElement(LeftScreen, { slug: ROOM, state: room.current.state, hostName: null, onDownload: () => {} })
      );
      expect(container).toHaveTextContent('Take 1 didn’t finish saving. Your recording is only in this tab.');
      expect(container).not.toHaveTextContent('the lobby lists');
      const inOrder = [...container.querySelectorAll('main a, main button')];
      expect(inOrder.slice(0, 2).map((el) => el.getAttribute('href'))).toEqual([backupBlobUrl, screen]);
      expect(inOrder[0]).toHaveClass('bg-primary');
    }
  );

  describe('with the host’s camera and screen only in this tab, and a crash copy', () => {
    async function failedInTab() {
      const { getDirectoryHandle } = storage;
      const open = getDirectoryHandle.bind(storage);
      storage.getDirectoryHandle = (name, o) =>
        name.startsWith('openmeet-backup-') ? Promise.reject(named('QuotaExceededError')) : open(name, o);
      let links = 0;
      vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:${++links}`);
      const room = await takeWithGuest();
      await present(room);
      await act(flush);
      folder.mode.gone = true;
      await end(room);
      folder.mode.gone = false;
      Object.assign(storage, { getDirectoryHandle });
      const { resumeOffer, backupBlobUrl, lastTakeBackups } = room.current.state;
      expect(resumeOffer).toMatchObject({ take: 1, tabOnly: true });
      return { room, camera: backupBlobUrl!, screen: lastTakeBackups.find((f) => f.kind === 'screen')!.url };
    }

    it('keeps both links on offer, over the next take as well, once it is left for later', async () => {
      const { room, camera, screen } = await failedInTab();
      const both = [
        { url: camera, kind: 'camera', tabOnly: true, notArrived: true },
        { url: screen, kind: 'screen', tabOnly: true, notArrived: true },
      ];
      act(() => room.current.leaveRecordingForLater());
      expect(room.current.state).toMatchObject({ resumeOffer: null, lastTakeBackups: both });
      const expectOnOffer = () => {
        expect(room.current.state.earlierTakeBackups).toMatchObject(both);
        for (const url of [camera, screen]) expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(url);
        // The tab asks before it closes.
        expect(room.current.state.heldInTab).toBe(true);
      };
      act(() => room.current.newTake());
      expectOnOffer();
      await nextTakeWorks(room);
      expectOnOffer();
    });

    it('keeps nothing of it after a save that succeeds', async () => {
      const { room, camera, screen } = await failedInTab();
      await save(room);
      expect(room.current.state).toMatchObject({ resumeOffer: null, takeNotice: { missing: [] }, heldInTab: false });
      // Nothing is left to leave for later.
      act(() => room.current.leaveRecordingForLater());
      act(() => room.current.newTake());
      expect(room.current.state).toMatchObject({ lastTakeBackups: [], earlierTakeBackups: [], heldInTab: false });
      for (const url of [camera, screen]) expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
      await nextTakeWorks(room);
    });
  });

  it.each(['DiskFullError', 'QuotaExceededError'])('notes a take whose save met a full disk (%s)', async (name) => {
    const room = await takeWithGuest();
    const full = vi.spyOn(FileWriter.prototype, 'close').mockRejectedValue(named(name));
    await end(room);
    full.mockRestore();
    expect(room.current.state.diskFullTakes).toEqual([1]);
  });
});

describe('a folder that takes no more while a take runs', () => {
  const OWN = /^host-hana_[^_]+(_take\d)?\.mp4$/;
  const ownCopies = () => stored().filter((n) => n.startsWith('openmeet-backup-host-') && n !== EARLIER_COPY);

  it('notes a full disk once, for the take it struck, and for the rest of the visit', async () => {
    const room = await hostWithFolder();
    await record(room);
    await end(room);
    expect(room.current.state.diskFullTakes).toEqual([]);

    await record(room);
    folder.mode.refuseWrites = { files: OWN, error: named('QuotaExceededError') };
    await morePieces();
    await morePieces();
    expect(room.current.state).toMatchObject({ phase: 'recording', recordingReason: 'disk-full', diskFullTakes: [2] });
    await end(room);
    expect(room.current.state).toMatchObject({ diskFullTakes: [2], reportTake: 1 });
    act(() => room.current.leaveRecordingForLater());

    folder.mode.refuseWrites = undefined;
    await record(room);
    expect(room.current.state).toMatchObject({ take: 3, diskFullTakes: [2] });
    await end(room);
  });

  it.each([
    { error: 'QuotaExceededError', reason: 'disk-full' },
    { error: 'NotFoundError', reason: 'folder-lost' },
  ])('keeps the host’s own spare copy after $reason, also when the save goes through', async ({ error, reason }) => {
    Reflect.deleteProperty(globalThis, 'MediaStreamTrackProcessor');
    const room = await hostWithFolder();
    await record(room);
    await act(flush);
    folder.mode.refuseWrites = { files: OWN, error: named(error) };
    await morePieces();
    expect(room.current.state.recordingReason).toBe(reason);
    const closes = vi.spyOn(FileWriter.prototype, 'close').mockResolvedValue(undefined);
    await end(room);
    closes.mockRestore();
    expect(room.current.state.summary).not.toBeNull();
    expect(ownCopies()).toHaveLength(1);
    expect(await isFinalized(ownCopies()[0]!)).toBe(false);
  });

  const CUT = 'Incomplete. The folder stopped taking this file during the take, so part of it is missing. This browser’s safety copy may have the rest.';

  it.each([
    { what: 'camera', files: OWN, kind: 'video', middle: true },
    { what: 'camera, at its last piece', files: OWN, kind: 'video', middle: false },
    { what: 'shared screen', files: SCREEN, kind: 'screen', middle: true },
  ])('says that the host’s own $what is cut when the folder refused one piece and took the next', async ({ files, kind, middle }) => {
    Reflect.deleteProperty(globalThis, 'MediaStreamTrackProcessor');
    const room = await hostWithFolder({ presenting: true });
    await record(room);
    await act(flush);
    folder.mode.refuseOne = { files, error: named('QuotaExceededError') };
    if (middle) {
      await morePieces();
      await morePieces();
    }
    await end(room);
    expect(folder.mode.refuseOne).toBeUndefined();

    const { summary, takes, heldInTab, sidecarFiles } = room.current.state;
    const wrong = summary!.fileList.filter((f) => f.verdict?.status !== 'complete');
    expect(wrong.map((f) => [files.test(f.name), f.kind, f.verdict])).toEqual([[true, kind, { status: 'incomplete', text: CUT }]]);
    expect(summary!.fileList).toHaveLength(2);
    expect(takes).toMatchObject([{ verdict: 'attention', trouble: [{ own: true, kind }] }]);
    const sync = JSON.parse(new TextDecoder().decode(folder.files.get(sidecarFiles!.sync)!.bytes));
    expect(sync.verification.map((v: { status: string }) => v.status).sort()).toEqual(['complete', 'incomplete']);
    // What the words point to is still there.
    expect(heldInTab).toBe(true);
    expect(await isFinalized(ownCopies()[0]!)).toBe(false);
  });

  it('stops only the file it refused: the guest’s goes on growing', async () => {
    Reflect.deleteProperty(globalThis, 'MediaStreamTrackProcessor');
    const room = await hostWithFolder({ guest: true });
    await record(room);
    const channel = channelOf('recording#g-0');
    await act(flush);
    const sendsPiece = async (idx: number) => {
      await act(async () => {
        channel.deliver(JSON.stringify({ idx, offset: idx * 3, size: 3, ts: 1 }));
        channel.deliver(new Uint8Array([1, 2, 3]).buffer);
        await flush();
      });
    };
    const rows = () => room.current.readTrackHealth().map((r) => [r.key, r.bytes, r.stopped]);
    await sendsPiece(0);
    folder.mode.refuseWrites = { files: OWN, error: named('QuotaExceededError') };
    await morePieces();
    expect(rows()).toEqual([
      ['own:camera', 8, true],
      ['g0:mp4', 3, undefined],
    ]);
    await sendsPiece(1);
    expect(rows()[1]).toEqual(['g0:mp4', 6, undefined]);
    expect(folder.closes).toEqual([]);
    expect(room.current.state.phase).toBe('recording');
    channel.deliver(JSON.stringify({ type: 'recording-finalized', recordingId: 'g', totalBytes: 6, sha256: 'x' }));
    await end(room);
  });
});

describe('whether this browser holds a whole copy of the take', () => {
  const SECOND = 1000;
  async function running(presenting: boolean) {
    const room = await hostWithFolder({ presenting });
    Reflect.deleteProperty(globalThis, 'MediaStreamTrackProcessor');
    vi.useFakeTimers();
    act(() => void room.current.startRecording());
    await wait(100);
    expect(room.current.state.phase).toBe('recording');
    return room;
  }

  it('says no until the first piece is written, then yes, also after the take, and no when the next one starts', async () => {
    let writes = () => {};
    const written = new Promise<void>((r) => (writes = r));
    const real = FakeFileHandle.prototype.createWritable;
    const slow = vi.spyOn(FakeFileHandle.prototype, 'createWritable').mockImplementation(async function (this: FakeFileHandle) {
      await written;
      return real.call(this);
    });
    const room = await running(false);
    await wait(3 * SECOND);
    expect(room.current.state.safeCopy).toBe(false);
    await act(async () => writes());
    await wait(SECOND);
    expect(room.current.state.safeCopy).toBe(true);

    act(() => void room.current.endRecording());
    await wait(SECOND);
    expect(room.current.state).toMatchObject({ phase: 'done', safeCopy: true });
    slow.mockImplementation(() => new Promise(() => {}));
    act(() => void room.current.startRecording());
    await wait(100);
    slow.mockRestore();
    expect(room.current.state).toMatchObject({ phase: 'recording', safeCopy: false });
  });

  it('says no once the copy of one shared screen stays in memory', async () => {
    const room = await running(true);
    await wait(SECOND);
    expect(room.current.state.safeCopy).toBe(true);
    const screen = [...storage.entries].find(([name]) => name.startsWith('openmeet-backup-screen-'))![1];
    (screen as FakeDirectoryHandle).getFileHandle = () => Promise.reject(named('QuotaExceededError'));
    act(() => FakeMediaRecorder.all.at(-1)!.emit());
    await wait(SECOND);
    expect(room.current.state.safeCopy).toBe(false);
  });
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

describe('startScreenRecording on its own', () => {
  it('rejects with the reason the recorder was refused for, not with the one its spare copy met', async () => {
    FakeMediaRecorder.allowed = 0;
    const stop = vi.spyOn(BackupRecorder.prototype, 'stop').mockRejectedValue(new Error('storage'));
    const screen = new FakeStream([track('video')]) as unknown as MediaStream;
    try {
      await expect(startScreenRecording({ recordingId: 'rec-1', dir: folder.dir }, screen, 'host', null)).rejects.toThrow(
        'NotSupportedError says no'
      );
    } finally {
      stop.mockRestore();
    }
    expect(openFiles()).toEqual([]);
  });

  it('ends without an error when the share has ended and its empty file cannot be removed', async () => {
    // Removal that must fail this test: the `.catch` behind `writer.discard`.
    const remove = vi.spyOn(folder.dir, 'removeEntry').mockRejectedValue(named('NoModificationAllowedError'));
    const shared = track('video');
    const screen = new FakeStream([shared]) as unknown as MediaStream;
    const started = startScreenRecording({ recordingId: 'rec-1', dir: folder.dir }, screen, 'host', null);
    shared.stop();
    await expect(started).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

describe('undoHostStart', () => {
  it('finishes within RECORDER_STOP_TIMEOUT_MS when journal.finish never settles', async () => {
    vi.useFakeTimers();
    try {
      const h: RecordingHandles = {
        recordingId: 'rec-1',
        journal: {
          notes: { recordingId: 'rec-1', files: [] },
          finish: () => new Promise<void>(() => {}),
        } as unknown as NonNullable<RecordingHandles['journal']>,
      };
      let done = false;
      const undoing = undoHostStart(h).then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(RECORDER_STOP_TIMEOUT_MS - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await undoing;
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('late folder picks and per-take folder names', () => {
  const folderNamed = (name: string) => {
    const base = folderThatRefuses();
    return { ...base, dir: { ...base.dir, name } };
  };

  it('starts the take in a folder whose picker resolved during the countdown', async () => {
    folder.dir.name = 'Recordings';
    const room = await hostWithFolder();
    let pick!: (d: unknown) => void;
    vi.mocked(pickRecordingDirectory).mockReturnValueOnce(new Promise((r) => (pick = r)) as never);
    const picking = room.current.chooseFolder();

    vi.useFakeTimers();
    try {
      let counting!: Promise<void>;
      await act(async () => {
        counting = room.current.recordWithCountdown();
      });
      const next = folderNamed('Folder B');
      await act(async () => {
        pick(next.dir);
        await picking;
      });
      expect(room.current.state.folderName).toBe('Folder B');
      expect(room.current.state.recordingError).toBeNull();
      await wait(3000);
      await act(async () => {
        await counting;
      });
      expect(room.current.state.phase).toBe('recording');
      expect(room.current.state.folderName).toBe('Folder B');
      expect(room.current.state.recordingError).toBeNull();
      expect(next.files.size).toBeGreaterThan(0);
      expect(folder.files.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the take’s folder and tells the host when a picker resolves while a take starts or runs', async () => {
    folder.dir.name = 'Recordings';
    const room = await hostWithFolder({ presenting: true });
    let pick!: (d: unknown) => void;
    vi.mocked(pickRecordingDirectory).mockReturnValueOnce(new Promise((r) => (pick = r)) as never);
    const picking = room.current.chooseFolder();

    const finishStart = await startThatWaits(room);
    await act(async () => {
      pick(folderNamed('Folder B').dir);
      await picking;
    });
    await finishStart();
    expect(room.current.state.folderName).toBe('Recordings');
    expect(room.current.state.recordingError).toBe(
      'This take had already started, so it is saved in Recordings. Choose the new folder again after the take.'
    );
    // Said in the same place, and no refusal of a folder.
    expect(room.current.state.folderRefused).toBe(false);

    // Also during a running take.
    await end(room);
    vi.mocked(pickRecordingDirectory).mockReturnValueOnce(new Promise((r) => (pick = r)) as never);
    const pickingInTake = room.current.chooseFolder();
    await record(room);
    expect(room.current.state.phase).toBe('recording');
    await act(async () => {
      pick(folderNamed('Folder C').dir);
      await pickingInTake;
    });
    expect(room.current.state.folderName).toBe('Recordings');
    expect(room.current.state.recordingError).toBe(
      'This take had already started, so it is saved in Recordings. Choose the new folder again after the take.'
    );
  });

  it('records each finished take’s folder and keeps it when the host changes folders later', async () => {
    folder.dir.name = 'Recordings';
    const room = await hostWithFolder();
    await record(room);
    await end(room);
    expect(room.current.state.takes[0]?.folder).toBe('Recordings');

    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce(folderNamed('Folder B').dir as never);
    await act(async () => {
      await room.current.chooseFolder();
    });
    expect(room.current.state.folderName).toBe('Folder B');
    expect(room.current.state.takes[0]?.folder).toBe('Recordings');
  });

  it('names the take’s folder when saving throws, leaving earlier takes untouched', async () => {
    folder.dir.name = 'Recordings';
    const room = await hostWithFolder();
    await record(room);
    await end(room);
    expect(room.current.state.takes[0]?.folder).toBe('Recordings');

    await record(room);
    folder.mode.gone = true;
    await end(room);
    expect(room.current.state.recordingError).toContain('Some files in Recordings may be incomplete.');
    expect(room.current.state.takes[0]?.folder).toBe('Recordings');
  });

  it('ends a good take with heldInTab false and finalized backup after a late folder pick', async () => {
    // The uncompressed audio here is never fed, and an empty file also keeps the spare copies.
    Reflect.deleteProperty(globalThis, 'MediaStreamTrackProcessor');
    folder.dir.name = 'Recordings';
    const room = await hostWithFolder();
    let pick!: (d: unknown) => void;
    vi.mocked(pickRecordingDirectory).mockReturnValueOnce(new Promise((r) => (pick = r)) as never);
    const picking = room.current.chooseFolder();

    await record(room);
    expect(room.current.state.phase).toBe('recording');
    await act(async () => {
      pick(folderNamed('Folder B').dir);
      await picking;
    });
    expect(room.current.state.recordingError).toBe(
      'This take had already started, so it is saved in Recordings. Choose the new folder again after the take.'
    );
    await end(room);
    expect(room.current.state.phase).toBe('done');
    expect(room.current.state.heldInTab).toBe(false);
    const own = stored().filter((n) => n.startsWith('openmeet-backup-host-') && n !== EARLIER_COPY);
    expect(own).not.toEqual([]);
    expect(await Promise.all(own.map((n) => isFinalized(n)))).toEqual(own.map(() => true));
  });

  it('restores the alert a refused pick replaced once a good pick clears it', async () => {
    folder.dir.name = 'Recordings';
    const room = await hostWithFolder();
    await record(room);
    folder.mode.gone = true;
    await end(room);
    const saveWarning = room.current.state.recordingError;
    expect(saveWarning).toContain('Some files in Recordings may be incomplete.');

    // Two refused picks in a row keep the first replaced alert.
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('NotAllowedError'));
    await act(async () => {
      await room.current.chooseFolder();
    });
    expect(room.current.state.recordingError).toBe(
      'Permission to write to that folder was denied. Still using Recordings.'
    );
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('NotFoundError'));
    await act(async () => {
      await room.current.chooseFolder();
    });
    expect(room.current.state.recordingError).toBe(
      'That folder is not there any more. Still using Recordings.'
    );

    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce(folderNamed('Folder B').dir as never);
    await act(async () => {
      await room.current.chooseFolder();
    });
    expect(room.current.state.folderName).toBe('Folder B');
    expect(room.current.state.recordingError).toBe(saveWarning);

    // A take starting clears recordingError; a later good pick must not bring the old alert back.
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('NotAllowedError'));
    await act(async () => {
      await room.current.chooseFolder();
    });
    folder.mode.gone = false;
    await record(room);
    expect(room.current.state.recordingError).toBeNull();
    await end(room);
    expect(room.current.state.recordingError).toBeNull();
    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce(folderNamed('Folder C').dir as never);
    await act(async () => {
      await room.current.chooseFolder();
    });
    expect(room.current.state.folderName).toBe('Folder C');
    expect(room.current.state.recordingError).toBeNull();
  });

  it('says that a folder was refused until a good pick, also of the same folder, or the next join', async () => {
    const { result: room, unmount: gone } = renderHook(() => useRoom(ROOM));
    unmount = gone;
    const refused = () => room.current.state.folderRefused;
    const pick = () => act(async () => void (await room.current.chooseFolder()));
    const refuse = (name: string) => {
      vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named(name));
      return pick();
    };
    expect(refused()).toBe(false);
    await refuse('AbortError');
    expect(refused()).toBe(false);
    await refuse('NotAllowedError');
    expect(refused()).toBe(true);
    await refuse('AbortError');
    expect(refused()).toBe(true);
    await pick();
    expect(refused()).toBe(false);

    await refuse('NotAllowedError');
    expect(refused()).toBe(true);
    // The same folder, so its name on screen does not change.
    await pick();
    expect(room.current.state.folderName).toBe('Podcast');
    expect(refused()).toBe(false);

    await refuse('NotAllowedError');
    // Its own pick of a folder would clear it as well.
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('AbortError'));
    await joinAsHost(room);
    expect(refused()).toBe(false);
  });

  it('keeps the take’s folder and tells the host when a picker resolves while the host’s own file opens', async () => {
    folder.dir.name = 'Recordings';
    const room = await hostWithFolder();
    const other = folderNamed('Folder B');
    let pick!: (d: unknown) => void;
    vi.mocked(pickRecordingDirectory).mockReturnValueOnce(new Promise((r) => (pick = r)) as never);
    const picking = room.current.chooseFolder();

    const fileAnswers = holdBack(/^host.*mp4$/);
    let started = Promise.resolve();
    await act(async () => {
      started = room.current.startRecording();
      await flush();
    });
    await act(async () => {
      pick(other.dir);
      await picking;
    });
    expect(room.current.state.folderName).toBe('Folder B');
    await act(async () => {
      fileAnswers();
      await started;
    });
    expect(room.current.state.folderName).toBe('Recordings');
    expect(room.current.state.recordingError).toBe(
      'This take had already started, so it is saved in Recordings. Choose the new folder again after the take.'
    );
    expect(other.files.size).toBe(0);
  });
});
