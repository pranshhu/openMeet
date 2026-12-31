// A guest's shared screen from the recorder on the guest's page to the file in
// the host's folder. Real here: both ends of the recording controller, the
// senders, the receivers, the backups and the crash copy. Faked: the browser's
// recorder, its storage, the folder, and a channel that delays and closes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  bindHostGuestChannel,
  bindHostScreenChannel,
  collectFileChecks,
  collectScreenSegments,
  deferGuestStreams,
  endGuestRecording,
  endHostRecording,
  rebindGuestRecordingWhenConnected,
  startGuestRecording,
  startHostRecording,
  startScreenRecording,
  stopScreenRecording,
  undoHostStart,
  type RecordingHandles,
} from '@/hooks/recording-controller';
import { problemOf, recordingErrorMessage } from '@/hooks/useRoom';
import { CHUNK_TIMESLICE_MS } from '@openmeet/protocol';
import { fakeFolder } from './backup-fakes';
import { FakeDirectoryHandle, FakeFileHandle } from './fake-opfs';

const ROOM = 'abc-defg-hij';
/** One way over the connection. */
const DELAY = 40;
const NOT_IN_TIME =
  'A screen share was not saved here: the folder did not open its file in time. The sharer may still have it in their own backup.';
const NOT_ARRIVED =
  'A screen share was not saved here: it did not arrive in time. The sharer may still have it in their own backup.';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One end of a channel: what it sends arrives `DELAY` later, and closing it closes the other end after that. */
class End extends EventTarget {
  readyState = 'connecting';
  binaryType = '';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onbufferedamountlow: (() => void) | null = null;
  other!: End;
  bytesPerMs = Infinity;
  sent: unknown[] = [];
  private freeAt = 0;
  constructor(readonly label: string) {
    super();
  }
  send(data: string | ArrayBuffer) {
    if (this.readyState !== 'open') throw new Error('the channel is not open');
    this.sent.push(typeof data === 'string' ? JSON.parse(data).type : 'piece');
    const size = typeof data === 'string' ? data.length : data.byteLength;
    this.bufferedAmount += size;
    this.freeAt = Math.max(Date.now(), this.freeAt) + size / this.bytesPerMs;
    const out = this.freeAt - Date.now();
    // As in a browser: what a closed channel still held is never sent, and stays counted.
    setTimeout(() => {
      if (this.readyState !== 'closed') this.bufferedAmount -= size;
    }, out);
    setTimeout(() => {
      if (this.other.readyState === 'open') this.other.onmessage?.({ data });
    }, out + DELAY);
  }
  close() {
    if (this.readyState === 'closing' || this.readyState === 'closed') return;
    this.readyState = 'closing';
    setTimeout(() => this.drop(), Math.max(0, this.freeAt - Date.now()) + DELAY);
  }
  /** Both ends are gone, as when the connection is. */
  drop() {
    for (const end of [this, this.other]) {
      if (end.readyState === 'closed') continue;
      end.readyState = 'closed';
      end.dispatchEvent(new Event('close'));
    }
  }
}

/** The bytes every recorder made, by its stream. */
let made = new Map<object, number[]>();
let recorders: FakeMediaRecorder[] = [];
class FakeMediaRecorder {
  static isTypeSupported = () => true;
  static stopTakes = 10;
  state = 'inactive';
  ondataavailable: ((ev: unknown) => void) | null = null;
  onstop: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(readonly stream: ReturnType<typeof picture>) {
    recorders.push(this);
  }
  private emit() {
    const all = made.get(this.stream) ?? [];
    made.set(this.stream, all);
    const bytes = Uint8Array.from({ length: this.stream.pieceBytes }, (_, i) => (all.length + i) % 251);
    for (const byte of bytes) all.push(byte);
    this.ondataavailable?.({ data: { size: bytes.length, arrayBuffer: async () => bytes.buffer } });
  }
  start(ms: number) {
    this.state = 'recording';
    this.timer = setInterval(() => this.emit(), ms);
  }
  stop() {
    this.state = 'inactive';
    clearInterval(this.timer);
    setTimeout(() => {
      this.emit();
      queueMicrotask(() => this.onstop?.());
    }, FakeMediaRecorder.stopTakes);
  }
}

