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
import { fakeFolder } from './backup-fakes';
import { FakeDirectoryHandle } from './fake-opfs';

const ROOM = 'abc-defg-hij';
/** One way over the connection. */
const DELAY = 40;
const NOT_IN_TIME =
  'A screen share was not saved here: the folder did not open its file in time. The sharer may still have it in their own backup.';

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
  return { h, g, folder, page, peer, hostEnds, guestEnds, told, guestTold, share, end, files, expectWhole, reconnect };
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
        // The guest's take ended only once that stretch was known to have arrived.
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
        if (ends === 'has ended') await stopScreenRecording(x.g);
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
      await x.end();
      await x.expectWhole(p);
      expect(x.told).toEqual([]);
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
    'nothing from a host that never answers: it waits 30 s, records nothing meanwhile, and the camera is told as finished at once',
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
      const took = await ended;
      expect(took.host).toBeLessThan(1500);
      expect(took.guest).toBeGreaterThan(30_000);
      expect(took.guest).toBeLessThan(31_000);
      expect(x.g.screenUnsent?.size).toBe(1);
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
