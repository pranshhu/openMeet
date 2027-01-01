import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  bindHostGuestChannel,
  syncCallCopies,
  CALL_COPY_MAX_FILES,
  CALL_COPY_MAX_PER_PEER,
  allWriters,
  collectCallCopies,
  collectFileChecks,
  endHostRecording,
  CALL_COPY_CHECKPOINT_MS,
  type RecordingHandles,
} from '@/hooks/recording-controller';
import { RECORDING_AUDIO_BPS } from '@openmeet/protocol';

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static supported: (m: string) => boolean = () => true;
  static isTypeSupported = (m: string) => FakeMediaRecorder.supported(m);
  static tailBytes = 0;

  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  state = 'inactive';

  constructor(public stream: MediaStream, public opts: { mimeType?: string; audioBitsPerSecond?: number }) {
    FakeMediaRecorder.instances.push(this);
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    if (FakeMediaRecorder.tailBytes) this.emit(FakeMediaRecorder.tailBytes);
    this.onstop?.();
  }
  emit(bytes: number) {
    const data = { size: bytes, arrayBuffer: async () => new ArrayBuffer(bytes) } as unknown as Blob;
    this.ondataavailable?.({ data });
  }
}

function fakeDir() {
  const files = new Map<string, { write: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>();
  const removeEntry = vi.fn().mockResolvedValue(undefined);
  const dir = {
    getFileHandle: vi.fn(async (name: string) => {
      const file = { write: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined) };
      files.set(name, file);
      return { name, createWritable: async () => file };
    }),
    removeEntry,
  };
  return { dir, files, removeEntry };
}

