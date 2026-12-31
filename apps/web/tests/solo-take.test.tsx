import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { RECORD_COUNTDOWN_S } from '@openmeet/protocol';
import { Announcer } from '@/components/Announcer';
import { RoomView } from '@/components/RoomView';
import { SoloTake, type SoloPhase } from '@/components/SoloTake';
import { DATA_MAP_URL } from '@/components/TelemetryNotice';
import { BackupRecorder } from '@/lib/backup-recorder';
import { cameraVideoBps, chooseBitrate, DEFAULT_BITRATE_ID } from '@/lib/quality';
import { fakeFolder, type FakeFolderHandle } from './backup-fakes';
import { FakeDirectoryHandle } from './fake-opfs';
import { liveRegion } from './helpers/announce';
import { axe } from './helpers/axe';

const SLUG = 'xyz-abcd-pqr';

let state: Record<string, unknown>;
const join = vi.fn();

vi.mock('@/hooks/useRoom', () => ({
  useRoom: () => ({ state, join, leave: vi.fn(), setMic: vi.fn(), setCam: vi.fn() }),
}));

function fakeStream(withVideo = true, withAudio = true): MediaStream {
  const tracks = [
    // Two channels, so the ordinary lobby would offer the stereo choice.
    ...(withAudio
      ? [{ kind: 'audio', enabled: true, stop: vi.fn(), getSettings: () => ({ deviceId: 'mic1', channelCount: 2 }) }]
      : []),
    ...(withVideo
      ? [
          {
            kind: 'video',
            enabled: true,
            stop: vi.fn(),
            getSettings: () => ({ deviceId: 'cam1', width: 1920, height: 1080, frameRate: 30 }),
          },
        ]
      : []),
  ];
  return Object.assign(new EventTarget(), {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  }) as unknown as MediaStream;
}

/** Records one chunk when stopped, as a real recorder hands over its last data. */
class FakeMediaRecorder {
  static isTypeSupported = () => true;
  static made: FakeMediaRecorder[] = [];
  static failStop = false;
  static failStart = false;
  /** A recorder that has been told to stop and has not answered yet. */
  static holdStop = false;
  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  state = 'inactive';
  constructor() {
    FakeMediaRecorder.made.push(this);
  }
  start() {
    if (FakeMediaRecorder.failStart) throw new Error('recorder cannot start');
    this.state = 'recording';
  }
  stop() {
    if (FakeMediaRecorder.failStop) throw new Error('recorder is gone');
    this.state = 'inactive';
    if (!FakeMediaRecorder.holdStop) this.answer();
  }
  answer() {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(16)]) });
    this.onstop?.();
  }
}

/** One 10 ms frame, then the end of the capture. */
class FakeTrackProcessor {
  readable = new ReadableStream({
    start(c) {
      c.enqueue({
        sampleRate: 48000,
        numberOfChannels: 1,
        numberOfFrames: 480,
        allocationSize: () => 480 * 4,
        copyTo: () => {},
        close: () => {},
      });
      c.close();
    },
  });
}

/** What Chrome does for a microphone that has ended: building the processor throws. */
class EndedTrackProcessor {
  constructor() {
    throw new TypeError('The track has ended');
  }
}

/** A microphone that dies mid-take: the capture stream errors instead of ending. */
class DyingTrackProcessor {
  readable = new ReadableStream({
    start(c) {
      c.error(new Error('capture died'));
    },
  });
}

/** A microphone that keeps running until its reader is cancelled. */
class OpenTrackProcessor {
  static cancelled = 0;
  readable = new ReadableStream({
    cancel() {
      OpenTrackProcessor.cancelled++;
    },
  });
}

/** Storage that takes the first part of a recording and refuses every later one. */
class FlakyDirectoryHandle extends FakeDirectoryHandle {
  override async getDirectoryHandle(name: string): Promise<FakeDirectoryHandle> {
    const dir = new FlakyDirectoryHandle(name);
    this.entries.set(name, dir);
    return dir;
  }

  override async getFileHandle(name: string, opts?: { create?: boolean }) {
    if (/^0000(0[1-9]|[1-9]\d)\.part$/.test(name)) throw new Error('no room');
    return super.getFileHandle(name, opts);
  }
}

let root: FakeDirectoryHandle;
let getUserMedia: ReturnType<typeof vi.fn>;
const wakeLock = { released: false, release: vi.fn().mockResolvedValue(undefined) };
const wakeLockRequest = vi.fn();

const dirNames = () => [...root.entries.keys()];

function stubBrowser(opts: { storage?: boolean; recorder?: boolean; pcm?: boolean; stream?: MediaStream } = {}) {
  const { storage = true, recorder = true, pcm = true, stream = fakeStream() } = opts;
  getUserMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal('navigator', {
    userAgent: 'test',
    mediaDevices: {
      getUserMedia,
      enumerateDevices: vi.fn().mockResolvedValue([
        { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
        { kind: 'videoinput', deviceId: 'cam2', label: 'Other webcam' },
        { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
      ]),
    },
    wakeLock: { request: wakeLockRequest },
    ...(storage ? { storage: { getDirectory: async () => root } } : {}),
  });
  if (recorder) vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  else Reflect.deleteProperty(globalThis, 'MediaRecorder');
  if (pcm) vi.stubGlobal('MediaStreamTrackProcessor', FakeTrackProcessor);
  else Reflect.deleteProperty(globalThis, 'MediaStreamTrackProcessor');
}

/** Lets the lobby's own lookups (camera, backups, the host token) land, on real timers. */
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

/** Waits for work that is not a timer (storage, a recorder stopping), while fake time is installed. */
const until = (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {});
    check();
  });

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

async function openSolo(search = '?solo=1') {
  window.history.replaceState({}, '', `/r/${SLUG}/${search}`);
  const view = render(<RoomView slug={SLUG} />);
  await settle();
  return view;
}

/** Press Start recording and let the count run out. Fake time stays installed; `pressedAt` sets its clock. */
async function startTake(pressedAt?: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  if (pressedAt) vi.setSystemTime(new Date(pressedAt));
  press('Start recording');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
  });
}

/** Opens the page and records one take of five seconds. */
async function recordTake(pressedAt?: string) {
  const view = await openSolo();
  await settle();
  await startTake(pressedAt);
  // The recorders have asked the browser for storage, whether or not it has any.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  press('Stop');
  await until(() => expect(row()).toBeInTheDocument());
  return view;
}

