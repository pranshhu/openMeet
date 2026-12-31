import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { RECORD_COUNTDOWN_S } from '@openmeet/protocol';
import { RoomView } from '@/components/RoomView';
import { cameraVideoBps, chooseBitrate, DEFAULT_BITRATE_ID } from '@/lib/quality';
import { FakeDirectoryHandle } from './fake-opfs';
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

/** Press Record and let the count run out. Fake time stays installed. */
async function startTake() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  press('Record');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
  });
}

beforeEach(() => {
  root = new FakeDirectoryHandle('root');
  FakeMediaRecorder.made = [];
  FakeMediaRecorder.failStop = false;
  FakeMediaRecorder.failStart = false;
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
  window.history.replaceState({}, '', '/');
  localStorage.removeItem(`om_host_${SLUG}`);
  localStorage.removeItem('om_bitrate');
  chooseBitrate(DEFAULT_BITRATE_ID);
});

describe('the record-alone link', () => {
  it('shows the solo lobby with a Record button and joins nothing', async () => {
    await openSolo();
    expect(screen.getByRole('heading', { name: 'Record on your own' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'You’re not in the room, and nobody sees or hears you. Record yourself here and send the files to the host later.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the room' })).toHaveAttribute('href', `/r/${SLUG}/`);
    expect(
      screen.getByText(
        'Only you are recorded, in this browser. Nothing leaves this device while you record. Afterwards you choose whether to send it to the host.'
      )
    ).toBeInTheDocument();
    const record = screen.getByRole('button', { name: 'Record' });
    expect(record).toBeEnabled();
    expect(record.className).toMatch(/(^|\s)min-h-11(\s|$)/);

    expect(screen.queryByRole('button', { name: 'Join now' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Your name' })).toBeNull();
    expect(screen.queryByText(/The host (can|may) record this call/i)).toBeNull();
    expect(screen.getByLabelText('Microphone')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Audio' })).toBeNull();
    expect(join).not.toHaveBeenCalled();
  });

  it('keeps the producer lobby for ?producer=1 and the check page when ?solo is absent', async () => {
    const producer = await openSolo('?solo=1&producer=1');
    expect(screen.getByRole('heading', { name: 'Join as a producer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    producer.unmount();

    const present = await openSolo('?solo=1&present=1');
    expect(screen.getByRole('heading', { name: 'Ready to present?' })).toBeInTheDocument();
    present.unmount();

    const check = await openSolo('?check=1');
    expect(screen.getByText('Check your setup')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    check.unmount();

    await openSolo('?solo=1&check=1');
    expect(screen.getByRole('heading', { name: 'Record on your own' })).toBeInTheDocument();
  });

  it('still looks the room up first: an unknown room says that the link does not work', async () => {
    state = { ...state, phase: 'not-found' };
    await openSolo();
    expect(screen.getByText('This room link doesn’t work')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('keeps Record off until the preview is up', async () => {
    getUserMedia.mockReturnValue(new Promise(() => {}));
    await openSolo();
    expect(screen.getByRole('button', { name: 'Record' })).toBeDisabled();
  });

  it('says which browsers cannot record, and offers no Record button there', async () => {
    stubBrowser({ recorder: false });
    await openSolo();
    expect(
      screen.getByText('This browser can’t record. Open this link in Chrome or Edge on a computer.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
    // The lobby's own line about being recorded in a call does not apply here.
    expect(screen.queryByText(/can’t record you/)).toBeNull();
  });

  it('tells the host’s own browser to use the room, with no Record button', async () => {
    localStorage.setItem(`om_host_${SLUG}`, 'host-tok');
    await openSolo();
    expect(
      screen.getByText('This link is for guests. To record on your own, go to the room and press Continue alone.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
  });
});

/** The page's status lines about a take: its count, the recording or where it was kept. The preview has one of its own. */
const takeLines = () =>
  screen.queryAllByRole('status').filter((line) => /Recording|[Ss]aved in this browser/.test(line.textContent ?? ''));
const takeLine = () => {
  const lines = takeLines();
  expect(lines).toHaveLength(1);
  return lines[0]!;
};

describe('recording alone', () => {
  it('counts down, then records into two directories named for the room', async () => {
    await openSolo();
    await settle();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Record');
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
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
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
    press('Record');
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
    press('Record');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    press('Cancel');
    expect(screen.getByRole('button', { name: 'Record' })).toBeEnabled();
    expect(takeLines()).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_COUNTDOWN_S * 1000);
    });
    expect(FakeMediaRecorder.made).toHaveLength(0);
    expect(dirNames()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Record' })).toBeEnabled();
  });

  it('keeps wake lock held from the end of the count to the end of the stop', async () => {
    await openSolo();
    await settle();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Record');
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
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    press('Stop');
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());

    expect(screen.getByRole('link', { name: 'Download video' })).toHaveAttribute('download', `openmeet-solo-${SLUG}-take1.mp4`);
    expect(screen.getByRole('link', { name: 'Download audio (WAV)' })).toHaveAttribute(
      'download',
      `openmeet-solo-${SLUG}-take1.wav`
    );
    expect(screen.getByRole('link', { name: 'Download video' })).toHaveAttribute('href', expect.stringMatching(/^blob:take-/));
    expect(takeLine()).toHaveTextContent(
      'Saved in this browser. To send it to the host, go to the room while they’re there, press Send to host on it, and join.'
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Record another take' })).toBeEnabled();

    // Saved takes may be left without asking.
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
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
    expect(takeLine()).toHaveTextContent('Not saved in this browser.');
    expect(screen.getByRole('button', { name: 'Record another take' })).toBeEnabled();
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
    expect(takeLine()).toHaveTextContent('Not saved in this browser.');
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
      `openmeet-solo-${SLUG}-take1.mp4`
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
      `openmeet-solo-${SLUG}-take2.mp4`
    );
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it('lets the browser take back the links when the page is left', async () => {
    const view = await openSolo();
    await settle();
    await startTake();
    await until(() => expect(dirNames()).toHaveLength(2));
    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());
    view.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });
});

describe('a take that cannot start or loses a device', () => {
  const START_ALERT = 'Recording could not start. Check your camera and microphone, then press Record again.';
  const DEVICE_ALERT = 'Your microphone or camera stopped. Press Stop to keep what was recorded.';

  it('stops the camera recorder, lists no take and offers Record when the microphone cannot be captured', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', EndedTrackProcessor);
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent(START_ALERT));

    expect(FakeMediaRecorder.made).toHaveLength(1);
    expect(FakeMediaRecorder.made.every((r) => r.state === 'inactive')).toBe(true);
    expect(screen.getByRole('button', { name: 'Record' })).toBeEnabled();
    expect(takeLines()).toEqual([]);
    expect(screen.queryByText('Take 1')).toBeNull();
    expect(screen.getByLabelText('Camera')).toBeEnabled();
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
  });

  it('keeps no recorder of a failed start to stop again when the page is left', async () => {
    const { BackupRecorder } = await import('@/lib/backup-recorder');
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
    expect(screen.getByRole('button', { name: 'Record' })).toBeEnabled();
    expect(screen.queryByText('Take 1')).toBeNull();
  });

  it('takes the start alert away at the next Record', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', EndedTrackProcessor);
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent(START_ALERT));
    press('Record');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('tells the guest when the microphone dies mid-take, and keeps the take stoppable', async () => {
    vi.stubGlobal('MediaStreamTrackProcessor', DyingTrackProcessor);
    await openSolo();
    await settle();
    await startTake();
    await until(() => expect(screen.getByRole('alert')).toHaveTextContent(DEVICE_ALERT));
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled();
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
    press('Record');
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
    expect(takeLine()).toHaveTextContent('Recording. Press Stop when you’re done.');
    const recording = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(recording);
    expect(recording.defaultPrevented).toBe(true);

    press('Stop');
    await until(() => expect(screen.getByText('Take 1')).toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Download video' })).toBeInTheDocument();
    expect(takeLine()).toHaveTextContent(
      'Not saved in this browser. Download the files now: they are lost when this tab closes.'
    );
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
    expect(takeLine()).toHaveTextContent('Saved in this browser.');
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
    press('Record');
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

  it('releases the lock when Cancel is pressed during the count', async () => {
    await openSolo();
    await settle();
    fireEvent.click(screen.getByText('Trouble with camera or mic?').closest('summary')!);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    press('Record');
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