const track = () => ({ kind: 'audio', readyState: 'live' }) as unknown as MediaStreamTrack;
const peer = (peerId: string, t: MediaStreamTrack | null = track(), name?: string) => ({
  peerId,
  stream: t ? new MediaStream([t]) : null,
  ...(name !== undefined ? { name } : {}),
});
const handles = (dir: unknown): RecordingHandles => ({ recordingId: 'rec', dir: dir as never, hostStartMs: 1_000 });
const opened = (h: RecordingHandles) => Promise.all((h.callCopies ?? []).map((c) => c.opened));
const finished = (h: RecordingHandles) => Promise.all((h.callCopies ?? []).map((c) => c.finished));
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('syncCallCopies', () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.supported = () => true;
    FakeMediaRecorder.tailBytes = 0;
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder;
  });

  afterEach(() => {
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    vi.restoreAllMocks();
  });

  it('a peer with a live audio track gets one file and one audio-only recorder', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    const t = track();
    const p = peer('p1', t);
    syncCallCopies(h, [p]);
    await opened(h);

    expect(files.size).toBe(1);
    expect(files.has('call1_rec.m4a')).toBe(true);
    expect(FakeMediaRecorder.instances.length).toBe(1);
    const mr = FakeMediaRecorder.instances[0]!;
    expect(mr.stream.getTracks()).toEqual([t]);
    expect(mr.opts.mimeType).toBe('audio/mp4;codecs=mp4a.40.2');

    mr.emit(10);
    await tick();
    mr.emit(6);
    await tick();
    const file = files.get('call1_rec.m4a')!;
    expect(file.write.mock.calls.map((c) => c[0].position)).toEqual([0, 10]);
    expect(file.write.mock.calls.map((c) => c[0].data.byteLength)).toEqual([10, 6]);
  });

  it('the blob the recorder hands over at stop is written before the file is closed', async () => {
    FakeMediaRecorder.tailBytes = 7;
    const { dir, files } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    FakeMediaRecorder.instances[0]!.emit(10);
    await tick();
    syncCallCopies(h, []);
    await finished(h);
    const file = files.get('call1_rec.m4a')!;
    expect(file.write.mock.calls.map((c) => [c[0].position, c[0].data.byteLength])).toEqual([[0, 10], [10, 7]]);
    expect(file.write.mock.invocationCallOrder[1]!).toBeLessThan(file.close.mock.invocationCallOrder[0]!);
  });

  it('a running copy is committed to its file every checkpoint, and no more once it ends', async () => {
    // Removal that must fail this test: the interval set in openCallCopy, or its
    // clearInterval in finishCallCopy.
    vi.useFakeTimers();
    try {
      const { dir, files } = fakeDir();
      const h = handles(dir);
      syncCallCopies(h, [peer('p1')]);
      await opened(h);
      const file = files.get('call1_rec.m4a')!;
      expect(file.close).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(CALL_COPY_CHECKPOINT_MS);
      expect(file.close).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(CALL_COPY_CHECKPOINT_MS);
      expect(file.close).toHaveBeenCalledTimes(2);

      syncCallCopies(h, []);
      await finished(h);
      const closes = file.close.mock.calls.length;
      await vi.advanceTimersByTimeAsync(3 * CALL_COPY_CHECKPOINT_MS);
      expect(file.close).toHaveBeenCalledTimes(closes);
    } finally {
      vi.useRealTimers();
    }
  });

  it('when only WebM is supported the file is call1_rec.webm', async () => {
    FakeMediaRecorder.supported = (m) => m.startsWith('audio/webm');
    const { dir, files } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);

    expect(files.has('call1_rec.webm')).toBe(true);
    expect(files.size).toBe(1);
  });

  it('a call copy is encoded at the recorder’s audio bitrate', async () => {
    const { dir } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    expect(FakeMediaRecorder.instances[0]!.opts.audioBitsPerSecond).toBe(RECORDING_AUDIO_BPS);
  });

  it('with no AAC encoder but Opus in MP4 (a Linux host) the file is call1_rec.m4a', async () => {
    FakeMediaRecorder.supported = (m) => m !== 'audio/mp4;codecs=mp4a.40.2';
    const { dir, files } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    expect([...files.keys()]).toEqual(['call1_rec.m4a']);
    expect(FakeMediaRecorder.instances[0]!.opts.mimeType).toBe('audio/mp4;codecs=opus');
  });

  it('with take: 2 on the handles the file is call1_rec_take2.m4a', async () => {
    const { dir, files } = fakeDir();
    const h: RecordingHandles = { ...handles(dir), take: 2 };
    syncCallCopies(h, [peer('p1')]);
    await opened(h);

    expect(files.has('call1_rec_take2.m4a')).toBe(true);
  });

  it('calling syncCallCopies twice in a row with the same peer object opens ONE file and builds ONE recorder', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    const p = peer('p1');
    syncCallCopies(h, [p]);
    syncCallCopies(h, [p]);
    await opened(h);

    expect(files.size).toBe(1);
    expect(FakeMediaRecorder.instances.length).toBe(1);
  });

  it('the same peerId with a different track opens call2_rec.m4a and finishes the first', async () => {
    const { dir, files, removeEntry } = fakeDir();
    const h = handles(dir);
    const t1 = track();
    syncCallCopies(h, [peer('p1', t1)]);
    await opened(h);
    const mr1 = FakeMediaRecorder.instances[0]!;
    mr1.emit(10);
    await tick();

    const t2 = track();
    syncCallCopies(h, [peer('p1', t2)]);
    await opened(h);
    await finished(h);

    expect(files.has('call2_rec.m4a')).toBe(true);
    expect(mr1.state).toBe('inactive');
    const file1 = files.get('call1_rec.m4a')!;
    expect(file1.close).toHaveBeenCalledTimes(1);
    expect(removeEntry).not.toHaveBeenCalled();
    const mr2 = FakeMediaRecorder.instances[1]!;
    expect(mr2.state).toBe('recording');

    // Calling again with t2 does not open another file
    syncCallCopies(h, [peer('p1', t2)]);
    expect(files.size).toBe(2);

    // A 3rd track finishes the 2nd copy and opens call3_rec.m4a
    const t3 = track();
    mr2.emit(10);
    await tick();
    syncCallCopies(h, [peer('p1', t3)]);
    await opened(h);
    await finished(h);

    expect(files.has('call3_rec.m4a')).toBe(true);
    expect(mr2.state).toBe('inactive');
    const file2 = files.get('call2_rec.m4a')!;
    expect(file2.close).toHaveBeenCalledTimes(1);
  });

  it('the same peer cycling tracks t1 -> t2 -> t1 opens only two files', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    const t1 = track();
    const t2 = track();
    syncCallCopies(h, [peer('p1', t1)]);
    await opened(h);
    syncCallCopies(h, [peer('p1', t2)]);
    await opened(h);
    expect(files.size).toBe(2);

    syncCallCopies(h, [peer('p1', t1)]);
    await opened(h);
    expect(files.size).toBe(2);
    expect(h.callCopies?.length).toBe(2);
  });

  it('at the cap a peer whose stream is gone has its file closed whatever its place in the list', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const peers = Array.from({ length: CALL_COPY_MAX_FILES }, (_, i) => peer(`p${i}`));
    syncCallCopies(h, peers);
    await opened(h);

    const mr0 = FakeMediaRecorder.instances[0]!;
    const file0 = files.get('call1_rec.m4a')!;

    const pNew = peer('pNew');
    syncCallCopies(h, [pNew, peer('p0', null), ...peers.slice(1)]);
    await finished(h);

    expect(mr0.state).toBe('inactive');
    expect(file0.close).toHaveBeenCalledTimes(1);
  });

  it('a peer still in the list whose stream became null has its copy finished and no new file opened', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    const file1 = files.get('call1_rec.m4a')!;

    syncCallCopies(h, [peer('p1', null)]);
    await finished(h);

    expect(file1.close).toHaveBeenCalledTimes(1);
    expect(files.size).toBe(1);
  });

  it('a peer missing from the next call has its copy finished while another peer stays recording', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    const p2 = peer('p2');
    syncCallCopies(h, [peer('p1'), p2]);
    await opened(h);
    const [mr1, mr2] = FakeMediaRecorder.instances;
    const file1 = files.get('call1_rec.m4a')!;
    const file2 = files.get('call2_rec.m4a')!;

    syncCallCopies(h, [p2]);
    await finished(h);

    expect(mr1!.state).toBe('inactive');
    expect(file1.close).toHaveBeenCalledTimes(1);
    expect(mr2!.state).toBe('recording');
    expect(file2.close).not.toHaveBeenCalled();
  });

  it('nothing is opened when h.dir is unset, stream is null, track ended, no mime supported, or callCopiesClosed', async () => {
    const { dir, files } = fakeDir();

    // h.dir unset
    const hNoDir = handles(undefined);
    syncCallCopies(hNoDir, [peer('p1')]);
    expect(FakeMediaRecorder.instances.length).toBe(0);
    expect(hNoDir.callCopies).toBeUndefined();

    // stream null
    const hStreamNull = handles(dir);
    syncCallCopies(hStreamNull, [peer('p1', null)]);
    expect(FakeMediaRecorder.instances.length).toBe(0);

    // track ended
    const hEnded = handles(dir);
    const tEnded = { kind: 'audio', readyState: 'ended' } as unknown as MediaStreamTrack;
    syncCallCopies(hEnded, [peer('p1', tEnded)]);
    expect(FakeMediaRecorder.instances.length).toBe(0);

    // no candidate mime supported
    FakeMediaRecorder.supported = () => false;
    const hNoMime = handles(dir);
    syncCallCopies(hNoMime, [peer('p1')]);
    expect(FakeMediaRecorder.instances.length).toBe(0);
    expect(hNoMime.callCopies).toHaveLength(0);
    FakeMediaRecorder.supported = () => true;

    // callCopiesClosed is true
    const hClosed: RecordingHandles = { ...handles(dir), callCopiesClosed: true };
    syncCallCopies(hClosed, [peer('p1')]);
    expect(FakeMediaRecorder.instances.length).toBe(0);

    expect(files.size).toBe(0);
  });

  it('no more than CALL_COPY_MAX_FILES files are opened in one take', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const peers = Array.from({ length: CALL_COPY_MAX_FILES + 3 }, (_, i) => peer(`p${i}`));
    syncCallCopies(h, peers);
    await opened(h);

    expect(files.size).toBe(CALL_COPY_MAX_FILES);
    expect(h.callCopies?.length).toBe(CALL_COPY_MAX_FILES);
  });

  it('one guest presenting a new track over and over opens no more than its share', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < CALL_COPY_MAX_FILES + 3; i++) {
      syncCallCopies(h, [peer('p1')]);
      await opened(h);
    }
    await finished(h);
    expect(files.size).toBe(CALL_COPY_MAX_PER_PEER);
  });

  it('a peer at its share is refused while a second peer still gets a copy', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < CALL_COPY_MAX_PER_PEER; i++) {
      syncCallCopies(h, [peer('p1')]);
      await opened(h);
    }
    expect(files.size).toBe(CALL_COPY_MAX_PER_PEER);

    syncCallCopies(h, [peer('p1'), peer('p2')]);
    await opened(h);

    expect(files.size).toBe(CALL_COPY_MAX_PER_PEER + 1);
    expect(files.has(`call${CALL_COPY_MAX_PER_PEER + 1}_rec.m4a`)).toBe(true);
  });

  it('one peer’s share leaves files for four recorded guests inside the take limit', () => {
    expect(CALL_COPY_MAX_PER_PEER).toBe(12);
    expect(CALL_COPY_MAX_PER_PEER * 4).toBeLessThanOrEqual(CALL_COPY_MAX_FILES);
  });

  it('a refusal at the file limit is logged once for the take and sets callCopiesCapped', async () => {
    const { dir } = fakeDir();
    const h = handles(dir);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < CALL_COPY_MAX_PER_PEER; i++) {
      syncCallCopies(h, [peer('p1')]);
      await opened(h);
    }
    expect(warnSpy).not.toHaveBeenCalled();

    syncCallCopies(h, [peer('p1')]);
    syncCallCopies(h, [peer('p1')]);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect((warnSpy.mock.calls[0]![1] as Error).message).toMatch(/limit/);
    expect(h.callCopiesCapped).toBe(true);
  });

  it('a refusal at the take-wide limit is logged once for the take and sets callCopiesCapped', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // One copy each: no peer is anywhere near its own share.
    const peers = Array.from({ length: CALL_COPY_MAX_FILES }, (_, i) => peer(`p${i}`));
    syncCallCopies(h, peers);
    await opened(h);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(h.callCopiesCapped).toBeUndefined();

    syncCallCopies(h, [...peers, peer('late1')]);
    syncCallCopies(h, [...peers, peer('late2')]);
    await opened(h);

    expect(files.size).toBe(CALL_COPY_MAX_FILES);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect((warnSpy.mock.calls[0]![1] as Error).message).toMatch(/limit/);
    expect(h.callCopiesCapped).toBe(true);
  });

  it('reconnects under a new peerId each time open no more than the cap', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < CALL_COPY_MAX_FILES + 3; i++) {
      syncCallCopies(h, [peer(`p${i}`)]);
      await opened(h);
    }
    await finished(h);
    expect(files.size).toBe(CALL_COPY_MAX_FILES);
  });

  it('a copy that recorded nothing is removed when finished and one with bytes is not', async () => {
    const { dir, removeEntry } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1'), peer('p2')]);
    await opened(h);
    FakeMediaRecorder.instances[1]!.emit(10);
    await tick();

    syncCallCopies(h, []);
    await finished(h);

    expect(removeEntry.mock.calls).toEqual([['call1_rec.m4a']]);
  });

  it('a copy told to finish while its file is still opening starts no recorder and is removed', async () => {
    const { dir, removeEntry } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    syncCallCopies(h, []);
    await finished(h);

    expect(FakeMediaRecorder.instances.length).toBe(0);
    expect(removeEntry).toHaveBeenCalledWith('call1_rec.m4a');
  });

  describe('when the folder does not open a file by the end of the take', () => {
    /** Files like `match` open only once `opens` is called. */
    function slowDir(match: RegExp) {
      const base = fakeDir();
      let opens!: () => void;
      const waiting = new Promise<void>((r) => (opens = r));
      const getFileHandle = async (name: string) => {
        if (match.test(name)) await waiting;
        return base.dir.getFileHandle(name);
      };
      return { ...base, dir: { ...base.dir, getFileHandle }, opens };
    }
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('waits 10 s for a call copy, says nothing, and removes the empty file when it opens after all', async () => {
      // Removal that must fail this test: the limit on the wait for call copies.
      const { dir, files, removeEntry, opens } = slowDir(/^call1_/);
      const onWarn = vi.fn();
      const h = { ...handles(dir), onWarn };
      syncCallCopies(h, [peer('p1')]);
      const ended = vi.fn();
      void endHostRecording(h).then(ended);
      await vi.advanceTimersByTimeAsync(9_900);
      expect(ended).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(ended).toHaveBeenCalled();
      expect(onWarn).not.toHaveBeenCalled();

      opens();
      await finished(h);
      expect(FakeMediaRecorder.instances).toHaveLength(0);
      expect(files.get('call1_rec.m4a')!.close).not.toHaveBeenCalled();
      expect(removeEntry.mock.calls).toEqual([['call1_rec.m4a']]);
    });

    it('waits those 10 s once for a call copy and a guest’s camera file together, and names only the guest', async () => {
      // Removal that must fail this test: one limit for both waits.
      const { dir } = slowDir(/^(call1|guest-gita)_/);
      const onWarn = vi.fn();
      const h = { ...handles(dir), onWarn };
      syncCallCopies(h, [peer('p1', track(), 'Gita')]);
      const channel = { label: 'recording#g-0', readyState: 'open', send: vi.fn() } as unknown as RTCDataChannel;
      void bindHostGuestChannel(channel, h, 'p1', undefined, 'Gita');
      const ended = vi.fn();
      void endHostRecording(h).then(ended);
      await vi.advanceTimersByTimeAsync(9_900);
      expect(ended).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(ended).toHaveBeenCalled();
      expect(onWarn.mock.calls).toEqual([
        [
          'The folder did not open every file for Gita in time, so a file is missing or incomplete here. They may still have it in their own backup.',
          'guest-part',
          'Gita',
        ],
      ]);
    });

    it('names every guest whose file did not open', async () => {
      const { dir } = slowDir(/^(call1|guest)/);
      const onWarn = vi.fn();
      const h = { ...handles(dir), onWarn };
      syncCallCopies(h, [peer('p0')]);
      for (const [i, name] of ['Gita', 'Ana'].entries()) {
        const channel = { label: `recording#g-${i}`, readyState: 'open', send: vi.fn() } as unknown as RTCDataChannel;
        void bindHostGuestChannel(channel, h, `p${i}`, undefined, name);
      }
      void endHostRecording(h);
      await vi.advanceTimersByTimeAsync(11_000);
      expect(onWarn.mock.calls).toEqual([[expect.stringContaining('for Gita, Ana in time'), 'guest-part', ['Gita', 'Ana']]]);
    });
  });

  it('a track that ended while its file was opening gets no recorder', async () => {
    const { dir } = fakeDir();
    const h = handles(dir);
    const t = { kind: 'audio', readyState: 'live' } as { kind: string; readyState: string };
    syncCallCopies(h, [peer('p1', t as never)]);
    t.readyState = 'ended';
    await opened(h);

    expect(FakeMediaRecorder.instances.length).toBe(0);
    expect(h.callCopies![0]!.startMs).toBeUndefined();
  });

  it('startMs is stamped when the recorder starts, and a copy that never started has none', async () => {
    const h = handles(fakeDir().dir);
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    syncCallCopies(h, [peer('p1')]);
    now = 2_000; // the file is still opening
    await opened(h);
    expect(h.callCopies![0]!.startMs).toBe(2_000);
  });

  it('the copy keeps a name only when non-empty string and stamps host clock at start', async () => {
    const { dir } = fakeDir();
    const h = handles(dir);
    vi.spyOn(Date, 'now').mockReturnValue(5_000);
    syncCallCopies(h, [peer('p1', track(), 'Dana'), peer('p2', track(), ''), peer('p3', track(), 42 as never)]);
    await opened(h);

    expect(h.callCopies?.map((c) => c.name)).toEqual(['Dana', undefined, undefined]);
    expect(h.callCopies?.[0]?.startMs).toBe(5_000);
  });

  it('a stream whose getAudioTracks throws does not throw out of syncCallCopies and logs a warning', () => {
    const { dir } = fakeDir();
    const h = handles(dir);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const badStream = {
      getAudioTracks: () => {
        throw new Error('boom');
      },
    } as unknown as MediaStream;

    expect(() => syncCallCopies(h, [{ peerId: 'p1', stream: badStream }])).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith('openMeet: call audio copy', expect.any(Error));
  });

  it('a copy whose file rejects a write is stopped while another peer stays recording', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    syncCallCopies(h, [peer('p1'), peer('p2')]);
    await opened(h);

    const [mr1, mr2] = FakeMediaRecorder.instances;
    const file1 = files.get('call1_rec.m4a')!;
    file1.write.mockRejectedValue(new Error('write error'));
    mr1!.emit(10);
    await tick();
    await h.callCopies![0]!.finished;

    expect(mr1!.state).toBe('inactive');
    expect(mr2!.state).toBe('recording');
    expect(warnSpy).toHaveBeenCalledWith('openMeet: call audio copy', expect.any(Error));
  });

  it('a copy whose file failed to open keeps its entry and is not retried', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const removeEntry = vi.fn().mockResolvedValue(undefined);
    const getFileHandle = vi.fn().mockRejectedValue(new Error('cannot open'));
    const dir = { getFileHandle, removeEntry };
    const h = handles(dir);
    const p = peer('p1');

    syncCallCopies(h, [p]);
    await opened(h);
    expect(getFileHandle).toHaveBeenCalledTimes(1);
    expect(h.callCopies?.length).toBe(1);

    syncCallCopies(h, [p]);
    await opened(h);
    expect(getFileHandle).toHaveBeenCalledTimes(1);
  });

  it('finishing a copy repeatedly is idempotent and does not close or stop multiple times', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    const file1 = files.get('call1_rec.m4a')!;

    syncCallCopies(h, []);
    syncCallCopies(h, []);
    await finished(h);

    expect(file1.close).toHaveBeenCalledTimes(1);
  });

  it('a copy told to finish while file open is in flight waits for open before removing entry', async () => {
    const { dir, removeEntry } = fakeDir();
    let resolveOpen: () => void = () => {};
    const openPromise = new Promise<void>((r) => { resolveOpen = r; });
    const origGet = dir.getFileHandle;
    dir.getFileHandle = vi.fn(async (name: string) => {
      await openPromise;
      return origGet(name);
    });
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    syncCallCopies(h, []);
    resolveOpen();
    await finished(h);
    expect(removeEntry).toHaveBeenCalledWith('call1_rec.m4a');
  });

  it('a copy whose close rejects catches the error and logs a warning', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { dir, files } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    const file1 = files.get('call1_rec.m4a')!;
    file1.close.mockRejectedValue(new Error('close failed'));

    syncCallCopies(h, []);
    await expect(finished(h)).resolves.toBeDefined();
    expect(warnSpy).toHaveBeenCalledWith('openMeet: call audio copy', expect.any(Error));
  });

  it('a copy whose write rejects leaves no file behind when finished', async () => {
    const { dir, files, removeEntry } = fakeDir();
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    syncCallCopies(h, [peer('p1')]);
    await opened(h);

    const mr = FakeMediaRecorder.instances[0]!;
    const file = files.get('call1_rec.m4a')!;
    file.write.mockRejectedValue(new Error('write failed'));
    mr.emit(10);
    await tick();
    await finished(h);

    expect(removeEntry).toHaveBeenCalledWith('call1_rec.m4a');
  });

  it('a copy whose first write fails is not listed as a file of the take', async () => {
    const { dir, files, removeEntry } = fakeDir();
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    syncCallCopies(h, [peer('p1')]);
    await opened(h);

    const mr = FakeMediaRecorder.instances[0]!;
    files.get('call1_rec.m4a')!.write.mockRejectedValue(new Error('write failed'));
    mr.emit(10);
    await tick();
    await finished(h);

    expect(removeEntry).toHaveBeenCalledWith('call1_rec.m4a');
    expect(collectCallCopies(h)).toEqual([]);
    expect((await collectFileChecks(h)).has('call1_rec.m4a')).toBe(false);
  });

  it.each([
    ['the folder took nothing more, so it holds the last commit', 6, new Error('close failed')],
    ['the file could still be closed', 10, undefined],
    // It is there for the host to see, and nothing is in it.
    ['nothing was committed', 0, new Error('close failed')],
  ])('a copy whose write fails after bytes reached the file is listed as cut, with the size it has there: %s', async (_when, size, closeError) => {
    const { dir: base, files, removeEntry } = fakeDir();
    const open = base.getFileHandle;
    const dir = { ...base, getFileHandle: async (name: string) => ({ ...(await open(name)), getFile: async () => ({ size }) }) };
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    syncCallCopies(h, [peer('p1')]);
    await opened(h);

    const mr = FakeMediaRecorder.instances[0]!;
    mr.emit(10);
    await tick();
    const file = files.get('call1_rec.m4a')!;
    file.write.mockRejectedValue(new Error('write failed'));
    if (closeError) file.close.mockRejectedValue(closeError);
    mr.emit(6);
    await tick();
    await h.callCopies![0]!.finished;

    expect(file.write.mock.calls.length).toBe(2);
    expect(removeEntry).not.toHaveBeenCalled();
    expect(collectCallCopies(h).map((c) => c.file)).toEqual(['call1_rec.m4a']);
    expect((await collectFileChecks(h)).get('call1_rec.m4a')).toEqual({ bytes: size, refused: true });
  });

  it('a copy whose close fails is not listed, so the summary cannot call it complete', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    FakeMediaRecorder.instances[0]!.emit(10);
    await tick();
    files.get('call1_rec.m4a')!.close.mockRejectedValue(new Error('close failed'));

    syncCallCopies(h, []);
    await finished(h);

    expect(collectCallCopies(h)).toEqual([]);
    expect((await collectFileChecks(h)).has('call1_rec.m4a')).toBe(false);
  });
});