/** One more take on the same page, kept or not as the browser does it now. */
async function recordAnother(n = 2) {
  press('Record another take');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
  });
  press('Stop');
  await until(() => expect(row(n)).toBeInTheDocument());
}

/** The buttons in the filled look, by name: never more than one. */
const filled = () =>
  [...document.querySelectorAll('button, a')].filter((b) => b.classList.contains('bg-primary')).map((b) => b.textContent);

/** The row of a take, in words: "Take 1 · 00:05 · not in a folder yet". */
const row = (n = 1) => screen.getByText(`Take ${n}`).closest('p')!;

/** What the browser's own folder picker answers with. */
function folder(opts?: Parameters<typeof fakeFolder>[0], name = 'om-recordings') {
  const dir = Object.assign(fakeFolder(opts), { name });
  const picker = vi.fn().mockResolvedValue(dir);
  vi.stubGlobal('showDirectoryPicker', picker);
  return { dir, picker };
}

const files = (dir: FakeFolderHandle) => [...dir.files].map(([name, f]) => [name, f.bytes.length, f.closed]);

const asksBeforeLeaving = () => {
  const leave = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(leave);
  return leave.defaultPrevented;
};

/** axe waits on real timers. */
async function noViolations(container: Element) {
  vi.useRealTimers();
  expect(await axe(container)).toHaveNoViolations();
}

