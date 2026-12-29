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