/** A stream with one picture, whose recorder makes pieces of `pieceBytes`. */
function picture(pieceBytes = 5000) {
  const track = Object.assign(new EventTarget(), {
    kind: 'video',
    readyState: 'live',
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
  });
  return { pieceBytes, track, getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] };
}
type Picture = ReturnType<typeof picture>;
const asStream = (p: Picture) => p as unknown as MediaStream;
const NO_MEDIA = { getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream;

interface Setup {
  /** How long the host's folder takes over a guest's screen file; a list gives one file's time each. */
  opens: number | number[];
  refuses?: boolean;
  camera?: boolean;
  crashCopy?: boolean;
  bytesPerMs?: number;
  cameraBytesPerMs?: number;
  cameraPieceBytes?: number;
}

async function call({
  opens,
  refuses,
  camera,
  crashCopy = false,
  bytesPerMs,
  cameraBytesPerMs,
  cameraPieceBytes = 500,
}: Setup) {
  const folder = fakeFolder();
  const open = folder.getFileHandle.bind(folder);
  const times = Array.isArray(opens) ? [...opens] : null;
  folder.getFileHandle = async (name, o) => {
    if (/screen/.test(name)) {
      await sleep(times ? times.shift()! : (opens as number));
      if (refuses) throw Object.assign(new Error('refused'), { name: 'NoModificationAllowedError' });
    }
    return open(name, o);
  };
  /** What the host and the guest are told. */
  const told: Error[] = [];
  const guestTold: Error[] = [];
  const h = await startHostRecording({
    recordingId: 'take-1',
    localStream: NO_MEDIA,
    dir: folder,
    room: ROOM,
    journal: crashCopy,
  });
  expect(Boolean(h.journal)).toBe(crashCopy);

  const page = { listens: true };
  const hostEnds: End[] = [];
  const guestEnds: End[] = [];
  const connect = (label: string, arrives: (channel: RTCDataChannel) => Promise<void>, rate = bytesPerMs) => {
    const guest = new End(label);
    const host = new End(label);
    guest.other = host;
    host.other = guest;
    guest.bytesPerMs = rate ?? Infinity;
    setTimeout(() => {
      host.readyState = 'open';
      hostEnds.push(host);
      if (page.listens) arrives(host as never).catch((e) => told.push(e));
    }, DELAY);
    setTimeout(() => {
      if (guest.readyState !== 'connecting') return;
      guest.readyState = 'open';
      guest.dispatchEvent(new Event('open'));
    }, 2 * DELAY);
    guestEnds.push(guest);
    return guest as unknown as RTCDataChannel;
  };
  const peer = {
    whenConnected: async () => {},
    createRecordingScreenChannel: (key?: string) =>
      connect(`recording-screen-1${key ? `#${key}` : ''}`, (c) =>
        bindHostScreenChannel(c, h, (e) => told.push(e as Error), 'p-guest', 'Gwen')
      ),
  };

  let g: RecordingHandles = { recordingId: 'g-1', room: ROOM };
  if (camera) {
    const channel = connect(
      'recording#g-1',
      (c) => bindHostGuestChannel(c, h, 'p-guest', (e) => told.push(e as Error), 'Gwen'),
      cameraBytesPerMs
    );
    await sleep(3 * DELAY);
    g = startGuestRecording({ recordingId: 'g-1', localStream: asStream(picture(cameraPieceBytes)), channel, room: ROOM });
    await sleep(700);
  }

  const share = (p = picture()) =>
    startScreenRecording(g, asStream(p), 'guest', peer, (e) => guestTold.push(e as Error)).then(() => p);
  /** The guest's page waits for the host's word on no stretch any more; one that still runs keeps its channel. */
  const settled = async () => {
    const waits = (e: End) => e.label.startsWith('recording-screen') && (e as unknown) !== g.screenChannel;
    while (guestEnds.some((e) => waits(e) && e.readyState !== 'closed')) await sleep(20);
    // The guest's page looks every 100 ms, so it can decide that much after the last channel closed.
    await sleep(150);
  };
  /** End & save on the host's page; the guest hears of it one way later. */
  const end = async (heardAfter = DELAY) => {
    const at = Date.now();
    h.ending = true;
    const took = { host: 0, guest: 0 };
    await Promise.all([
      endHostRecording(h).then(() => (took.host = Date.now() - at)),
      sleep(heardAfter)
        .then(() => {
          g.ending = true;
          return endGuestRecording(g);
        })
        .then(() => (took.guest = Date.now() - at)),
    ]);
    await settled();
    return took;
  };
  const files = () => [...folder.files].filter(([name]) => /screen/.test(name));
  /** Exactly one file of what `p` recorded, closed, and complete in the report. */
  const expectWhole = async (p: Picture) => {
    const all = made.get(p)!;
    const same = files().filter(([, f]) => f.bytes.length === all.length && f.bytes.every((b, i) => b === all[i]));
    expect(same).toHaveLength(1);
    const [[name, file]] = same as [(typeof same)[number]];
    expect(file.closed).toBe(true);
    const received = (await collectFileChecks(h)).get(name)?.received;
    expect(received).toMatchObject({ finalized: true, abandoned: false });
    expect(received?.sha256Sent).toBe(received?.sha256Written);
    expect(collectScreenSegments(h).find((s) => s.file === name)?.endedEarly).toBeUndefined();
  };
  /** The connection is rebuilt in the middle of the share. */
  const reconnect = (p: Picture) => {
    guestEnds.at(-1)!.drop();
    return rebindGuestRecordingWhenConnected(peer as never, { current: g }, asStream(p));
  };
  return { h, g, folder, page, peer, hostEnds, guestEnds, told, guestTold, share, settled, end, files, expectWhole, reconnect };
}

/** A host that reloaded: it closes the channel of a share that nothing reads. */
describe('a share whose channel the host closed', () => {
  it(
    'is reported once, records on, and is whole in a new file when the connection is rebuilt later',
    plays(async () => {
      const x = await call({ opens: 2 });
      Object.assign(x.peer, { rawConnection: { sctp: { state: 'connected' } } });
      x.page.listens = false;
      const p = await x.share();
      await sleep(2 * CHUNK_TIMESLICE_MS);
      const recorder = recorders.at(-1)!;
      x.hostEnds.at(-1)!.close();
      await sleep(3 * CHUNK_TIMESLICE_MS);
      expect(x.guestTold.map((e) => e.name)).toEqual(['ShareTurnedAwayError']);
      expect(recorder.state).toBe('recording');
      expect(x.guestEnds).toHaveLength(1);

      x.page.listens = true;
      await x.reconnect(p);
      await sleep(CHUNK_TIMESLICE_MS);
      await x.end();
      await x.expectWhole(p);
      expect(x.guestTold).toHaveLength(1);
      expect(x.told).toEqual([]);
    })
  );
});

/** A share made by hand on a channel of its own: `say` puts one message on the host's end, `got` has what the host answered. */
function byHand(x: Awaited<ReturnType<typeof call>>, label = 'recording-screen-1#by-hand') {
  const channel = Object.assign(new End(label), { readyState: 'open', other: new End('') });
  const got: { type: string; uptoIdx?: number; lastIdx?: number }[] = [];
  channel.send = (data) => void got.push(JSON.parse(data as string));
  bindHostScreenChannel(channel as never, x.h, (e) => x.told.push(e as Error), 'p-other', 'Olga').catch((e) => x.told.push(e));
  const say = (data: string | ArrayBuffer) => channel.onmessage?.({ data });
  const piece = (idx: number) => {
    say(JSON.stringify({ idx, offset: idx * 100, size: 100, ts: 0 }));
    say(new ArrayBuffer(100));
  };
  const finish = (lastIdx?: number) =>
    say(JSON.stringify({ type: 'recording-finalized', recordingId: 'g-2', totalBytes: 0, sha256: '', lastIdx }));
  const confirmed = () => got.filter((m) => m.type === 'ack').at(-1)?.uptoIdx;
  return { channel, got, say, piece, finish, confirmed };
}

/** Run a scenario on a fake clock, to its end. */
async function played(scenario: () => Promise<void>) {
  let over = false;
  const run = scenario().finally(() => (over = true));
  run.catch(() => {});
  for (let ms = 0; ms < 400_000 && !over; ms += 5) await vi.advanceTimersByTimeAsync(5);
  expect(over).toBe(true);
  await run;
}
const plays = (scenario: () => Promise<void>) => () => played(scenario);

beforeEach(() => {
  made = new Map();
  recorders = [];
  FakeMediaRecorder.stopTakes = 10;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  const storage = new FakeDirectoryHandle();
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => storage } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'storage');
});