/**
 * A resumed take's list of copies starts again, and opening a name replaces the
 * file behind it. The folder is asked, so a copy from before the reload is
 * never opened over.
 */
describe('call-audio copies after a resume', () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.supported = () => true;
    FakeMediaRecorder.tailBytes = 0;
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder;
  });

  afterEach(() => {
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    vi.restoreAllMocks();
  });

  /** A folder that already holds `held`: a lookup resolves only for a name that is there. */
  function seededDir(held: string[], holdsEverything = false) {
    const names = new Set(held);
    const created: string[] = [];
    const lookups: string[] = [];
    const dir = {
      getFileHandle: async (name: string, opts?: { create?: boolean }) => {
        if (opts?.create) {
          created.push(name);
          names.add(name);
        } else {
          lookups.push(name);
          if (!holdsEverything && !names.has(name)) {
            throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
          }
        }
        return { name, createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
      },
      removeEntry: async () => {},
    };
    return { dir, created, lookups };
  }

  it('numbers a copy opened after a resume past the names the folder holds', async () => {
    const { dir, created } = seededDir(['call1_rec.m4a', 'call2_rec.m4a']);
    const h: RecordingHandles = { ...handles(dir), resumed: true };

    syncCallCopies(h, [peer('p1')]);
    await opened(h);

    expect(created).toEqual(['call3_rec.m4a']);
    expect(h.callCopies?.[0]?.writer.fileName).toBe('call3_rec.m4a');
    expect(FakeMediaRecorder.instances).toHaveLength(1);
  });

  it('gives two copies that open together after a resume a file each', async () => {
    const { dir, created } = seededDir(['call1_rec.m4a']);
    const h: RecordingHandles = { ...handles(dir), resumed: true };

    syncCallCopies(h, [peer('p1'), peer('p2')]);
    await opened(h);

    expect(created.slice().sort()).toEqual(['call2_rec.m4a', 'call3_rec.m4a']);
  });

  it('asks the folder nothing in a take that was not resumed', async () => {
    const { dir, created, lookups } = seededDir([]);
    const h = handles(dir);

    syncCallCopies(h, [peer('p1'), peer('p2')]);
    await opened(h);

    expect(lookups).toEqual([]);
    expect(created).toEqual(['call1_rec.m4a', 'call2_rec.m4a']);
  });

  it('opens no copy when the folder has no free name for it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { dir, created, lookups } = seededDir([], true);
    const h: RecordingHandles = { ...handles(dir), resumed: true };

    syncCallCopies(h, [peer('p1')]);
    await opened(h);

    expect(lookups).toHaveLength(50);
    expect(created).toEqual([]);
    expect(FakeMediaRecorder.instances).toHaveLength(0);
    expect(collectCallCopies(h)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    await expect(endHostRecording(h)).resolves.toBeDefined();
  });
});