beforeEach(() => {
  root = new FakeDirectoryHandle('root');
  FakeMediaRecorder.made = [];
  FakeMediaRecorder.failStop = false;
  FakeMediaRecorder.failStart = false;
  FakeMediaRecorder.holdStop = false;
  OpenTrackProcessor.cancelled = 0;
  join.mockClear();
  wakeLockRequest.mockReset().mockResolvedValue(wakeLock);
  wakeLock.release.mockClear();
  state = {
    phase: 'lobby',
    role: null,
    companion: false,
    localStream: null,
    localName: '',
    connectionWarning: null,
    links: {},
    syncReportUrl: null,
    chaptersUrl: null,
    backupBlobUrl: null,
    wavBackupBlobUrl: null,
    takes: [],
  };
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:take-${++n}`);
  URL.revokeObjectURL = vi.fn();
  stubBrowser();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState({}, '', '/');
  localStorage.removeItem(`om_host_${SLUG}`);
  localStorage.removeItem('om_bitrate');
  chooseBitrate(DEFAULT_BITRATE_ID);
});

describe('the record-alone link', () => {
  it('shows the dark record-alone page with a Start recording button and joins nothing', async () => {
    const { container } = await openSolo();
    expect(container.querySelector('main')).toHaveClass('theme-dark');
    expect(screen.getByText('You’re not in the call')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Record on your own' })).toBeInTheDocument();
    expect(
      screen.getByText('You record yourself in this browser and send the files to the host later. Nothing is uploaded.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Join the call instead' })).toHaveAttribute('href', `/r/${SLUG}/`);
    const record = screen.getByRole('button', { name: 'Start recording' });
    expect(record).not.toHaveAttribute('aria-disabled');
    expect(record.className).toMatch(/(^|\s)min-h-12(\s|$)/);

    // Also not hidden: this page has no way in.
    expect(container.querySelector('form')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Join now' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Your name' })).toBeNull();
    expect(screen.queryByText(/The host (can|may) record this call/i)).toBeNull();
    expect(screen.getByLabelText('Microphone')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Audio' })).toBeNull();
    expect(join).not.toHaveBeenCalled();
    await noViolations(container);
  });

  it('shows the picture under the name this tab remembers', async () => {
    sessionStorage.setItem('om_name', 'Sam Rivera');
    try {
      await openSolo();
      expect(screen.getByText('Sam Rivera')).toBeInTheDocument();
    } finally {
      sessionStorage.removeItem('om_name');
    }
  });

  it('says what is sent to Sentry and PostHog at its foot, and only links to Privacy when neither is set', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    const first = await openSolo();
    const notice = screen.getByText(
      /Error reports and page-load timings go to Sentry\. Page views go to PostHog, which stores nothing in this browser\. No room links or media are sent\./
    );
    expect(within(notice).getByRole('link', { name: /^What is sent to Sentry and PostHog/ })).toHaveAttribute('href', DATA_MAP_URL);
    first.unmount();

    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
    await openSolo();
    expect(screen.queryByText(/Sentry|PostHog/)).toBeNull();
    expect(screen.getAllByRole('link', { name: /^Privacy/ })).toHaveLength(1);
  });

  it('keeps the producer lobby for ?producer=1 and the check page when ?solo is absent', async () => {
    const producer = await openSolo('?solo=1&producer=1');
    expect(screen.getByRole('heading', { name: 'Join to watch' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();
    await noViolations(producer.container);
    producer.unmount();

    const present = await openSolo('?solo=1&present=1');
    expect(screen.getByRole('heading', { name: 'Share a screen from this device' })).toBeInTheDocument();
    await noViolations(present.container);
    present.unmount();

    const check = await openSolo('?check=1');
    expect(screen.getByText('Check your setup')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();
    check.unmount();

    await openSolo('?solo=1&check=1');
    expect(screen.getByRole('heading', { name: 'Record on your own' })).toBeInTheDocument();
  });

  it('still looks the room up first: an unknown room says that the link does not work', async () => {
    state = { ...state, phase: 'not-found' };
    await openSolo();
    expect(screen.getByText('This room link doesn’t work')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('keeps Record off until the preview is up', async () => {
    getUserMedia.mockReturnValue(new Promise(() => {}));
    await openSolo();
    expect(screen.getByRole('button', { name: 'Start recording' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('says which browsers cannot record, and offers no Record button there', async () => {
    stubBrowser({ recorder: false });
    await openSolo();
    expect(
      screen.getByText('This browser can’t record. Open this link in Chrome or Edge on a computer.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();
    // The lobby's own line about being recorded in a call does not apply here.
    expect(screen.queryByText(/can’t record you/)).toBeNull();
    expect(screen.queryByText(/^You record yourself in this browser/)).toBeNull();
    expect(screen.queryByText('Ready to record')).toBeNull();
  });

  it('tells the host’s own browser to use the room, with no Record button', async () => {
    localStorage.setItem(`om_host_${SLUG}`, 'host-tok');
    await openSolo();
    expect(
      screen.getByText('This link is for guests. To record on your own, go to the room and press Continue alone.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();
    expect(screen.queryByText(/^You record yourself in this browser/)).toBeNull();
    expect(screen.queryByText('Ready to record')).toBeNull();
  });

  it('does not say Ready to record when the camera and microphone are refused', async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    await openSolo();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText('Ready to record')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start recording' })).toHaveAttribute('aria-disabled', 'true');
  });
});

/** The page's status lines about a take: its count, the recording or where it was kept. The preview has one of its own. */
const takeLines = () =>
  screen.queryAllByRole('status').filter((line) => /Recording|[Ss]aved in this browser/.test(line.textContent ?? ''));
const ONLY_COPY = 'This browser holds the only copy until you save it';
const takeLine = () => {
  const lines = takeLines();
  expect(lines).toHaveLength(1);
  return lines[0]!;
};

describe('recording alone', () => {
  it('counts down, then records into two directories named for the room', async () => {
    const { container } = await openSolo();
    await settle();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Start recording');
    expect(takeLine()).toHaveTextContent(`Recording starts in ${RECORD_COUNTDOWN_S}`);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(dirNames()).toEqual([]);
    expect(FakeMediaRecorder.made).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    await until(() => expect(dirNames()).toHaveLength(2));
    const names = dirNames().sort();
    expect(names[0]).toMatch(new RegExp(`^openmeet-backup-solo-\\d{13}-${SLUG}$`));
    expect(names[1]).toMatch(new RegExp(`^openmeet-backup-solo-audio-\\d{13}-${SLUG}$`));
    expect(FakeMediaRecorder.made).toHaveLength(1);
    expect(takeLine()).toHaveTextContent('Recording. Press Stop when you’re done.');
    expect(screen.getByText(ONLY_COPY).parentElement).toHaveTextContent('Keep this tab open.');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    // Leaving now would end the take.
    expect(screen.queryByRole('link', { name: 'Join the call instead' })).toBeNull();
    await noViolations(container);
  });

  it('tells the page each phase in order: before the count, once both record, and once both have stopped', async () => {
    const log: string[] = [];
    const real = { start: BackupRecorder.prototype.start, stop: BackupRecorder.prototype.stop };
    const start = vi.spyOn(BackupRecorder.prototype, 'start').mockImplementation(function (this: BackupRecorder) {
      log.push('recorder starts');
      real.start.call(this);
    });
    const stop = vi.spyOn(BackupRecorder.prototype, 'stop').mockImplementation(async function (this: BackupRecorder) {
      const blob = await real.stop.call(this);
      log.push('recorder stopped');
      return blob;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(1_000_000);
    const onPhase = (phase: SoloPhase, take: number, endsAt: number | null) => log.push(`${phase} ${take} ${endsAt}`);
    render(<SoloTake slug={SLUG} stream={fakeStream()} bitrateId={DEFAULT_BITRATE_ID} isHost={false} onPhase={onPhase} />);

    press('Start recording');
    press('Cancel');
    press('Start recording');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    press('Stop');
    await until(() => expect(row()).toBeInTheDocument());
    expect(log).toEqual([
      'counting 1 1003000',
      'idle 1 null',
      'counting 1 1003000',
      'recorder starts',
      'recorder starts',
      'recording 1 null',
      'saving 1 null',
      'recorder stopped',
      'recorder stopped',
      'idle 1 null',
    ]);
    log.length = 0;
    press('Record another take');
    expect(log).toEqual([expect.stringMatching(/^counting 2 \d+$/)]);
    start.mockRestore();
    stop.mockRestore();
  });

  it('shows the count, the running clock and the saving in its header, on a phone too', async () => {
    const { container } = await openSolo();
    await settle();
    const header = container.querySelector('header')!;
    expect(within(header).getByText('Ready to record').closest('.hidden')).toBeNull();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Start recording');
    expect(header).toHaveTextContent(`Recording starts in ${RECORD_COUNTDOWN_S}`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(62_000);
    });
    expect(header).toHaveTextContent('REC00:01:02·Take 1');
    FakeMediaRecorder.holdStop = true;
    press('Stop');
    expect(header).toHaveTextContent('Saving Take 1…');
    await act(async () => FakeMediaRecorder.made[0]!.answer());
    await until(() => expect(header).toHaveTextContent('Ready to record'));
    expect(row()).toHaveTextContent('Take 1 · 01:02 · not in a folder yet');
  });

  it('says the count once to a screen reader while the digit on the screen runs', async () => {
    const { container } = await openSolo();
    await settle();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Start recording');
    const line = takeLine();
    for (const left of [3, 2, 1]) {
      expect(line).toHaveTextContent(/^Recording starts in 3$/);
      const shown = [...container.querySelectorAll('p[aria-hidden="true"]')].map((el) => el.textContent);
      expect(shown).toContain(`Recording starts in ${left}`);
      expect(container.querySelector('header')).toHaveTextContent(`Recording starts in ${left}`);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
    }
    expect(line).toHaveTextContent(/^Recording\. Press Stop when you’re done\.$/);
  });

  it('draws a red ring on the picture only while it records, on the same video element', async () => {
    const { container } = await openSolo();
    await settle();
    const video = container.querySelector('video')!;
    const tile = video.parentElement!;
    expect(tile).not.toHaveClass('outline-rec');
    await startTake();
    expect(tile).toHaveClass('outline-rec');
    press('Stop');
    expect(tile).not.toHaveClass('outline-rec');
    await until(() => expect(row()).toBeInTheDocument());
    expect(container.querySelector('video')).toBe(video);
    expect(video.parentElement).toBe(tile);
  });

  it('is one button from Start recording to Record another take, so the focus stays on it', async () => {
    await openSolo();
    await settle();
    const button = screen.getByRole('button', { name: 'Start recording' });
    button.focus();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Start recording');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBe(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    expect(screen.getByRole('button', { name: 'Stop' })).toBe(button);
    press('Stop');
    expect(screen.getByRole('button', { name: 'Saving…' })).toBe(button);
    await until(() => expect(screen.getByRole('button', { name: 'Record another take' })).toBe(button));
    expect(button).toHaveFocus();
  });

  it('records no WAV where the browser cannot capture raw audio', async () => {
    stubBrowser({ pcm: false });
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(1));
    expect(dirNames()[0]).toMatch(new RegExp(`^openmeet-backup-solo-\\d{13}-${SLUG}$`));
  });

  it('records no WAV for a stream with no microphone track', async () => {
    stubBrowser({ stream: fakeStream(true, false) });
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(1));
    expect(dirNames()[0]).toMatch(new RegExp(`^openmeet-backup-solo-\\d{13}-${SLUG}$`));
  });

  it('starts nothing when the page is left during the count', async () => {
    const view = await openSolo();
    await settle();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Start recording');
    view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    expect(FakeMediaRecorder.made).toHaveLength(0);
    expect(dirNames()).toEqual([]);
  });

  it('records the bitrate level the lobby shows', async () => {
    localStorage.setItem('om_bitrate', 'max');
    await openSolo();
    await settle();
    const track = fakeStream().getVideoTracks()[0]!;
    const standard = cameraVideoBps(track);
    await startTake();
    expect(cameraVideoBps(track)).toBe(standard * 2);
  });

  it('creates nothing when Cancel is pressed during the count', async () => {
    await openSolo();
    await settle();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Start recording');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    press('Cancel');
    expect(screen.getByRole('button', { name: 'Start recording' })).not.toHaveAttribute('aria-disabled');
    expect(takeLines()).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    expect(FakeMediaRecorder.made).toHaveLength(0);
    expect(dirNames()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Start recording' })).not.toHaveAttribute('aria-disabled');
  });

  it('keeps wake lock held from the end of the count to the end of the stop', async () => {
    await openSolo();
    await settle();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Start recording');
    expect(wakeLockRequest).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    await until(() => expect(wakeLockRequest).toHaveBeenCalledWith('screen'));
    expect(wakeLock.release).not.toHaveBeenCalled();
    press('Stop');
    await until(() => expect(wakeLock.release).toHaveBeenCalled());
  });

  it('lists the take with its download links once stopped, and says it is saved here', async () => {
    const { container } = await openSolo();
    await settle();
    await startTake('2026-03-04T05:06:07.089Z');
    await until(() => expect(dirNames()).toHaveLength(2));
    press('Stop');
    expect(screen.getByRole('button', { name: 'Saving…' })).toHaveAttribute('aria-disabled', 'true');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());

    expect(screen.getByRole('link', { name: 'Download video' })).toHaveAttribute(
      'download',
      `openmeet-solo-${SLUG}-take1_20260304T050610089Z.mp4`
    );
    expect(screen.getByRole('link', { name: 'Download audio (WAV)' })).toHaveAttribute(
      'download',
      `openmeet-solo-${SLUG}-take1_20260304T050610089Z.wav`
    );
    expect(screen.getByRole('link', { name: 'Download video' })).toHaveAttribute('href', expect.stringMatching(/^blob:take-/));
    expect(takeLine()).toHaveTextContent('Recording saved in this browser');
    // This browser has no folder picker.
    expect(takeLine()).toHaveTextContent('Download it now, then send it to the host when you next join.');
    expect(screen.queryByRole('button', { name: 'Save to folder' })).toBeNull();
    expect(screen.queryByText(ONLY_COPY)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Record another take' })).not.toHaveAttribute('aria-disabled');

    // Saved takes may be left without asking.
    expect(asksBeforeLeaving()).toBe(false);
    await noViolations(container);
  });

  it('no longer says that a downloaded take is not in a folder, and not that it is in one', async () => {
    await recordTake();
    expect(row()).toHaveTextContent(/^Take 1 · 00:05 · not in a folder yet$/);
    expect(row().querySelector('svg')).toHaveClass('text-warn');
    // jsdom cannot follow a link to a file.
    const link = screen.getByRole('link', { name: 'Download audio (WAV)' });
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(row()).toHaveTextContent(/^Take 1 · 00:05$/);
    expect(row().querySelector('svg')).toBeNull();
  });

  it('fills the first download button where there is no folder picker, until a download was pressed', async () => {
    await recordTake();
    expect(filled()).toEqual(['Download video']);
    const link = screen.getByRole('link', { name: 'Download video' });
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(filled()).toEqual(['Record another take']);
    await recordAnother();
    expect(filled()).toEqual(['Download video']);
    expect(screen.getAllByRole('link', { name: 'Download video' })[1]).toHaveClass('bg-primary');
  });

  it('still lists the take, with the files it has, when a recorder fails to stop', async () => {
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    FakeMediaRecorder.failStop = true;
    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());
    expect(screen.queryByRole('link', { name: 'Download video' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Download audio (WAV)' })).toBeInTheDocument();
    expect(takeLine()).toHaveTextContent('Not saved in this browser');
    expect(screen.getByRole('button', { name: 'Record another take' })).not.toHaveAttribute('aria-disabled');
  });

  it('does not call a take saved when storage took the start of it and refused the rest', async () => {
    root = new FlakyDirectoryHandle('root');
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    const recorder = FakeMediaRecorder.made[0]!;
    recorder.ondataavailable?.({ data: new Blob([new Uint8Array(16)]) });
    await until(() => {
      const camera = [...root.entries.values()].find((d) => d.name.startsWith('openmeet-backup-solo-1')) as FakeDirectoryHandle;
      expect([...camera.entries.keys()]).toContain('000000.part');
    });
    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('This browser isn’t keeping this recording.');
    expect(takeLine()).toHaveTextContent('Not saved in this browser');
    expect(screen.getByRole('link', { name: 'Download video' })).toBeInTheDocument();
  });

  it('calls a take with no picture an audio take', async () => {
    stubBrowser({ stream: fakeStream(false) });
    await openSolo();
    await settle();
    expect(screen.getByText('Your audio is recorded, with no video.')).toBeInTheDocument();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Use camera' })).toHaveAttribute('aria-disabled', 'true');
    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Download audio (MP4)' })).toHaveAttribute(
      'download',
      expect.stringMatching(new RegExp(`^openmeet-solo-${SLUG}-take1_\\d{8}T\\d{9}Z\\.mp4$`))
    );
    expect(screen.queryByRole('link', { name: 'Download video' })).toBeNull();
  });

  it('adds Take 2 in new directories and keeps the first take’s links', async () => {
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());

    press('Record another take');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    await until(() => expect(dirNames()).toHaveLength(4));
    expect(new Set(dirNames()).size).toBe(4);
    // The line about the first take waits until this one is over.
    expect(takeLine()).toHaveTextContent('Recording. Press Stop when you’re done.');
    press('Stop');
    await until(() => expect(screen.getByText('Take 2')).toBeInTheDocument());
    expect(screen.getByText('Take 1')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Download video' })).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: 'Download video' })[1]).toHaveAttribute(
      'download',
      expect.stringMatching(new RegExp(`^openmeet-solo-${SLUG}-take2_\\d{8}T\\d{9}Z\\.mp4$`))
    );
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  // A link keeps its recording in memory until it is revoked.
  function linkedBlobs() {
    const held = new Map<string, Blob>();
    URL.createObjectURL = vi.fn((blob: Blob) => {
      held.set(`blob:held-${held.size}`, blob);
      return `blob:held-${held.size - 1}`;
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn((url: string) => void held.delete(url));
    return held;
  }

  it('lets the browser take back the links and the recordings when the page is left', async () => {
    const held = linkedBlobs();
    const view = await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());
    expect([...held.values()].map((b) => b.size > 0)).toEqual([true, true]);
    view.unmount();
    expect(held.size).toBe(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('makes no links for a take whose recorders answer after the page was left', async () => {
    const held = linkedBlobs();
    const view = await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    FakeMediaRecorder.holdStop = true;
    press('Stop');
    view.unmount();
    FakeMediaRecorder.made[0]!.answer();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    vi.useRealTimers();
    await settle();
    expect(held.size).toBe(0);
  });
});

describe('saving a take to a folder', () => {
  const FAILED = 'Couldn’t save to that folder. Download the files instead.';
  const FIRST = '2026-03-04T05:06:07.089Z';

  it('puts both files into the folder that is picked, and says where they are', async () => {
    const { dir, picker } = folder();
    render(<Announcer />);
    const { container } = await recordTake(FIRST);
    expect(takeLine()).toHaveTextContent('Recording saved in this browser');
    expect(takeLine()).toHaveTextContent('Save it to a folder now, then send it to the host when you next join.');
    let pick!: (d: unknown) => void;
    picker.mockReturnValueOnce(new Promise((r) => (pick = r)));

    press('Save to folder');
    // In the click itself: the browser opens its picker only then.
    expect(picker).toHaveBeenCalledWith({ mode: 'readwrite' });
    expect(screen.getByRole('button', { name: 'Save to folder' })).toHaveAttribute('aria-disabled', 'true');
    press('Save to folder');
    expect(picker).toHaveBeenCalledTimes(1);

    pick(dir);
    await until(() => expect(row()).toHaveTextContent(/^Take 1 · 00:05 · in om-recordings$/));
    expect(liveRegion().textContent).toBe('Take 1 in om-recordings');
    expect(files(dir)).toEqual([
      [`openmeet-solo-${SLUG}-take1_20260304T050610089Z.mp4`, 16, true],
      // The WAV header (68) and 480 samples of 24 bits.
      [`openmeet-solo-${SLUG}-take1_20260304T050610089Z.wav`, expect.any(Number), true],
    ]);
    expect(dir.files.get(`openmeet-solo-${SLUG}-take1_20260304T050610089Z.wav`)!.bytes.length).toBeGreaterThan(480 * 3);
    expect(screen.getByRole('button', { name: 'Save to folder' })).not.toHaveAttribute('aria-disabled');
    expect(takeLine()).toHaveTextContent(/^Recording saved in this browserSend it to the host when you next join\.$/);
    await noViolations(container);
  });

  it('replaces nothing when Take 1 of another visit goes into the same folder', async () => {
    const { dir } = folder();
    const first = await recordTake(FIRST);
    press('Save to folder');
    await until(() => expect(row()).toHaveTextContent('in om-recordings'));
    first.unmount();
    vi.useRealTimers();

    await recordTake('2026-03-11T05:06:07.089Z');
    press('Save to folder');
    await until(() => expect(row()).toHaveTextContent('in om-recordings'));
    expect([...dir.files.keys()]).toEqual([
      `openmeet-solo-${SLUG}-take1_20260304T050610089Z.mp4`,
      `openmeet-solo-${SLUG}-take1_20260304T050610089Z.wav`,
      `openmeet-solo-${SLUG}-take1_20260311T050610089Z.mp4`,
      `openmeet-solo-${SLUG}-take1_20260311T050610089Z.wav`,
    ]);
  });

  it('changes nothing when the picker is cancelled', async () => {
    const { picker } = folder();
    picker.mockRejectedValue(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
    await recordTake();
    press('Save to folder');
    await until(() => expect(screen.getByRole('button', { name: 'Save to folder' })).not.toHaveAttribute('aria-disabled'));
    expect(row()).toHaveTextContent(/^Take 1 · 00:05 · not in a folder yet$/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  const named = (name: string) => Object.assign(new Error(name), { name });
  /** A folder whose files fail at one step, with the error the browser gives there. */
  function failing(at: 'createWritable' | 'write' | 'close', name: string) {
    const dir = fakeFolder();
    const open = dir.getFileHandle.bind(dir);
    dir.getFileHandle = async (file, opts) => {
      const handle = await open(file, opts);
      return {
        ...handle,
        async createWritable() {
          if (at === 'createWritable') throw named(name);
          const stream = await handle.createWritable();
          return { ...stream, [at]: () => Promise.reject(named(name)) };
        },
      };
    };
    return dir;
  }

  it.each([
    ['refuses to open a file', () => failing('createWritable', 'NotAllowedError'), []],
    ['is full', () => failing('write', 'QuotaExceededError'), []],
    ['can no longer read the recording', () => failing('write', 'NotFoundError'), []],
    // What was written may stay: the next save replaces it.
    ['fails to close the file', () => failing('close', 'QuotaExceededError'), [`openmeet-solo-${SLUG}-take1_20260304T050610089Z.mp4`]],
    // Not a cancelled picker, although the name is the same.
    ['blocks the file at its close', () => failing('close', 'AbortError'), [`openmeet-solo-${SLUG}-take1_20260304T050610089Z.mp4`]],
  ])('says so and keeps the row when the folder %s', async (_what, make, left) => {
    const { dir, picker } = folder();
    const bad = make();
    picker.mockResolvedValueOnce(bad);
    const { container } = await recordTake(FIRST);
    press('Save to folder');
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent(FAILED));
    expect(row()).toHaveTextContent(/^Take 1 · 00:05 · not in a folder yet$/);
    expect([...bad.files.keys()]).toEqual(left);
    expect(screen.getAllByRole('link', { name: /^Download/ })).toHaveLength(2);

    // Another folder works, and the sentence goes.
    press('Save to folder');
    await until(() => expect(row()).toHaveTextContent('in om-recordings'));
    expect(dir.files.size).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
    await noViolations(container);
  });

  it('says so too when the folder does not let the empty file be taken away', async () => {
    const { picker } = folder();
    const bad = failing('createWritable', 'NotAllowedError');
    bad.removeEntry = () => Promise.reject(named('NoModificationAllowedError'));
    picker.mockResolvedValue(bad);
    await recordTake();
    press('Save to folder');
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent(FAILED));
    expect(screen.getByRole('button', { name: 'Save to folder' })).not.toHaveAttribute('aria-disabled');
  });

  it('takes back every warning about a take this browser did not keep once it is in a folder', async () => {
    stubBrowser({ storage: false });
    folder();
    await recordTake();
    expect(takeLine()).toHaveTextContent('Not saved in this browser');
    expect(takeLine()).toHaveTextContent('Download the files now: they are lost when this tab closes.');
    expect(screen.getByRole('alert')).toHaveTextContent('This browser isn’t keeping this recording.');
    expect(asksBeforeLeaving()).toBe(true);

    press('Save to folder');
    await until(() => expect(row()).toHaveTextContent('in om-recordings'));
    expect(takeLines()).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(asksBeforeLeaving()).toBe(false);
  });

  it('keeps the warning and the question while another take is only in this tab', async () => {
    stubBrowser({ storage: false });
    folder();
    await recordTake();
    await recordAnother();
    fireEvent.click(screen.getAllByRole('button', { name: 'Save to folder' })[1]!);
    await until(() => expect(row(2)).toHaveTextContent('in om-recordings'));
    expect(row(1)).toHaveTextContent('not in a folder yet');
    expect(takeLine()).toHaveTextContent('Not saved in this browser');
    expect(asksBeforeLeaving()).toBe(true);

    fireEvent.click(screen.getAllByRole('button', { name: 'Save to folder' })[0]!);
    await until(() => expect(row(1)).toHaveTextContent('in om-recordings'));
    expect(takeLines()).toEqual([]);
    expect(asksBeforeLeaving()).toBe(false);
  });

  it('does not say saved about the last take while an earlier one is only in this tab', async () => {
    stubBrowser({ storage: false });
    folder();
    await recordTake();
    vi.stubGlobal('navigator', { ...navigator, storage: { getDirectory: async () => root } });
    await recordAnother();
    expect(takeLine()).toHaveTextContent('Not saved in this browser');
    expect(takeLine()).not.toHaveTextContent('Recording saved in this browser');
    expect(asksBeforeLeaving()).toBe(true);

    fireEvent.click(screen.getAllByRole('button', { name: 'Save to folder' })[0]!);
    await until(() => expect(row(1)).toHaveTextContent('in om-recordings'));
    expect(takeLine()).toHaveTextContent('Recording saved in this browser');
    expect(asksBeforeLeaving()).toBe(false);
  });

  /** The first piece of the picture reaches this browser's storage, then the recorder fails to stop. */
  async function failAfterOnePiece() {
    await act(async () => FakeMediaRecorder.made[0]!.ondataavailable?.({ data: new Blob([new Uint8Array(16)]) }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    const camera = [...root.entries.values()].find((d) => /^openmeet-backup-solo-\d/.test(d.name!));
    if (camera) await until(() => expect([...(camera as FakeDirectoryHandle).entries.keys()]).toContain('000000.part'));
    FakeMediaRecorder.failStop = true;
    press('Stop');
    await until(() => expect(row()).toBeInTheDocument());
  }

  it.each([
    ['this browser keeps nothing', false],
    ['a part of it reached this browser’s storage', true],
  ])('says only that no file could be saved for a take without one, when %s', async (_what, storage) => {
    stubBrowser({ pcm: false, storage });
    folder();
    const { container } = await openSolo();
    await settle();
    await startTake();
    await failAfterOnePiece();
    expect(row()).toHaveTextContent(/^Take 1 · 00:05 · no file could be saved$/);
    expect(row().querySelector('svg')).toHaveClass('text-warn');
    expect(screen.queryByRole('link', { name: /^Download/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save to folder' })).toBeNull();
    // Nothing to download, so nothing asks for it.
    expect(takeLines()).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(asksBeforeLeaving()).toBe(false);
    expect(filled()).toEqual(['Record another take']);
    await noViolations(container);
  });

  it('says that the video is missing, also once the sound is in a folder', async () => {
    folder();
    await openSolo();
    await settle();
    await startTake();
    await failAfterOnePiece();
    expect(row()).toHaveTextContent(/^Take 1 · 00:05 · the video is missing · not in a folder yet$/);
    expect(takeLine()).toHaveTextContent('Not saved in this browser');

    press('Save to folder');
    await until(() => expect(row()).toHaveTextContent(/^Take 1 · 00:05 · the video is missing · in om-recordings$/));
    expect(row().querySelector('svg')).toHaveClass('text-warn');
    expect(takeLines()).toEqual([]);
  });

  it('misses no video in a take that had no picture', async () => {
    stubBrowser({ stream: fakeStream(false) });
    await openSolo();
    await settle();
    await startTake();
    await failAfterOnePiece();
    expect(row()).toHaveTextContent(/^Take 1 · 00:05 · not in a folder yet$/);
  });
});

describe('a take that cannot start or loses a device', () => {
  const START_ALERT = 'Recording could not start. Check your camera and microphone, then try again.';
  const DEVICE_ALERT = 'Your microphone or camera stopped. Press Stop to keep what was recorded.';

  it('stops the camera recorder, lists no take and offers Start recording when the microphone cannot be captured', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', EndedTrackProcessor);
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent(START_ALERT));

    expect(FakeMediaRecorder.made).toHaveLength(1);
    expect(FakeMediaRecorder.made.every((r) => r.state === 'inactive')).toBe(true);
    expect(screen.getByRole('button', { name: 'Start recording' })).not.toHaveAttribute('aria-disabled');
    expect(takeLines()).toEqual([]);
    expect(screen.queryByText('Take 1')).toBeNull();
    expect(screen.getByLabelText('Camera')).toBeEnabled();
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
  });

  it('keeps no recorder of a failed start to stop again when the page is left', async () => {
    const stop = vi.spyOn(BackupRecorder.prototype, 'stop');
    vi.stubGlobal('MediaStreamTrackProcessor', EndedTrackProcessor);
    const view = await openSolo();
    await settle();
    await startTake();
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent(START_ALERT));
    const stopped = stop.mock.calls.length;
    view.unmount();
    expect(stop).toHaveBeenCalledTimes(stopped);
    stop.mockRestore();
  });

  it('returns to Record when the camera recorder cannot start', async () => {
    FakeMediaRecorder.failStart = true;
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent(START_ALERT));
    expect(screen.getByRole('button', { name: 'Start recording' })).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText('Take 1')).toBeNull();
  });

  it('takes the start alert away at the next Record', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', EndedTrackProcessor);
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent(START_ALERT));
    press('Start recording');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tells the guest when the microphone dies mid-take, and keeps the take stoppable', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', DyingTrackProcessor);
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent(DEVICE_ALERT));
    expect(screen.getByRole('button', { name: 'Stop' })).not.toHaveAttribute('aria-disabled');
    expect(takeLine()).toHaveTextContent('Recording. Press Stop when you’re done.');
    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());
  });

  it('stops both recorders when the page is left during a take', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', OpenTrackProcessor);
    const view = await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    expect(FakeMediaRecorder.made[0]!.state).toBe('recording');
    view.unmount();
    expect(FakeMediaRecorder.made[0]!.state).toBe('inactive');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(OpenTrackProcessor.cancelled).toBe(1);
  });
});

describe('a browser that cannot keep the recording', () => {
  beforeEach(() => stubBrowser({ storage: false }));

  it('warns during the take, says it is not saved after Stop, and asks before the page is left', async () => {
    await openSolo();
    await settle();
    const early = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(early);
    expect(early.defaultPrevented).toBe(false);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Start recording');
    const counting = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(counting);
    expect(counting.defaultPrevented).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    await until(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'This browser isn’t keeping this recording. When you stop, download the files before you close this tab.'
      )
    );
    // This alert stands in place of the line about the only copy.
    expect(screen.queryByText(ONLY_COPY)).toBeNull();
    expect(takeLine()).toHaveTextContent('Recording. Press Stop when you’re done.');
    const recording = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(recording);
    expect(recording.defaultPrevented).toBe(true);

    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Download video' })).toBeInTheDocument();
    expect(takeLine()).toHaveTextContent('Not saved in this browser');
    expect(takeLine()).toHaveTextContent('Download the files now: they are lost when this tab closes.');
    const after = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(true);

    press('Record another take');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    await until(() => expect(screen.getByRole('alert')).toBeInTheDocument());
  });

  it('clears the warning when the next take starts in a browser that keeps it', async () => {
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());
    expect(screen.getByRole('alert')).toBeInTheDocument();

    vi.stubGlobal('navigator', { ...navigator, storage: { getDirectory: async () => root } });
    press('Record another take');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    await until(() => expect(screen.queryByRole('alert')).toBeNull());
    press('Stop');
    await until(() => expect(screen.getByText('Take 2')).toBeInTheDocument());
    expect(screen.queryByRole('alert')).toBeNull();
    // Take 1 is still only in this tab.
    expect(takeLine()).toHaveTextContent('Not saved in this browser');
  });
});

describe('while a take records', () => {
  it('keeps the capture as it is: no new camera, and the pickers are off', async () => {
    await openSolo();
    await settle();
    const trouble = screen.getByText('Trouble with camera or mic?').closest('details')!;
    expect(trouble.open).toBe(false);
    fireEvent.click(trouble.querySelector('summary')!);
    const adv = screen.getByText('Advanced').closest('details')!;
    fireEvent.click(adv.querySelector('summary')!);
    const camera = screen.getByLabelText('Camera') as HTMLSelectElement;
    expect(camera).toBeEnabled();
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    const pickers = () => [
      screen.getByLabelText('Camera'),
      screen.getByLabelText('Microphone'),
      screen.getByLabelText('Recording bitrate'),
      ...['Quality', 'Shape', 'Frame rate'].flatMap((name) =>
        within(screen.getByRole('radiogroup', { name })).getAllByRole('radio')
      ),
    ];

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Start recording');
    for (const p of pickers()) expect(p).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Use microphone only' })).toHaveAttribute('aria-disabled', 'true');
    // Counted from the press: a change made during the count is refused too.
    fireEvent.change(camera, { target: { value: 'cam2' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    await until(() => expect(dirNames()).toHaveLength(2));
    fireEvent.change(camera, { target: { value: 'cam2' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    // The buttons over the preview stay: off records silence or a black picture.
    expect(screen.getByRole('button', { name: 'Turn off microphone' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Turn off camera' })).toBeEnabled();

    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());
    for (const p of pickers()) expect(p).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Use microphone only' })).not.toHaveAttribute('aria-disabled');
    fireEvent.change(camera, { target: { value: 'cam2' } });
    await until(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
  });

  it('takes no new camera until the recorders have answered the stop', async () => {
    await openSolo();
    await settle();
    fireEvent.click(screen.getByText('Trouble with camera or mic?').closest('summary')!);
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    FakeMediaRecorder.holdStop = true;
    press('Stop');
    const camera = screen.getByLabelText('Camera');
    fireEvent.change(camera, { target: { value: 'cam2' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    await act(async () => FakeMediaRecorder.made[0]!.answer());
    await until(() => expect(row()).toBeInTheDocument());
    fireEvent.change(camera, { target: { value: 'cam2' } });
    await until(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
  });

  it('releases the lock when Cancel is pressed during the count', async () => {
    await openSolo();
    await settle();
    fireEvent.click(screen.getByText('Trouble with camera or mic?').closest('summary')!);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Start recording');
    expect(screen.getByLabelText('Camera')).toBeDisabled();
    press('Cancel');
    expect(screen.getByLabelText('Camera')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Use microphone only' })).not.toHaveAttribute('aria-disabled');
  });
});

describe('takes kept in this browser', () => {
  const STORED = 1700000000000;
  const when = new Date(STORED).toLocaleString();
  const keep = async (...names: string[]) =>
    vi
      .spyOn(await import('@/lib/backup-recorder'), 'findBackups')
      .mockResolvedValue(names.map((n) => new File([new Uint8Array(2048)], n, { lastModified: STORED })));

  afterEach(() => vi.restoreAllMocks());

  it('lists them on the record-alone page with Download and Delete, and no Send to host', async () => {
    await keep(`openmeet-backup-solo-${STORED}-${SLUG}.mp4`, `openmeet-backup-solo-audio-${STORED}-${SLUG}.wav`);
    await openSolo();
    expect(await screen.findByRole('heading', { name: 'Backups on this device' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Recordings kept in this browser. To send one to the host, go to the room while they’re there and press Send to host. The browser can delete them, so download what you need soon.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText(`Recorded alone (MP4) from ${when} in room ${SLUG}`)).toBeInTheDocument();
    expect(screen.getByText(`Recorded alone (WAV) from ${when} in room ${SLUG}`)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: `Download recording made alone (MP4) from ${when} in room ${SLUG}` })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: `Delete recording made alone (WAV) from ${when} in room ${SLUG}` })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Send to host/ })).toBeNull();
  });

  // No Send to host stands on these in any lobby.
  it.each([
    ['this browser made as a host', `openmeet-backup-host-${STORED}-${SLUG}.mp4`, 'isFinalized', 'openMeet or the browser'],
    ['this browser made as a host in a take that broke off', `openmeet-backup-host-${STORED}-${SLUG}.mp4`, null, 'The browser'],
    ['of a screen shared as a host', `openmeet-backup-screen-${STORED}-${SLUG}.mp4`, 'isFinalized', 'openMeet or the browser'],
    ['the host has', `openmeet-backup-solo-${STORED}-${SLUG}.mp4`, 'isDelivered', 'The browser'],
  ] as const)('does not say how to send a copy %s', async (_what, name, mark, who) => {
    await keep(name);
    if (mark) vi.spyOn(await import('@/lib/backup-recorder'), mark).mockResolvedValue(true);
    await openSolo();
    expect(
      await screen.findByText(`Recordings kept in this browser. ${who} can delete them, so download what you need soon.`)
    ).toBeInTheDocument();
  });

  it('stays out of the check page', async () => {
    await keep(`openmeet-backup-solo-${STORED}-${SLUG}.mp4`);
    await openSolo('?check=1');
    expect(screen.queryByRole('heading', { name: 'Backups on this device' })).toBeNull();
  });

  it('reads Recorded alone in the ordinary lobby, where it can be sent to the host', async () => {
    await keep(`openmeet-backup-solo-${STORED}-${SLUG}.mp4`, `openmeet-backup-${STORED}-${SLUG}.mp4`);
    await openSolo('');
    fireEvent.click(await screen.findByRole('button', { name: 'Safety copies in this browser (2)' }));
    const day = new Date(STORED).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    expect(screen.getByText(`Recorded alone, video from ${day}`)).toBeInTheDocument();
    expect(screen.getByText(`Video from ${day}`)).toBeInTheDocument();
    // Only the take from a call is chosen by itself.
    expect(screen.getByRole('button', { name: `Send to host: recorded alone, video from ${day}` })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: `Send to host: video from ${day}` })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('the teleprompter on the record-alone page', () => {
  const SCRIPT = 'Welcome to the show.';
  const KEY = `om_prompter_${SLUG}`;
  // The describe above restores every mock, which empties the lock's release.
  beforeEach(() => wakeLock.release.mockResolvedValue(undefined));
  afterEach(() => localStorage.removeItem(KEY));

  it('opens and closes from its button, and keeps the typed script for the room', async () => {
    await openSolo();
    const button = screen.getByRole('button', { name: 'Teleprompter' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(button.className).toMatch(/(^|\s)min-h-11(\s|$)/);
    expect(screen.queryByPlaceholderText(/Paste your script/)).toBeNull();

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByPlaceholderText(/Paste your script/), { target: { value: SCRIPT } });
    expect(localStorage.getItem(KEY)).toBe(SCRIPT);

    fireEvent.click(button);
    expect(screen.queryByPlaceholderText(/Paste your script/)).toBeNull();
    expect(button).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: 'Close teleprompter' }));
    expect(screen.queryByPlaceholderText(/Paste your script/)).toBeNull();
    expect(button).toHaveAttribute('aria-pressed', 'false');
  });

  it('draws the panel inside a fixed full-screen wrapper that lets clicks through', async () => {
    await openSolo();
    press('Teleprompter');
    const wrapper = screen.getByRole('button', { name: 'Close teleprompter' }).closest('.fixed')!;
    expect(wrapper.className).toMatch(/(^|\s)inset-0(\s|$)/);
    expect(wrapper.className).toMatch(/(^|\s)pointer-events-none(\s|$)/);
    expect(wrapper.firstElementChild!.contains(screen.getByPlaceholderText(/Paste your script/))).toBe(true);
  });

  it('leaves a take in progress alone while it is opened and closed', async () => {
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    const made = FakeMediaRecorder.made.length;
    const calls = getUserMedia.mock.calls.length;

    press('Teleprompter');
    fireEvent.change(screen.getByPlaceholderText(/Paste your script/), { target: { value: SCRIPT } });
    press('Close teleprompter');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(FakeMediaRecorder.made).toHaveLength(made);
    expect(FakeMediaRecorder.made.every((r) => r.state === 'recording')).toBe(true);
    expect(getUserMedia).toHaveBeenCalledTimes(calls);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  });

  it('is not on the ordinary lobby, the check page, the host line or a browser that cannot record', async () => {
    const plain = await openSolo('');
    expect(screen.queryByRole('button', { name: 'Teleprompter' })).toBeNull();
    plain.unmount();

    const check = await openSolo('?check=1');
    expect(screen.queryByRole('button', { name: 'Teleprompter' })).toBeNull();
    check.unmount();

    const alone = await openSolo();
    expect(screen.getByRole('button', { name: 'Teleprompter' })).toBeInTheDocument();
    alone.unmount();

    localStorage.setItem(`om_host_${SLUG}`, 'host-tok');
    const host = await openSolo();
    expect(screen.queryByRole('button', { name: 'Teleprompter' })).toBeNull();
    host.unmount();
    localStorage.removeItem(`om_host_${SLUG}`);

    stubBrowser({ recorder: false });
    await openSolo();
    expect(screen.queryByRole('button', { name: 'Teleprompter' })).toBeNull();
  });
});