describe.each([{ crashCopy: false }, { crashCopy: true }])('a guest presents as the host ends the take (crash copy: $crashCopy)', ({ crashCopy }) => {
  it.each([
    { camera: false, opens: 2 },
    { camera: false, opens: 60 },
    { camera: false, opens: 100 },
    { camera: false, opens: 400 },
    { camera: false, opens: 2000 },
    { camera: true, opens: 2 },
    { camera: true, opens: 60 },
    { camera: true, opens: 100 },
    { camera: true, opens: 400 },
    { camera: true, opens: 2000 },
  ])('saves the share whole, and the guest knows it (camera: $camera, its file opens in $opens ms)', ({ camera, opens }) =>
    played(async () => {
      const x = await call({ camera, opens, crashCopy });
      const share = x.share();
      await sleep(DELAY + 20);
      await x.end();
      await x.expectWhole(await share);
      expect(x.g.screenUnsent?.size).toBe(0);
      expect(x.told).toEqual([]);
    })
  );

  it.each([{ opens: 2 }, { opens: 400 }, { opens: 2000 }])(
    'the guest knows at once that the host has nothing when the file is refused after $opens ms',
    ({ opens }) =>
      played(async () => {
        const x = await call({ camera: true, opens, refuses: true, crashCopy });
        const share = x.share();
        await sleep(DELAY + 20);
        const took = await x.end();
        await share;
        expect(x.g.screenUnsent?.size).toBe(1);
        expect(x.g.screenBackups).toHaveLength(1);
        expect(took.guest).toBeLessThan(opens + 1000);
        expect(x.files()).toEqual([]);
      })
  );

  it.each([
    { opens: 2, stopTakes: 300 },
    { opens: 400, stopTakes: 10 },
    { opens: 400, stopTakes: 300 },
  ])('saves two shares whole when the second starts while the first still waits (opens in $opens ms, last piece after $stopTakes ms)', ({ opens, stopTakes }) =>
    played(async () => {
      const x = await call({ opens, crashCopy });
      const first = await x.share(picture(3000));
      await sleep(1000);
      FakeMediaRecorder.stopTakes = stopTakes;
      const stopped = stopScreenRecording(x.g);
      await sleep(10);
      const second = await x.share(picture(7000));
      await sleep(3000);
      await stopped;
      await x.settled();
      expect(x.g.screenRecorder && x.g.screenSender && x.g.screenKey).toBeTruthy();
      expect(x.g.screenChannel?.readyState).toBe('open');
      await x.end();
      await x.expectWhole(first);
      await x.expectWhole(second);
      expect(x.g.screenUnsent?.size).toBe(0);
    })
  );
});