describe('call-audio copies at the end of a take', () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.supported = () => true;
    FakeMediaRecorder.tailBytes = 0;
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder;
  });

  afterEach(() => {
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    vi.restoreAllMocks();
  });

  it('endHostRecording stops every running copy and closes its file', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1'), peer('p2')]);
    await opened(h);
    FakeMediaRecorder.instances.forEach((mr) => mr.emit(10));
    await tick();

    await endHostRecording(h);
    expect(FakeMediaRecorder.instances.every((mr) => mr.state === 'inactive')).toBe(true);
    expect(files.get('call1_rec.m4a')!.close).toHaveBeenCalledTimes(1);
    expect(files.get('call2_rec.m4a')!.close).toHaveBeenCalledTimes(1);
  });

  it('endHostRecording does not resolve until a copy’s file is closed', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    FakeMediaRecorder.instances[0]!.emit(10);
    await tick();

    let resolveClose: () => void = () => {};
    const closePromise = new Promise<void>((r) => {
      resolveClose = r;
    });
    const file = files.get('call1_rec.m4a')!;
    file.close.mockReturnValue(closePromise);

    let resolved = false;
    const ending = endHostRecording(h).then(() => {
      resolved = true;
    });
    await tick();
    expect(resolved).toBe(false);
    resolveClose();
    await ending;
    expect(resolved).toBe(true);
  });

  it('endHostRecording resolves when a call copy’s close() rejects', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { dir, files } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    FakeMediaRecorder.instances[0]!.emit(10);
    await tick();

    const file = files.get('call1_rec.m4a')!;
    file.close.mockRejectedValue(new Error('copy close failed'));
    await expect(endHostRecording(h)).resolves.toBeDefined();
  });

  it('a copy whose recorder throws on stop still has its file closed once and the take still ends', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    const file = files.get('call1_rec.m4a')!;
    h.callCopies![0]!.recorder = {
      stopAndFlush: async () => {
        throw new Error('stop failed');
      },
    } as never;

    await expect(endHostRecording(h)).resolves.toBeDefined();
    expect(file.close).toHaveBeenCalledTimes(1);
    expect(allWriters(h)).toEqual([]);
  });

  it('a copy whose recorder throws on stop is not listed, though its file was closed with bytes in it', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    FakeMediaRecorder.instances[0]!.emit(10);
    await tick();
    h.callCopies![0]!.recorder = {
      stopAndFlush: async () => {
        throw new Error('stop failed');
      },
    } as never;

    await endHostRecording(h);

    expect(files.get('call1_rec.m4a')!.close).toHaveBeenCalledTimes(1);
    expect(h.callCopies![0]!.writer.size).toBe(10);
    expect(collectCallCopies(h)).toEqual([]);
    expect((await collectFileChecks(h)).has('call1_rec.m4a')).toBe(false);
  });

  it('after endHostRecording has been called, syncCallCopies opens nothing', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    await endHostRecording(h);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    expect(files.size).toBe(0);
    expect(FakeMediaRecorder.instances.length).toBe(0);
  });

  it('the copies are stopped even when the screen recording cannot be stopped', async () => {
    const { dir } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    h.screenRecorder = {
      stopAndFlush: async () => {
        throw new Error('screen');
      },
    } as never;

    await expect(endHostRecording(h)).rejects.toThrow('screen');
    await finished(h);
    expect(FakeMediaRecorder.instances[0]!.state).toBe('inactive');
    expect(allWriters(h)).toEqual([]);
    expect(h.callCopiesClosed).toBe(true);
    syncCallCopies(h, [peer('p2')]);
    await opened(h);
    expect(FakeMediaRecorder.instances.length).toBe(1);
  });

  it('allWriters returns the writer of a running copy and not the writer of a finished one', async () => {
    const { dir } = fakeDir();
    const h = handles(dir);
    const hostWriter = { fileName: 'host.mp4' } as never;
    const extraWriter = { fileName: 'extra.mp4' } as never;
    h.hostWriter = hostWriter;
    h.extraWriters = [extraWriter];
    const p1 = peer('p1');
    const p2 = peer('p2');
    syncCallCopies(h, [p1, p2]);
    await opened(h);

    syncCallCopies(h, [p2]);
    await finished(h);
    expect(allWriters(h)).toEqual([hostWriter, extraWriter, h.callCopies![1]!.writer]);
  });

  it('a copy whose file is still opening when the take ends starts no recorder and is dropped', async () => {
    const { dir, files, removeEntry } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);

    await endHostRecording(h);
    await opened(h);
    await finished(h);
    expect(FakeMediaRecorder.instances.length).toBe(0);
    expect(allWriters(h)).toEqual([]);
    expect(files.get('call1_rec.m4a')!.close).not.toHaveBeenCalled();
    expect(removeEntry).toHaveBeenCalledWith('call1_rec.m4a');
  });

  it('a copy that is slow to close does not hold up the stop of the host’s own capture', async () => {
    const { dir, files } = fakeDir();
    const h = handles(dir);
    syncCallCopies(h, [peer('p1')]);
    await opened(h);
    FakeMediaRecorder.instances[0]!.emit(10);
    await tick();

    let release: () => void = () => {};
    files.get('call1_rec.m4a')!.close.mockReturnValue(
      new Promise<void>((r) => {
        release = r;
      })
    );
    const stopAndFlush = vi.fn().mockResolvedValue(undefined);
    h.hostRecorder = { stopAndFlush } as never;

    const ending = endHostRecording(h);
    await tick();
    expect(stopAndFlush).toHaveBeenCalledTimes(1);
    release();
    await ending;
  });
});