describe('a guest’s shared screen whose file is slow to open', () => {
  it(
    'is saved whole when a slow connection still sends the camera 14 s after the share’s channel arrived',
    plays(async () => {
      const x = await call({ camera: true, opens: 14_000, bytesPerMs: 40, cameraBytesPerMs: 15, cameraPieceBytes: 640_000 });
      const p = await x.share(picture(640_000));
      await sleep(1000);
      await x.end();
      await x.expectWhole(p);
      expect(x.g.screenUnsent?.size).toBe(0);
      expect(x.told).toEqual([]);
    })
  );

  it(
    'is saved whole when its channel arrives after End & save, while the camera is awaited',
    plays(async () => {
      const x = await call({ camera: true, opens: 400 });
      const p = picture();
      setTimeout(() => void x.share(p), 20);
      await x.end(400);
      await x.expectWhole(p);
      expect(x.g.screenUnsent?.size).toBe(0);
    })
  );

  it.each([{ opens: 2 }, { opens: 2000 }])(
    'is saved whole when the guest stopped presenting just before the end (opens in $opens ms)',
    ({ opens }) =>
      played(async () => {
        const x = await call({ camera: true, opens });
        const p = await x.share();
        await sleep(500);
        void stopScreenRecording(x.g);
        await sleep(60);
        await x.end();
        expect(x.g.screenUnsent?.size).toBe(0);
        expect(x.g.screenBackups).toHaveLength(1);
        await x.expectWhole(p);
      })
  );

  it(
    'keeps what had arrived when the connection was lost before the file was open',
    plays(async () => {
      const x = await call({ opens: 5000 });
      await x.share();
      await sleep(2500);
      x.guestEnds[0]!.drop();
      await sleep(4000);
      expect(x.files().map(([, f]) => f.bytes.length)).toEqual([5000]);
      expect((await x.end()).host).toBeLessThan(1000);
      expect(x.files().map(([, f]) => [f.bytes.length, f.closed])).toEqual([[5000, true]]);
      expect(collectScreenSegments(x.h)).toMatchObject([{ endedEarly: true }]);
      expect(x.g.screenUnsent?.size).toBe(1);
    })
  );

  it(
    'goes on in the same file when the connection was lost before the file was open and is back after it',
    plays(async () => {
      const x = await call({ opens: 5000 });
      const p = await x.share();
      await sleep(2500);
      x.guestEnds[0]!.drop();
      await sleep(4000);
      void x.reconnect(p);
      await sleep(2000);
      await x.end();
      await x.expectWhole(p);
      expect(x.files()).toHaveLength(1);
    })
  );

  it(
    'leaves no file and no word when the guest stopped before anything was recorded',
    plays(async () => {
      const x = await call({ opens: 2000 });
      const p = picture();
      const started = x.share(p);
      await sleep(DELAY + 10);
      p.track.readyState = 'ended';
      await started;
      await sleep(4000);
      expect(x.files()).toEqual([]);
      await x.end();
      expect(collectScreenSegments(x.h)).toEqual([]);
      expect(x.told).toEqual([]);
    })
  );

  it(
    'has its start in the report and in the crash copy when its channel arrived, not when its file was open',
    plays(async () => {
      const x = await call({ opens: 2000, crashCopy: true });
      const pressed = Date.now();
      await x.share();
      await sleep(5000);
      const note = x.h.journal!.notes.files.find((f) => f.kind === 'screen');
      expect(note?.startedAtMs).toBe(pressed + DELAY);
      await x.end();
      expect(collectScreenSegments(x.h)[0]?.offsetMs).toBe(pressed + DELAY - x.h.hostStartMs!);
    })
  );

  it(
    'is given up 10 s after the last thing End & save waited for, however many come meanwhile, and the host is told',
    plays(async () => {
      const x = await call({ camera: true, opens: [60_000, 5000, 60_000] });
      await x.share();
      await sleep(1000);
      const arrives = (label: string) => {
        const channel = Object.assign(new End(label), { readyState: 'open', other: new End('') });
        void bindHostScreenChannel(channel as never, x.h, (e) => x.told.push(e as Error));
        return channel;
      };
      // One whose file opens in that time, and one that comes later.
      arrives('recording-screen-8#gone').drop();
      let late!: End;
      setTimeout(() => (late = arrives('recording-screen-9#late')), 7000);
      const took = await x.end();
      expect(took.host).toBeGreaterThan(10_000);
      expect(took.host).toBeLessThan(11_500);
      expect(new Set(x.told.map((e) => `${e.name}: ${e.message}`))).toEqual(new Set([`GuestLimitError: ${NOT_IN_TIME}`]));
      for (const e of x.told) expect([problemOf(e), recordingErrorMessage(e)]).toEqual(['guest-part', NOT_IN_TIME]);
      expect(x.told).toContainEqual(expect.objectContaining({ who: 'Gwen' }));
      expect(took.guest).toBeLessThan(took.host + 1000);
      expect(x.g.screenUnsent?.size).toBe(1);
      expect(late.readyState).not.toBe('open');
      expect(late.onmessage).toBeNull();

      // Both files open in the end: closed, removed, and they take no byte.
      await sleep(70_000);
      expect(x.folder.removed.filter((n) => /screen/.test(n))).toHaveLength(3);
      expect(x.files()).toEqual([]);
      expect(collectScreenSegments(x.h)).toEqual([]);
      expect(x.told).toHaveLength(2);
    })
  );

  it(
    'has its channel closed, with no word about it, when the start of the take failed',
    plays(async () => {
      const x = await call({ opens: 2000 });
      await x.share();
      await undoHostStart(x.h);
      expect(x.hostEnds[0]!.readyState).not.toBe('open');
      await sleep(3000);
      expect(x.files()).toEqual([]);
      expect(x.told).toEqual([]);
    })
  );

  it(
    'has its channel closed when it was still being sent as the files were closed, so its sharer does not wait for more',
    plays(async () => {
      const x = await call({ opens: 2, bytesPerMs: 5 });
      await x.share(picture(1_000_000));
      await sleep(500);
      const took = await x.end();
      expect(took.host).toBeGreaterThanOrEqual(120_000);
      // The sender gives up on a closed channel by itself; sending all of it would take 200 s.
      expect(took.guest).toBeLessThan(170_000);
      expect(x.g.screenUnsent?.size).toBe(1);
      expect(collectScreenSegments(x.h)).toMatchObject([{ endedEarly: true }]);
      expect(x.told).toEqual([]);
    })
  );

  it(
    'has its channel closed when it comes after the files were closed',
    plays(async () => {
      const x = await call({ opens: 2 });
      await x.end();
      delete x.g.ending;
      await x.share();
      await sleep(100);
      const at = Date.now();
      await stopScreenRecording(x.g);
      await x.settled();
      expect(Date.now() - at).toBeLessThan(1000);
      expect(x.g.screenUnsent?.size).toBe(1);
      expect(x.files()).toEqual([]);
    })
  );
});

describe('a guest whose connection is rebuilt while the file of the share is still opening', () => {
  it.each([
    { first: 'the first file', opens: [9000, 9000] },
    { first: 'the second file', opens: [9000, 100] },
  ])('has the whole share in the second file, which goes on when it happens again ($first opens first)', ({ opens }) =>
    played(async () => {
      const x = await call({ opens, crashCopy: true });
      const p = await x.share();
      await sleep(3000);
      void x.reconnect(p);
      await sleep(15_000);
      void x.reconnect(p);
      await sleep(9000);
      await x.end();
      await sleep(1000);
      await x.expectWhole(p);
      // Beside it the short one, which holds what came before the connection was lost.
      expect(x.files().map(([, f]) => [f.bytes.length === made.get(p)!.length, f.closed])).toEqual(
        expect.arrayContaining([[true, true], [false, true]])
      );
      expect(x.files()).toHaveLength(2);
      expect(x.g.screenUnsent?.size).toBe(0);
      expect(x.told).toEqual([]);
    })
  );

  it.each([{ ends: 'still runs' }, { ends: 'has ended' }])(
    'does not tell the host that a share was lost when only the first file never opens (the share $ends at End & save)',
    ({ ends }) =>
      played(async () => {
        const x = await call({ opens: [1e8, 100] });
        const p = await x.share();
        await sleep(3000);
        void x.reconnect(p);
        await sleep(12_000);
        if (ends === 'has ended') await stopScreenRecording(x.g).then(x.settled);
        await x.end();
        await x.expectWhole(p);
        expect(x.g.screenUnsent?.size).toBe(0);
        expect(x.told).toEqual([]);
      })
  );
});

describe('what the host keeps of shares whose files are opening', () => {
  /** Someone who floods the host with empty messages: `n` of them wait for a file that never opens. */
  const flood = (x: Awaited<ReturnType<typeof call>>, n: number) => {
    const channel = Object.assign(new End('recording-screen-1'), { readyState: 'open', other: new End('') });
    void bindHostScreenChannel(channel as never, x.h, (e) => x.told.push(e as Error));
    for (let i = 0; i < n; i += 1) channel.onmessage?.({ data: new ArrayBuffer(0) });
    return channel;
  };
  const FULL = 64 * 1024;

  it(
    'has a limit for all of them, and a share that still runs past it is saved whole all the same',
    plays(async () => {
      const x = await call({ opens: [1e8, 10_000] });
      flood(x, FULL);
      const p = await x.share();
      await sleep(30_000);
      await stopScreenRecording(x.g);
      await x.settled();
      expect(x.g.screenUnsent?.size).toBe(0);
      expect(x.told).toEqual([]);
      await x.end();
      await x.expectWhole(p);
    })
  );

  it(
    'saves a share whole that went past it and stopped right after its file was open',
    plays(async () => {
      const x = await call({ opens: [1e8, 6000] });
      flood(x, FULL);
      const p = await x.share();
      await sleep(6000 - DELAY);
      await stopScreenRecording(x.g);
      await x.settled();
      expect(x.g.screenUnsent?.size).toBe(0);
      await x.end();
      await x.expectWhole(p);
    })
  );

  it(
    'saves a share whole that went past it and had only its finish message left when its file was open',
    plays(async () => {
      const x = await call({ opens: [1e8, 6000], bytesPerMs: 100 });
      flood(x, FULL);
      const p = await x.share();
      // The last piece arrives some 25 ms before the file is open, and the finish message some 25 ms after.
      await sleep(6000 - DELAY - 85);
      await stopScreenRecording(x.g);
      await x.settled();
      expect(x.g.screenUnsent?.size).toBe(0);
      await x.end();
      await x.expectWhole(p);
    })
  );

  it(
    'counts a share as not arrived, and tells the host, when it went past it and ended before its file was open',
    plays(async () => {
      const x = await call({ opens: [1e8, 6000] });
      flood(x, FULL);
      await x.share();
      await sleep(3000);
      await stopScreenRecording(x.g);
      await x.settled();
      expect(x.told.map((e) => `${e.name}: ${e.message}`)).toEqual([`GuestLimitError: ${NOT_IN_TIME}`]);
      expect(x.g.screenUnsent?.size).toBe(1);
      expect(x.files()).toEqual([]);
    })
  );

  it(
    'gives the room back when a file is open',
    plays(async () => {
      const x = await call({ opens: [500, 2000] });
      const done = flood(x, FULL);
      await sleep(600);
      done.drop();
      const p = await x.share();
      await sleep(300);
      await stopScreenRecording(x.g);
      await x.settled();
      await x.end();
      await x.expectWhole(p);
      expect(x.told).toEqual([]);
    })
  );
});