describe('collectCallCopies', () => {
  const copy = (fileName: string, bytes: number | null, startMs?: number, name?: string, failed?: boolean) =>
    ({
      peerId: 'p1',
      track: track(),
      writer: { fileName, size: bytes ?? 0 },
      ...(failed ? { failed } : {}),
      ...(startMs !== undefined ? { startMs } : {}),
      ...(name !== undefined ? { name } : {}),
    }) as never;

  it('keeps only the copies whose file holds bytes, with their offset from the host start', () => {
    const h = {
      recordingId: 'rec',
      hostStartMs: 1_000,
      callCopies: [
        copy('call1_rec.m4a', 10, 1_500, 'Dana'),
        copy('call2_rec.m4a', 0),
        copy('call3_rec.m4a', null),
        copy('call4_rec.m4a', 5, 900),
        copy('', 5),
        copy('call5_rec.m4a', 10, 900, undefined, true),
      ],
    } as unknown as RecordingHandles;

    expect(collectCallCopies(h)).toEqual([
      { file: 'call1_rec.m4a', offsetMs: 500, name: 'Dana' },
      { file: 'call4_rec.m4a', offsetMs: 0 },
    ]);
  });

  it('returns nothing when the take opened no copies', () => {
    expect(collectCallCopies({ recordingId: 'rec', hostStartMs: 1_000 } as unknown as RecordingHandles)).toEqual([]);
  });

  // A finished copy closes its own file and leaves allWriters, so its size has
  // to come from the copy itself or the summary calls it unverified.
  describe('collectFileChecks after a take', () => {
    beforeEach(() => {
      FakeMediaRecorder.instances = [];
      FakeMediaRecorder.supported = () => true;
      FakeMediaRecorder.tailBytes = 0;
      (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder;
    });

    afterEach(() => {
      delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
      vi.restoreAllMocks();
    });

    it('reports the size of a finished call copy', async () => {
      const { dir } = fakeDir();
      const h = handles(dir);
      syncCallCopies(h, [peer('p1')]);
      await opened(h);
      FakeMediaRecorder.instances[0]!.emit(10);
      await tick();

      await endHostRecording(h);
      expect((await collectFileChecks(h)).get('call1_rec.m4a')).toEqual({ bytes: 10 });
    });

    it('reports what the file holds, not what the recorder produced', async () => {
      const { dir } = fakeDir();
      const h = handles(dir);
      syncCallCopies(h, [peer('p1')]);
      await opened(h);
      FakeMediaRecorder.instances[0]!.emit(10);
      await tick();
      // A blob the encoder produced but the file never got: the folder holds 10.
      h.callCopies![0]!.recorder = { totalBytes: 999, stopAndFlush: async () => {} } as never;

      await endHostRecording(h);
      expect((await collectFileChecks(h)).get('call1_rec.m4a')).toEqual({ bytes: 10 });
      expect(collectCallCopies(h).map((c) => c.file)).toEqual(['call1_rec.m4a']);
    });
  });
});