describe('a share that is sent again once its file is open', () => {
  /** No room is left for any other share until the file of this one is open; it is gone, and nothing of it is worth a word. */
  const fill = (x: Awaited<ReturnType<typeof call>>) => {
    const s = byHand(x, 'recording-screen-1');
    for (let i = 0; i < 64 * 1024; i += 1) s.say('');
    s.channel.drop();
  };

  it(
    'is saved whole when End & save is pressed just before its file is open, and its finish message comes first',
    plays(async () => {
      const x = await call({ opens: [3000, 6000], bytesPerMs: 100 });
      fill(x);
      const p = await x.share();
      // The guest hears of the end some 125 ms before the file is open; the finish message comes some 25 ms after.
      await sleep(6000 - DELAY - 85 - DELAY);
      await x.end();
      await x.expectWhole(p);
      expect(made.get(p)!.length / p.pieceBytes).toBeGreaterThanOrEqual(3);
      expect(x.g.screenUnsent?.size).toBe(0);
      expect(x.told).toEqual([]);
    })
  );

  // With no room left and an end before the file is open the share is lost, and both sides are told: see above.
  it.each([
    { endsAfter: 5000, full: false },
    { endsAfter: 6000, full: false },
    { endsAfter: 7000, full: false },
    { endsAfter: 7000, full: true },
  ])('is saved whole when the connection was rebuilt before the first file was open (ends $endsAfter ms later, no room left: $full)', ({ endsAfter, full }) =>
    played(async () => {
      const x = await call({ opens: full ? [3000, 4000, 7000] : [4000, 7000], bytesPerMs: 100 });
      if (full) fill(x);
      const p = await x.share();
      await sleep(2500);
      void x.reconnect(p);
      await sleep(endsAfter);
      await x.end();
      await x.expectWhole(p);
      expect(x.g.screenUnsent?.size).toBe(0);
      expect(x.told).toEqual([]);
    })
  );

  it.each([{ comes: true }, { comes: false }])('keeps End & save waiting for the piece that is still missing when it is pressed (it comes: $comes)', ({ comes }) =>
    played(async () => {
      const x = await call({ opens: 2 });
      const s = byHand(x);
      await sleep(50);
      s.piece(0);
      s.finish(1);
      await sleep(50);
      let saved = false;
      const ended = endHostRecording(x.h).then(() => (saved = true));
      await sleep(2000);
      expect(saved).toBe(false);
      if (comes) s.piece(1);
      await ended;
      expect(x.files().map(([, f]) => f.bytes.length)).toEqual([comes ? 200 : 100]);
      expect(collectScreenSegments(x.h)[0]?.endedEarly).toBe(comes ? undefined : true);
    })
  );

  it(
    'has its channel open until the host has confirmed the last piece, however long that takes, while it goes on',
    plays(async () => {
      const x = await call({ opens: [3000, 24_000] });
      fill(x);
      const p = await x.share();
      await sleep(24_000 - DELAY - 90);
      const ended = stopScreenRecording(x.g);
      await sleep(100);
      // Twelve pieces, 5 s each, all of them behind the finish message.
      const guest = x.guestEnds.at(-1)!;
      guest.bytesPerMs = 1;
      await ended;
      await sleep(50_000);
      expect(guest.readyState).toBe('open');
      await x.settled();
      expect(x.g.screenUnsent?.size).toBe(0);
      await x.end();
      await x.expectWhole(p);
      expect(x.told).toEqual([]);
    })
  );

  it(
    'is not told as lost when a rebuilt connection brought all of it on a newer channel',
    plays(async () => {
      const x = await call({ opens: [3000, 6000, 100] });
      fill(x);
      const p = await x.share();
      await sleep(3000);
      // The page rebuilds before the old channel is known to be gone.
      void rebindGuestRecordingWhenConnected(x.peer as never, { current: x.g }, asStream(p));
      await sleep(5000);
      setTimeout(() => x.guestEnds[0]!.drop(), 60_000);
      await x.end();
      await x.expectWhole(p);
      expect(x.told).toEqual([]);
    })
  );

  it.each([
    { how: 'nothing of it came in time', told: [`GuestLimitError: ${NOT_ARRIVED}`] },
    { how: 'its sharer gave it up', told: [] },
  ])('is told as lost once, or not at all, when $how', ({ how, told }) =>
    played(async () => {
      const x = await call({ opens: [300, 500] });
      fill(x);
      const s = byHand(x);
      s.piece(0);
      await sleep(600);
      if (how === 'its sharer gave it up') s.say(JSON.stringify({ type: 'stream-abandoned', recordingId: 'g-2', lastIdx: 0 }));
      else s.finish(0);
      const receiver = x.h.screenReceivers!.get(2)!;
      const at = Date.now();
      await endHostRecording(x.h);
      expect(receiver.endedEarly).toBe(true);
      expect(receiver.isTimedOut).toBe(told.length > 0);
      expect(Date.now() - at).toBeLessThan(told.length ? 46_000 : 100);
      expect(x.told.map((e) => `${e.name}: ${e.message}`)).toEqual(told);
      for (const e of x.told) expect([problemOf(e), recordingErrorMessage(e)]).toEqual(['guest-part', NOT_ARRIVED]);
      for (const e of x.told) expect(e).toMatchObject({ who: 'Olga' });
      expect([...(x.h.shareLost ?? [])]).toEqual(told.length ? [NOT_ARRIVED] : []);
    })
  );
});

describe('what a guest’s page takes as arrived', () => {
  it.each([{ crashCopy: false }, { crashCopy: true }])(
    'the host’s word on the last piece of every stretch, also in the middle of a take (crash copy: $crashCopy)',
    ({ crashCopy }) =>
      played(async () => {
        const x = await call({ opens: 2, crashCopy });
        // One piece, two and three: the host confirms a fifth one anyway.
        for (const ms of [500, 2500, 4500]) {
          const p = await x.share();
          await sleep(ms);
          const at = Date.now();
          await stopScreenRecording(x.g);
          await x.settled();
          expect(Date.now() - at).toBeLessThan(1000);
          expect(x.g.screenUnsent?.size).toBe(0);
          expect(x.guestEnds.at(-1)!.readyState).not.toBe('open');
          await sleep(500);
          await x.expectWhole(p);
        }
        await x.end();
      })
  );

  it(
    'nothing from a host that never answers: the take ends without it, nothing records any more, and the camera is told as finished at once',
    plays(async () => {
      const x = await call({ camera: true, opens: 2 });
      x.page.listens = false;
      await x.share();
      await sleep(3000);
      const ended = x.end();
      await sleep(1500);
      expect(recorders.filter((r) => r.state === 'recording')).toEqual([]);
      expect(x.guestEnds[0]!.sent.at(-1)).toBe('recording-finalized');
      expect(x.g.screenBackups).toHaveLength(1);
      expect(x.g.screenUnsent?.size).toBe(1);
      await sleep(40_000);
      expect(x.g.screenUnsent?.size).toBe(1);
      expect(x.guestEnds.at(-1)!.readyState).toBe('closed');
      const took = await ended;
      expect(took.host).toBeLessThan(1500);
      expect(took.guest).toBeLessThan(1000);
    })
  );

  it.each([{ opens: 2 }, { opens: 400 }])(
    'nothing of a stretch that is sent later, and it does not wait for one (opens in $opens ms)',
    ({ opens }) =>
      played(async () => {
        const x = await call({ camera: true, opens });
        await x.share();
        await sleep(200);
        expect(deferGuestStreams(x.g)).toBe(true);
        const took = await x.end();
        expect(took.guest).toBeLessThan(1500);
        expect(x.g.screenUnsent?.size).toBe(1);
        expect(x.g.screenBackups).toHaveLength(1);
      })
  );
});

describe('a share that starts while an earlier one is given up', () => {
  it(
    'keeps its channel, its key and its number',
    plays(async () => {
      const x = await call({ opens: 2 });
      const first = picture();
      const started = x.share(first);
      await sleep(DELAY);
      first.track.readyState = 'ended';
      const second = x.share();
      const { screenChannel, screenKey, screenSegment } = x.g;
      await started;
      expect(x.g).toMatchObject({ screenKey, screenSegment });
      expect(x.g.screenChannel).toBe(screenChannel);
      const p = await second;
      await sleep(1000);
      await x.end();
      await x.expectWhole(p);
      expect(x.g.screenUnsent?.size).toBe(0);
    })
  );
});

describe('the end of a guest’s take', () => {
  it(
    'does not wait for an earlier stretch that a rebuilt connection left behind with a backlog',
    plays(async () => {
      const x = await call({ opens: 2, bytesPerMs: 60 });
      const p = await x.share(picture(500_000));
      await sleep(2500);
      void stopScreenRecording(x.g);
      p.track.readyState = 'ended';
      await sleep(500);
      void x.reconnect(p);
      await sleep(3000);
      expect((await x.end()).guest).toBeLessThan(1000);
      expect(x.g.screenUnsent?.size).toBe(1);
    })
  );

  it(
    'does not wait for the host’s word on the running one, which keeps its channel until the word has come',
    plays(async () => {
      const x = await call({ opens: 2000 });
      const p = await x.share();
      await sleep(500);
      const at = Date.now();
      await stopScreenRecording(x.g);
      expect(Date.now() - at).toBeLessThan(1000);
      const { screenRecorder, screenSender, screenChannel, screenKey } = x.g;
      expect([screenRecorder, screenSender, screenChannel, screenKey]).toEqual([undefined, undefined, undefined, undefined]);
      expect(x.guestEnds.at(-1)!.readyState).toBe('open');
      expect(x.g.screenUnsent?.size).toBe(1);
      await x.settled();
      expect(x.g.screenUnsent?.size).toBe(0);
      await x.end();
      await x.expectWhole(p);
    })
  );
});

describe('a guest whose connection is rebuilt while the first file is opening, and whose take ends right after', () => {
  it.each(
    [
      { opens: [400, 2000], lostAfter: 200 },
      { opens: [9000, 9000], lostAfter: 3000 },
    ].flatMap((times) => [false, true].map((crashCopy) => ({ ...times, crashCopy })))
  )('has the whole share in the folder, sent once (opens in $opens ms, crash copy: $crashCopy)', ({ opens, lostAfter, crashCopy }) =>
    played(async () => {
      const x = await call({ opens, crashCopy });
      const p = await x.share();
      await sleep(lostAfter);
      void x.reconnect(p);
      await sleep(1000);
      await x.end();
      await x.expectWhole(p);
      expect(x.g.screenUnsent?.size).toBe(0);
      expect(x.told).toEqual([]);
      expect(x.guestEnds.at(-1)!.sent.filter((m) => m === 'piece')).toHaveLength(made.get(p)!.length / p.pieceBytes);
    })
  );

  it(
    'is a share that the host is told about once when no file ever opens',
    plays(async () => {
      const x = await call({ opens: 1e8 });
      const p = await x.share();
      await sleep(3000);
      void x.reconnect(p);
      await sleep(1000);
      await x.end();
      expect(x.told.map((e) => e.message)).toEqual([NOT_IN_TIME]);
      expect(x.g.screenUnsent?.size).toBe(1);
    })
  );

  it(
    'keeps the share as unsent when the take ends before the host could answer',
    plays(async () => {
      const x = await call({ opens: [9000, 9000] });
      const p = await x.share();
      await sleep(3000);
      void x.reconnect(p);
      await sleep(DELAY);
      await x.end();
      expect(x.g.screenUnsent?.size).toBe(1);
    })
  );
});

describe('a share on the host’s page', () => {
  const query = JSON.stringify({ type: 'resume_query', recordingId: 'g-2' });
  const answers = (s: ReturnType<typeof byHand>) => s.got.filter((m) => m.type === 'resume_offset').map((m) => m.lastIdx);

  it(
    'is not told where to go on before its file is open when it went past the limit',
    plays(async () => {
      const x = await call({ opens: [1e8, 3000] });
      const flood = byHand(x, 'recording-screen-1');
      for (let i = 0; i < 64 * 1024; i += 1) flood.say(new ArrayBuffer(0));
      const s = byHand(x);
      s.piece(0);
      s.say(query);
      await sleep(2900);
      expect(s.got).toEqual([]);
      await sleep(200);
      expect(answers(s)).toEqual([-1]);
    })
  );

  it(
    'is confirmed at once, and then a few times at most, however many messages come after the finish message',
    plays(async () => {
      const x = await call({ opens: 2, crashCopy: true });
      const s = byHand(x);
      await sleep(50);
      const create = FakeFileHandle.prototype.createWritable;
      let notesWritten = 0;
      const writes = vi.spyOn(FakeFileHandle.prototype, 'createWritable').mockImplementation(function (this: FakeFileHandle) {
        if (this.name === 'take.json') notesWritten += 1;
        return create.call(this);
      });
      s.piece(0);
      s.finish();
      await sleep(20);
      expect(s.confirmed()).toBe(0);
      for (let i = 0; i < 1000; i += 1) {
        s.say(new ArrayBuffer(0));
        if (i % 10 === 0) await sleep(10);
      }
      await sleep(5000);
      expect(notesWritten).toBeGreaterThan(0);
      expect(notesWritten).toBeLessThan(6);
      const confirmations = () => s.got.filter((m) => m.type === 'ack').length;
      expect(confirmations()).toBeLessThan(6);
      const before = [confirmations(), notesWritten];
      await sleep(2 * CHUNK_TIMESLICE_MS + 100);
      writes.mockRestore();
      expect([confirmations(), notesWritten]).toEqual(before);
    })
  );

  it.each([
    { crashCopy: false, clock: 'runs on' },
    { crashCopy: true, clock: 'runs on' },
    { crashCopy: false, clock: 'is set back' },
  ])('has its last piece confirmed when it comes after the finish message (crash copy: $crashCopy, the clock $clock)', ({ crashCopy, clock }) =>
    played(async () => {
      const x = await call({ opens: 2, crashCopy });
      const s = byHand(x);
      await sleep(50);
      s.piece(0);
      s.finish();
      await sleep(300);
      if (clock === 'is set back') vi.setSystemTime(Date.now() - 3_600_000);
      s.piece(1);
      await sleep(2500);
      expect(s.confirmed()).toBe(1);
    })
  );

  it(
    'leaves nothing kept once its file is open',
    plays(async () => {
      const x = await call({ opens: 500 });
      const s = byHand(x);
      s.piece(0);
      const [opening] = x.h.screenOpenings!;
      expect(opening!.kept).toHaveLength(2);
      await sleep(1000);
      expect(x.files().map(([, f]) => f.bytes.length)).toEqual([100]);
      expect(opening!.kept).toEqual([]);
    })
  );

  it.each([
    { when: 'during the take', opens: 500 },
    { when: 'during End & save', opens: 5000 },
  ])('whose file is refused $when is told once', ({ opens }) =>
    played(async () => {
      const x = await call({ opens, refuses: true });
      await x.share();
      await sleep(3000);
      await x.end();
      await sleep(10_000);
      expect(x.told.map((e) => e.message)).toEqual(['refused']);
    })
  );

  it(
    'whose file is refused after it was given up is not told a second time',
    plays(async () => {
      const x = await call({ opens: 25_000, refuses: true });
      await x.share();
      await sleep(3000);
      await x.end();
      await sleep(60_000);
      expect(x.told.map((e) => e.message)).toEqual([NOT_IN_TIME]);
    })
  );

  it(
    'whose file is refused after the files were closed is not told',
    plays(async () => {
      const x = await call({ opens: 5000, refuses: true });
      await x.share();
      await sleep(1000);
      await undoHostStart(x.h);
      await sleep(10_000);
      expect(x.told).toEqual([]);
    })
  );

  it.each([
    { when: 'in time', opens: 1, says: /no free file name/ },
    { when: 'after it was given up', opens: 400, says: new RegExp(NOT_IN_TIME) },
  ])('that finds no free name $when is told once, and says why', ({ opens, says }) =>
    played(async () => {
      const x = await call({ opens });
      x.h.resumed = true;
      const open = x.folder.getFileHandle;
      x.folder.getFileHandle = (name) => open(name, { create: true });
      await x.share();
      await sleep(3000);
      await x.end();
      await sleep(60_000);
      expect(x.told).toHaveLength(1);
      expect(x.told[0]!.message).toMatch(says);
    })
  );

  it(
    'is not told when it ended before anything of it came',
    plays(async () => {
      const x = await call({ opens: 1e8 });
      const s = byHand(x);
      await sleep(100);
      s.channel.drop();
      await x.end();
      expect(x.told).toEqual([]);
    })
  );

  it(
    'is marked as ended early when it came during End & save and never finished',
    plays(async () => {
      const x = await call({ opens: 2000 });
      const ended = x.end();
      const s = byHand(x);
      s.piece(0);
      await ended;
      expect(collectScreenSegments(x.h)).toMatchObject([{ endedEarly: true }]);
    })
  );

  it(
    'does not hold End & save past its limit when new ones keep coming, and each is marked as ended early',
    plays(async () => {
      const x = await call({ opens: 2 });
      const timers: ReturnType<typeof setInterval>[] = [];
      const every = (ms: number, fn: () => void) => void timers.push(setInterval(fn, ms));
      let n = 0;
      const more = () => {
        const s = byHand(x, `recording-screen-1#s${n++}`);
        let idx = 0;
        every(1000, () => s.piece(idx++));
      };
      more();
      await sleep(500);
      every(40_000, more);
      // Less than one look of the wait (100 ms) apart, around its limit.
      setTimeout(() => every(50, more), 239_000);
      const took = await x.end();
      timers.forEach(clearInterval);
      expect(took.host).toBeLessThan(241_000);
      const rows = collectScreenSegments(x.h);
      expect(rows.length).toBeGreaterThan(10);
      expect(rows.filter((r) => !r.endedEarly)).toEqual([]);
    }),
    30_000
  );
});
