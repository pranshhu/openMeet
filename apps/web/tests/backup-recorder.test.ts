import { describe, it, expect, vi } from 'vitest';
import { CHUNK_TIMESLICE_MS } from '@openmeet/protocol';
import { BackupRecorder, BACKUP_PREFIX, backupRoom, isScreenBackup, findBackups, deleteBackup, markDelivered, isDelivered, isFinalized, parseBackupName, type BackupRecorderOpts } from '@/lib/backup-recorder';
import { openTakeJournal, findTakeJournals, findFinishedTakeJournals, deleteTakeJournal, isJournalFileName } from '@/lib/take-journal';
import { wavHeader, WAV_HEADER_BYTES } from '@/lib/wav';
import { MAX_MARKER_LABEL_LENGTH } from '@/lib/sync-report';
import { presetById } from '@/lib/quality';
import { RECORDER_STOP_TIMEOUT_MS } from '@/lib/recorder';
import type { FrameSource, PcmFrame } from '@/lib/pcm-recorder';
import { FakeDirectoryHandle, FakeFileHandle, FillingDirectoryHandle, FullDirectoryHandle, heldStorage } from './fake-opfs';

function fakeFrame(samples: number[], sampleRate = 48000, channels = 1): PcmFrame {
  const data = Float32Array.from(samples);
  return {
    sampleRate,
    numberOfChannels: channels,
    numberOfFrames: samples.length / channels,
    allocationSize: () => data.byteLength,
    copyTo: (dest) => {
      new Float32Array((dest as ArrayBufferView).buffer ?? (dest as ArrayBuffer)).set(data);
    },
    close: () => {},
  };
}

function fakeSourceOf(frames: PcmFrame[]): FrameSource {
  return () =>
    new ReadableStream<PcmFrame>({
      start(c) {
        frames.forEach((f) => c.enqueue(f));
        c.close();
      },
    });
}

if (typeof Blob !== 'undefined' && typeof Blob.prototype.arrayBuffer !== 'function') {
  Blob.prototype.arrayBuffer = function () {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
}

class FakeMR {
  static last: FakeMR | null = null;
  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  state = 'inactive';
  timeslice: number | undefined;
  constructor() {
    FakeMR.last = this;
  }
  start(timeslice?: number) {
    this.timeslice = timeslice;
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.onstop?.();
  }
  emit(bytes: number | Uint8Array) {
    const u8 = typeof bytes === 'number' ? new Uint8Array(bytes) : bytes;
    this.ondataavailable?.({ data: new Blob([u8 as BlobPart]) });
  }
}

/** A part has no bytes until it is closed. */
const waitForSavedParts = (root: FakeDirectoryHandle, count: number) =>
  vi.waitFor(() => {
    const files = [...root.entries.values()].flatMap((dir) => (dir.kind === 'directory' ? [...dir.entries.values()] : []));
    expect(files.filter((f) => f.kind === 'file' && f.content.length > 0)).toHaveLength(count);
  });

describe('BackupRecorder — RAM fallback', () => {
  it("encodes at the preset for the camera's real resolution", () => {
    let opts: MediaRecorderOptions | undefined;
    const rec = new BackupRecorder({
      stream: {
        getVideoTracks: () => [{ getSettings: () => ({ width: 1280, height: 720 }) }],
      } as unknown as MediaStream,
      mrFactory: (_s, o) => {
        opts = o;
        return new FakeMR() as unknown as MediaRecorder;
      },
    });
    rec.start();
    expect(opts?.videoBitsPerSecond).toBe(presetById('720p').videoBps);
  });

  it('sizes a 4K camera backup at the 4K preset, not at the 720p one', () => {
    let opts: MediaRecorderOptions | undefined;
    const rec = new BackupRecorder({
      stream: {
        getVideoTracks: () => [{ getSettings: () => ({ width: 3840, height: 2160 }) }],
      } as unknown as MediaStream,
      mrFactory: (_s, o) => {
        opts = o;
        return new FakeMR() as unknown as MediaRecorder;
      },
    });
    rec.start();
    expect(opts?.videoBitsPerSecond).toBe(presetById('4k').videoBps);
  });

  it('ignores a caller-supplied video bitrate, so no caller can make a backup differ', () => {
    let opts: MediaRecorderOptions | undefined;
    // The option is gone from BackupRecorderOpts; a caller still passing one
    // (as an older build might) must not be able to pick the backup's bitrate.
    const withBitrate = {
      stream: {
        getVideoTracks: () => [{ getSettings: () => ({ width: 1280, height: 720 }) }],
      } as unknown as MediaStream,
      videoBitsPerSecond: 25_000_000,
      mrFactory: (_s: MediaStream, o: MediaRecorderOptions) => {
        opts = o;
        return new FakeMR() as unknown as MediaRecorder;
      },
    };
    const rec = new BackupRecorder(withBitrate as BackupRecorderOpts);
    rec.start();
    expect(opts?.videoBitsPerSecond).toBe(presetById('720p').videoBps);
  });

  it('accumulates blobs and resolves a combined blob on stop (RAM fallback)', async () => {
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      // no opfsRoot -> RAM fallback path
    });
    br.start();
    FakeMR.last!.emit(100);
    FakeMR.last!.emit(200);
    const blob = await br.stop();
    expect(blob).toBeInstanceOf(Blob);
    expect(blob?.size).toBe(300);
  });

  it('requests persistent storage on start if available', () => {
    const persist = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('navigator', {
      storage: { persist },
    });
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
    });
    br.start();
    expect(persist).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('returns null rather than an empty Blob when nothing was ever recorded', async () => {
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
    });
    br.start();
    expect(await br.stop()).toBeNull();
  });

  it('requests key frames every CHUNK_TIMESLICE_MS and starts at half timeslice for a camera stream', () => {
    let opts: (MediaRecorderOptions & { videoKeyFrameIntervalDuration?: number }) | undefined;
    const rec = new BackupRecorder({
      stream: {
        getVideoTracks: () => [{ getSettings: () => ({ width: 1920, height: 1080 }) }],
      } as unknown as MediaStream,
      mrFactory: (_s, o) => {
        opts = o;
        return new FakeMR() as unknown as MediaRecorder;
      },
    });
    rec.start();
    expect(opts?.videoKeyFrameIntervalDuration).toBe(CHUNK_TIMESLICE_MS);
    expect(FakeMR.last?.timeslice).toBe(CHUNK_TIMESLICE_MS / 2);
  });

  it('omits videoKeyFrameIntervalDuration and keeps full timeslice for an audio-only stream', () => {
    let opts: (MediaRecorderOptions & { videoKeyFrameIntervalDuration?: number }) | undefined;
    const rec = new BackupRecorder({
      stream: {
        getVideoTracks: () => [],
      } as unknown as MediaStream,
      mrFactory: (_s, o) => {
        opts = o;
        return new FakeMR() as unknown as MediaRecorder;
      },
    });
    rec.start();
    expect(opts && 'videoKeyFrameIntervalDuration' in opts).toBe(false);
    expect(FakeMR.last?.timeslice).toBe(CHUNK_TIMESLICE_MS);
  });

  it('treats a stream without getVideoTracks as having video', () => {
    let opts: (MediaRecorderOptions & { videoKeyFrameIntervalDuration?: number }) | undefined;
    const rec = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: (_s, o) => {
        opts = o;
        return new FakeMR() as unknown as MediaRecorder;
      },
    });
    rec.start();
    expect(opts?.videoKeyFrameIntervalDuration).toBe(CHUNK_TIMESLICE_MS);
    expect(FakeMR.last?.timeslice).toBe(CHUNK_TIMESLICE_MS / 2);
  });

  it('does not construct MediaRecorder for a WAV backup', () => {
    const mrFactory = vi.fn(() => new FakeMR() as unknown as MediaRecorder);
    const rec = new BackupRecorder({
      stream: { getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
      mimeType: 'audio/wav',
      mrFactory,
    });
    rec.start();
    expect(mrFactory).not.toHaveBeenCalled();
  });

  it('does not construct MediaRecorder for a screen backup with no stream', () => {
    const mrFactory = vi.fn(() => new FakeMR() as unknown as MediaRecorder);
    const rec = new BackupRecorder({
      mimeType: 'video/mp4;codecs=avc3.42E01F,mp4a.40.2',
      mrFactory,
    });
    rec.start();
    expect(mrFactory).not.toHaveBeenCalled();
  });
});

describe('BackupRecorder — OPFS per-chunk files and crash survival', () => {
  it('(1) after 3 consumed chunks and no stop() (a simulated crash), findBackups() returns one file whose size is the sum of the 3 chunks, in order', async () => {
    const root = new FakeDirectoryHandle('root');
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => root as never,
    });
    br.start();
    await Promise.resolve();

    const chunk1 = new Uint8Array([1, 2, 3]);
    const chunk2 = new Uint8Array([4, 5]);
    const chunk3 = new Uint8Array([6, 7, 8, 9]);

    FakeMR.last!.emit(chunk1);
    await waitForSavedParts(root, 1);
    FakeMR.last!.emit(chunk2);
    await waitForSavedParts(root, 2);
    FakeMR.last!.emit(chunk3);
    await waitForSavedParts(root, 3);

    // Simulated crash: no br.stop() called!

    const backups = await findBackups(async () => root as never);
    expect(backups).toHaveLength(1);
    const file = backups[0]!;
    expect(file.size).toBe(chunk1.byteLength + chunk2.byteLength + chunk3.byteLength);

    const buffer = new Uint8Array(await file.arrayBuffer());
    expect(buffer).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]));
  });

  it('(2) stop() returns the same bytes', async () => {
    const root = new FakeDirectoryHandle('root');
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => root as never,
    });
    br.start();
    await Promise.resolve();

    const chunk1 = new Uint8Array([1, 2, 3]);
    const chunk2 = new Uint8Array([4, 5]);
    const chunk3 = new Uint8Array([6, 7, 8, 9]);

    FakeMR.last!.emit(chunk1);
    await waitForSavedParts(root, 1);
    FakeMR.last!.emit(chunk2);
    await waitForSavedParts(root, 2);
    FakeMR.last!.emit(chunk3);
    await waitForSavedParts(root, 3);

    const stoppedFile = await br.stop();
    expect(stoppedFile).not.toBeNull();
    expect(stoppedFile?.size).toBe(9);

    const stoppedBuffer = new Uint8Array(await stoppedFile!.arrayBuffer());
    expect(stoppedBuffer).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]));

    const backups = await findBackups(async () => root as never);
    expect(backups).toHaveLength(1);
    const foundBuffer = new Uint8Array(await backups[0]!.arrayBuffer());
    expect(foundBuffer).toEqual(stoppedBuffer);
  });

  it('(3) deleteBackup removes the directory', async () => {
    const root = new FakeDirectoryHandle('root');
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => root as never,
    });
    br.start();
    await Promise.resolve();

    FakeMR.last!.emit(new Uint8Array([1, 2, 3]));
    await waitForSavedParts(root, 1);

    const backups = await findBackups(async () => root as never);
    expect(backups).toHaveLength(1);
    const backupName = backups[0]!.name; // <dir>.<ext>

    const dirName = backupName.replace(/\.mp4$/, '');
    expect(root.entries.has(dirName)).toBe(true);

    await deleteBackup(backupName, async () => root as never);

    expect(root.entries.has(dirName)).toBe(false);
    const remaining = await findBackups(async () => root as never);
    expect(remaining).toHaveLength(0);
  });

  it('(4) two recordings produce two directories and neither truncates the other', async () => {
    const root = new FakeDirectoryHandle('root');

    const br1 = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => root as never,
    });
    br1.start();
    await Promise.resolve();
    FakeMR.last!.emit(new Uint8Array([1, 2, 3]));
    await waitForSavedParts(root, 1);
    await br1.stop();

    const br2 = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => root as never,
    });
    br2.start();
    await Promise.resolve();
    FakeMR.last!.emit(new Uint8Array([4, 5, 6, 7]));
    await waitForSavedParts(root, 2);
    await br2.stop();

    // Two directories should exist in root
    expect(root.entries.size).toBe(2);
    const backups = await findBackups(async () => root as never);
    expect(backups).toHaveLength(2);
    const sizes = backups.map((b) => b.size).sort((a, b) => a - b);
    expect(sizes).toEqual([3, 4]);
  });
});

describe('BackupRecorder — failure handling and memory boundedness', () => {
  it('falls back to RAM when the OPFS chunk cannot be closed', async () => {
    const getDirectoryHandle = vi.fn().mockResolvedValue({
      kind: 'directory',
      name: 'openmeet-backup-test',
      getFileHandle: async () => ({
        kind: 'file',
        createWritable: async () => ({
          write: async () => {},
          close: async () => {
            throw new Error('disk went away');
          },
        }),
        getFile: async () => new File([new Uint8Array(10) as BlobPart], '000000.part'),
      }),
      values: async function* () {},
    });
    const onWarn = vi.fn();
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => ({ getDirectoryHandle, getFileHandle: vi.fn() as never }),
      onWarn,
    });
    br.start();
    await Promise.resolve();
    FakeMR.last!.emit(100);
    await vi.waitFor(() => expect(onWarn).toHaveBeenCalledWith(expect.stringMatching(/storage.*memory/i), 'no-crash-copy'));
    const backup = await br.stop();
    expect(backup).not.toBeNull();
    expect(backup?.size).toBe(100);
  });

  it('retries storage write on failure, then falls back to RAM with a warning and drops no chunks', async () => {
    const root = new FakeDirectoryHandle('root');
    let chunkCount = 0;
    let writeAttempts = 0;
    const dirHandle = {
      kind: 'directory',
      name: 'openmeet-backup-retry-fail',
      getFileHandle: async (name: string, opts?: { create?: boolean }) => {
        if (name === '.probe') {
          return new FakeFileHandle('.probe');
        }
        chunkCount++;
        if (chunkCount > 1) {
          return {
            kind: 'file',
            name,
            createWritable: async () => ({
              write: async () => {
                writeAttempts++;
                throw new Error('disk full or storage error');
              },
              close: async () => {},
            }),
            getFile: async () => new File([], name),
          };
        }
        const realDir = await root.getDirectoryHandle('openmeet-backup-retry-fail', { create: true });
        return realDir.getFileHandle(name, opts);
      },
      values: async function* () {
        const realDir = await root.getDirectoryHandle('openmeet-backup-retry-fail');
        for await (const val of realDir.values()) {
          yield val;
        }
      },
    };

    const onWarn = vi.fn();
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => ({
        getDirectoryHandle: async () => dirHandle as never,
        getFileHandle: vi.fn() as never,
      }),
      onWarn,
    });
    br.start();
    await Promise.resolve();

    FakeMR.last!.emit(100); // chunk 1 commits to OPFS
    await vi.waitFor(() => expect(br.wroteToDisk).toBe(true));

    FakeMR.last!.emit(200); // chunk 2 fails write and retries, then falls back to RAM
    await vi.waitFor(() => expect(onWarn).toHaveBeenCalledWith(expect.stringMatching(/storage.*memory/i), 'no-crash-copy'));
    expect(writeAttempts).toBeGreaterThanOrEqual(2); // verified retry

    FakeMR.last!.emit(300); // chunk 3 arrives after failure -> goes to RAM; stop() waits for it
    const backup = await br.stop();
    expect(backup).not.toBeNull();
    // All 3 chunks are present: 100 from OPFS + 200 from RAM + 300 from RAM = 600 bytes
    expect(backup?.size).toBe(600);
  });

  it('stop() twice resolves both times and returns the same result', async () => {
    const root = new FakeDirectoryHandle('root');
    const mr = new FakeMR();
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      opfsRoot: async () => root as never,
      mrFactory: () => mr as never,
    });
    br.start();
    mr.emit(100);
    const first = await br.stop();
    expect(first).not.toBeNull();
    const second = await br.stop();
    expect(second).toBe(first);
  });

  it('does not return RAM parts alone when bytes reached OPFS but on-disk parts cannot be read', async () => {
    let failRead = false;
    const dirHandle = {
      kind: 'directory',
      name: 'openmeet-backup-unread',
      getFileHandle: async (name: string, _opts?: { create?: boolean }) => {
        if (name === '.probe') return new FakeFileHandle('.probe');
        return {
          kind: 'file',
          name,
          createWritable: async () => ({
            write: async () => {},
            close: async () => {},
          }),
          getFile: async () => {
            if (failRead) throw new Error('cannot read on-disk file');
            return new File([new Uint8Array(100) as BlobPart], name);
          },
        };
      },
      values: async function* () {
        if (failRead) throw new Error('cannot list dir');
        yield {
          kind: 'file',
          name: '000000.part',
          getFile: async () => {
            throw new Error('cannot read chunk');
          },
        };
      },
    };
    const onWarn = vi.fn();

    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => ({
        getDirectoryHandle: async () => dirHandle as never,
        getFileHandle: vi.fn() as never,
      }),
      onWarn,
    });
    br.start();
    await Promise.resolve();

    FakeMR.last!.emit(100); // chunk 1 succeeds to OPFS
    await vi.waitFor(() => expect(br.wroteToDisk).toBe(true));

    // Force failure on next chunk so subsequent chunk falls back to RAM
    dirHandle.getFileHandle = async (name: string) => ({
      kind: 'file',
      name,
      createWritable: async () => ({
        write: async () => {
          throw new Error('disk full');
        },
        close: async () => {},
      }),
      getFile: async () => {
        throw new Error('disk error');
      },
    });

    FakeMR.last!.emit(200); // chunk 2 fails write and retries -> falls back to RAM
    await vi.waitFor(() => expect(onWarn).toHaveBeenCalledWith(expect.stringMatching(/storage.*memory/i), 'no-crash-copy'));

    failRead = true; // on-disk part cannot be read back
    const backup = await br.stop();
    expect(backup).toBeNull();
  });

  it('returns the copy held in memory under the backup’s name when its directory took no chunk', async () => {
    const br = new BackupRecorder({
      stream: new EventTarget() as unknown as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      mimeType: 'video/mp4',
      room: 'abc-defg-hij',
      opfsRoot: async () => new FullDirectoryHandle('root') as never,
    });
    br.start();
    await br.whenOpen();
    expect(br.dirName).not.toBeNull();
    FakeMR.last!.emit(150);
    FakeMR.last!.emit(250);
    const backup = await br.stop();
    expect(backup).toBeInstanceOf(File);
    expect((backup as File).name).toBe(`${br.dirName}.mp4`);
    expect(parseBackupName((backup as File).name)).not.toBeNull();
    expect(backup?.size).toBe(400);
  });

  it('says no chunk reached the disk when its directory took none, and that one did when it took one', async () => {
    const make = (root: FakeDirectoryHandle) =>
      new BackupRecorder({
        stream: new EventTarget() as unknown as MediaStream,
        mrFactory: () => new FakeMR() as unknown as MediaRecorder,
        mimeType: 'video/mp4',
        opfsRoot: async () => root as never,
      });
    const full = make(new FullDirectoryHandle('root'));
    full.start();
    await full.whenOpen();
    FakeMR.last!.emit(150);
    await full.stop();
    expect(full.dirName).not.toBeNull();
    expect(full.wroteToDisk).toBe(false);

    const open = make(new FakeDirectoryHandle('root'));
    open.start();
    await open.whenOpen();
    FakeMR.last!.emit(150);
    await open.stop();
    expect(open.wroteToDisk).toBe(true);
  });

  const recorderOver = (root: FakeDirectoryHandle) =>
    new BackupRecorder({
      stream: new EventTarget() as unknown as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      mimeType: 'video/mp4',
      opfsRoot: async () => root as never,
    });

  it('says the whole backup is on the disk once every chunk was written there', async () => {
    const br = recorderOver(new FakeDirectoryHandle('root'));
    br.start();
    await br.whenOpen();
    expect(br.wholeOnDisk).toBe(false);
    for (let i = 0; i < 10; i++) FakeMR.last!.emit(1000);
    await br.stop();
    expect(br.wholeOnDisk).toBe(true);
  });

  it('does not say so when the disk filled part way through the take, though some chunks reached it', async () => {
    const br = recorderOver(new FillingDirectoryHandle('root', { writes: 3 }));
    br.start();
    await br.whenOpen();
    for (let i = 0; i < 10; i++) FakeMR.last!.emit(1000);
    const backup = await br.stop();
    expect(br.wroteToDisk).toBe(true);
    expect(br.wholeOnDisk).toBe(false);
    expect(backup?.size).toBe(10_000);
  });

  it('returns a WAV held in memory under the backup’s name when its directory took no chunk', async () => {
    const br = new BackupRecorder({
      stream: new EventTarget() as unknown as MediaStream,
      mimeType: 'audio/wav',
      fileName: 'openmeet-backup-audio',
      opfsRoot: async () => new FullDirectoryHandle('root') as never,
    });
    br.start();
    await br.whenOpen();
    expect(br.dirName).not.toBeNull();
    br.writeChunk(wavHeader({ sampleRate: 48000, channels: 1, bitDepth: 24 }, 0));
    br.writeChunk(new Uint8Array(144).buffer as ArrayBuffer);
    const backup = await br.stop();
    expect(backup).toBeInstanceOf(File);
    expect((backup as File).name).toBe(`${br.dirName}.wav`);
    expect(backup?.type).toBe('audio/wav');
    expect(backup?.size).toBe(WAV_HEADER_BYTES + 144);
  });

  it('returns a nameless copy when storage gave it no directory', async () => {
    const br = new BackupRecorder({
      stream: new EventTarget() as unknown as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      mimeType: 'video/mp4',
      room: 'abc-defg-hij',
      opfsRoot: async () => {
        throw new Error('SecurityError');
      },
    });
    br.start();
    await br.whenOpen();
    expect(br.dirName).toBeNull();
    FakeMR.last!.emit(120);
    const backup = await br.stop();
    expect(backup).not.toBeInstanceOf(File);
    expect(backup?.size).toBe(120);
  });
});


describe('findBackups and deleteBackup', () => {
  it('findBackups returns only non-empty openmeet-backup* directories, newest first', async () => {
    const root = new FakeDirectoryHandle('root');

    // Create 3 backup directories with different lastModified timestamps
    const dirOlder = await root.getDirectoryHandle(`${BACKUP_PREFIX}-older`, { create: true });
    const fOlder = await dirOlder.getFileHandle('000000.part', { create: true });
    const wOlder = await fOlder.createWritable();
    await wOlder.write(new Uint8Array(500));
    await wOlder.close();
    fOlder.lastModified = 1000;

    const dirNewest = await root.getDirectoryHandle(`${BACKUP_PREFIX}-newest`, { create: true });
    const fNewest = await dirNewest.getFileHandle('000000.part', { create: true });
    const wNewest = await fNewest.createWritable();
    await wNewest.write(new Uint8Array(1000));
    await wNewest.close();
    fNewest.lastModified = 3000;

    const dirMiddle = await root.getDirectoryHandle(`${BACKUP_PREFIX}-middle`, { create: true });
    const fMiddle = await dirMiddle.getFileHandle('000000.part', { create: true });
    const wMiddle = await fMiddle.createWritable();
    await wMiddle.write(new Uint8Array(200));
    await wMiddle.close();
    fMiddle.lastModified = 2000;

    // Empty backup directory -> should be excluded
    await root.getDirectoryHandle(`${BACKUP_PREFIX}-empty`, { create: true });

    // Non-backup directory -> should be excluded
    const dirOther = await root.getDirectoryHandle('other-dir', { create: true });
    const fOther = await dirOther.getFileHandle('000000.part', { create: true });
    const wOther = await fOther.createWritable();
    await wOther.write(new Uint8Array(800));
    await wOther.close();

    const backups = await findBackups(async () => root as never);
    expect(backups.map((f) => f.name)).toEqual([
      `${BACKUP_PREFIX}-newest.mp4`,
      `${BACKUP_PREFIX}-middle.mp4`,
      `${BACKUP_PREFIX}-older.mp4`,
    ]);
  });

  // The guest's lobby tells by it which shared screens belong to a take (lastUndelivered).
  it.each([
    ['a camera copy', 'mp4', [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])]],
    ['a camera copy of one piece', 'mp4', [new Uint8Array([1])]],
    ['a WAV', 'wav', [new Uint8Array(wavHeader({ sampleRate: 48000, channels: 1, bitDepth: 24 }, 0)), new Uint8Array(6), new Uint8Array(6)]],
    ['a WAV of one piece', 'wav', [new Uint8Array([...new Uint8Array(wavHeader({ sampleRate: 48000, channels: 1, bitDepth: 24 }, 0)), 1, 2, 3])]],
  ])('findBackups gives %s the time its newest piece was written', async (_what, ext, pieces) => {
    const root = new FakeDirectoryHandle('root');
    const dir = await root.getDirectoryHandle(`${BACKUP_PREFIX}-1`, { create: true });
    pieces.forEach((bytes, i) => dir.entries.set(`00000${i}.part`, new FakeFileHandle(`00000${i}.part`, bytes, 1000 * (i + 1))));
    // Written long after the take, and no part of the recording.
    dir.entries.set('delivered', new FakeFileHandle('delivered', new Uint8Array(), 9_000_000));
    const [file] = await findBackups(async () => root as never);
    expect([file!.name, file!.lastModified]).toEqual([`${BACKUP_PREFIX}-1.${ext}`, 1000 * pieces.length]);
  });

  it('findBackups returns [] when OPFS is absent', async () => {
    expect(await findBackups(() => Promise.reject(new Error('no OPFS')))).toEqual([]);
  });

  it('deleteBackup ignores NotFoundError only', async () => {
    const root = new FakeDirectoryHandle('root');
    await expect(deleteBackup('openmeet-backup-nonexistent.mp4', async () => root as never)).resolves.toBeUndefined();

    const errorRoot = async () => ({
      async removeEntry() {
        const err = new Error('Permission denied');
        err.name = 'SecurityError';
        throw err;
      },
    });
    await expect(deleteBackup('openmeet-backup-1.mp4', errorRoot as never)).rejects.toThrow('Permission denied');
  });

  it('deleteBackup rejects when it cannot remove anything, so a row is never dropped for a copy that is still there', async () => {
    const refused = 'Storage is unavailable';
    // No root getter, and this environment has no navigator.storage.
    await expect(deleteBackup('openmeet-backup-1.mp4')).rejects.toThrow(refused);
    await expect(deleteBackup('openmeet-backup-1.mp4', () => Promise.reject(new Error('no OPFS')))).rejects.toThrow(refused);
    await expect(deleteBackup('openmeet-backup-1.mp4', async () => ({}) as never)).rejects.toThrow(refused);
  });
});

describe('the mark on a copy the host has', () => {
  const DIR = 'openmeet-backup-1700000000000-xyz-abcd-pqr';
  const NAME = `${DIR}.mp4`;
  async function stored(bytes = 5, dirName = DIR) {
    const root = new FakeDirectoryHandle('root');
    const dir = await root.getDirectoryHandle(dirName, { create: true });
    if (bytes) dir.entries.set('000000.part', new FakeFileHandle('000000.part', new Uint8Array(bytes)));
    return { root, dir, get: (async () => root) as never };
  }

  it.each([['its file name', NAME], ['its directory name', DIR]])('is written and read by %s', async (_what, name) => {
    const { get } = await stored();
    expect(await isDelivered(NAME, get)).toBe(false);
    await markDelivered(name, get);
    expect(await isDelivered(NAME, get)).toBe(true);
    expect(await isDelivered(DIR, get)).toBe(true);
    // Still listed, and the mark is no part of the recording.
    expect((await findBackups(get)).map((f) => [f.name, f.size])).toEqual([[NAME, 5]]);
  });

  it('goes with the copy, and never brings a deleted copy back', async () => {
    const { root, get } = await stored();
    await markDelivered(NAME, get);
    await deleteBackup(NAME, get);
    await expect(markDelivered(NAME, get)).resolves.toBeUndefined();
    expect(root.entries.size).toBe(0);
    expect(await isDelivered(NAME, get)).toBe(false);
  });

  it('makes no recording of a directory that holds nothing else', async () => {
    const { get } = await stored(0);
    await markDelivered(NAME, get);
    expect(await findBackups(get)).toEqual([]);
  });

  it('is never put on anything but a Backup', async () => {
    const { dir, get } = await stored(5, 'openmeet-take-1700000000000-xyz-abcd-pqr');
    await markDelivered('openmeet-take-1700000000000-xyz-abcd-pqr', get);
    await markDelivered('', get);
    expect([...dir.entries.keys()]).toEqual(['000000.part']);
  });

  it('reads as not delivered, and rejects nothing, without usable storage', async () => {
    for (const root of [undefined, () => Promise.reject(new Error('no OPFS')), async () => ({}) as never]) {
      await expect(markDelivered(NAME, root)).resolves.toBeUndefined();
      expect(await isDelivered(NAME, root)).toBe(false);
    }
  });
});

describe('backups of takes that finalized normally', () => {
  async function record(root: FakeDirectoryHandle, bytes: number[]) {
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => root as never,
    });
    br.start();
    await Promise.resolve();
    FakeMR.last!.emit(new Uint8Array(bytes));
    await vi.waitFor(() => expect(br.wroteToDisk).toBe(true));
    await br.stop();
    return br;
  }

  it('are listed for seven days after the take began and then deleted, while one never marked is kept', async () => {
    const root = new FakeDirectoryHandle('root');
    const get = async () => root as never;
    const began = Date.now() + 60_000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(began);
    try {
      const clean = await record(root, [1, 2, 3]);
      const crashed = await record(root, [4, 5]); // nobody ever marks it
      await clean.markFinalized();
      const sizes = async () => (await findBackups(get)).map((f) => f.size).sort();
      expect(await sizes()).toEqual([2, 3]);
      expect(await isFinalized(`${clean.dirName}.mp4`, get)).toBe(true);
      expect(await isFinalized(`${crashed.dirName}.mp4`, get)).toBe(false);

      now.mockReturnValue(began + 7 * 86_400_000);
      expect(await sizes()).toEqual([2, 3]);
      now.mockReturnValue(began + 7 * 86_400_000 + 1000);
      expect(await sizes()).toEqual([2]);
      expect([...root.entries.keys()]).toEqual([crashed.dirName]);
    } finally {
      now.mockRestore();
    }
  });

  it('are deleted at once when the start was undone', async () => {
    const root = new FakeDirectoryHandle('root');
    const undone = await record(root, [1, 2, 3]);
    await undone.markUndone();
    expect(await findBackups(async () => root as never)).toEqual([]);
    expect(root.entries.size).toBe(0);
  });

  it('mark nothing when OPFS was never available', async () => {
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
    });
    br.start();
    FakeMR.last!.emit(10);
    await br.stop();
    await expect(br.markFinalized()).resolves.toBeUndefined();
  });
});

describe('backup room labels', () => {
  it('carries the room in the backup name so the lobby can say where it came from', async () => {
    const root = new FakeDirectoryHandle('root');
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => root as never,
      fileName: 'openmeet-backup-host',
      room: 'abc-defg-hij',
    });
    br.start();
    await Promise.resolve();
    FakeMR.last!.emit(new Uint8Array([1]));
    await waitForSavedParts(root, 1);
    const [found] = await findBackups(async () => root as never);
    expect(backupRoom(found!.name)).toBe('abc-defg-hij');
  });

  it('reads the room from guest, host, and screen backup names, and nothing from older unlabelled ones', () => {
    expect(backupRoom('openmeet-backup-1790381338441-abc-defg-hij.mp4')).toBe('abc-defg-hij');
    expect(backupRoom('openmeet-backup-host-1790381338441-abc-defg-hij.mp4')).toBe('abc-defg-hij');
    expect(backupRoom('openmeet-backup-screen-1790381338441-abc-defg-hij.mp4')).toBe('abc-defg-hij');
    expect(backupRoom('openmeet-backup-1-abc-defg-wav.mp4')).toBe('abc-defg-wav');
    expect(backupRoom('openmeet-backup-host-audio-1-abc-defg-hij.wav')).toBe('abc-defg-hij');
    expect(backupRoom('openmeet-backup-1790381338441.mp4')).toBeNull();
    expect(backupRoom('openmeet-backup-host-1790381338441.mp4')).toBeNull();
    expect(backupRoom('openmeet-backup-screen-1790381338441.mp4')).toBeNull();
  });

  it('parseBackupName reads kind, start, room and extension from the three name shapes', () => {
    expect(parseBackupName('openmeet-backup-1700000000000-abc-defg-hij.mp4')).toEqual({
      kind: 'camera',
      startedMs: 1700000000000,
      room: 'abc-defg-hij',
      ext: 'mp4',
    });
    expect(parseBackupName('openmeet-backup-audio-1700000000000-abc-defg-hij.wav')).toEqual({
      kind: 'audio',
      startedMs: 1700000000000,
      room: 'abc-defg-hij',
      ext: 'wav',
    });
    expect(parseBackupName('openmeet-backup-screen-1700000000000-abc-defg-hij.mp4')).toEqual({
      kind: 'screen',
      startedMs: 1700000000000,
      room: 'abc-defg-hij',
      ext: 'mp4',
    });
  });

  it('parseBackupName returns null for host backups, missing rooms, malformed timestamps, mismatched kinds/extensions, uppercase, and path traversal', () => {
    // host camera backup
    expect(parseBackupName('openmeet-backup-host-1700000000000-abc-defg-hij.mp4')).toBeNull();
    // name with no room
    expect(parseBackupName('openmeet-backup-1700000000000.mp4')).toBeNull();
    expect(parseBackupName('openmeet-backup-audio-1700000000000.wav')).toBeNull();
    // 12- or 14-digit timestamp
    expect(parseBackupName('openmeet-backup-170000000000-abc-defg-hij.mp4')).toBeNull();
    expect(parseBackupName('openmeet-backup-17000000000000-abc-defg-hij.mp4')).toBeNull();
    // kind and extension disagree
    expect(parseBackupName('openmeet-backup-audio-1700000000000-abc-defg-hij.mp4')).toBeNull();
    expect(parseBackupName('openmeet-backup-1700000000000-abc-defg-hij.wav')).toBeNull();
    expect(parseBackupName('openmeet-backup-screen-1700000000000-abc-defg-hij.wav')).toBeNull();
    // malformed room shape
    expect(parseBackupName('openmeet-backup-1700000000000-ab.mp4')).toBeNull();
    expect(parseBackupName('openmeet-backup-1700000000000-abc-defg-hij-.mp4')).toBeNull();
    expect(parseBackupName('openmeet-backup-1700000000000-abc_defg_hij.mp4')).toBeNull();
    expect(parseBackupName('openmeet-backup-1700000000000-../../etc.mp4')).toBeNull();
    // upper case
    expect(parseBackupName('openMeet-backup-1700000000000-abc-defg-hij.mp4')).toBeNull();
    expect(parseBackupName('openmeet-backup-1700000000000-ABC-DEFG-HIJ.mp4')).toBeNull();
    expect(parseBackupName('openmeet-backup-1700000000000-abc-defg-hij.MP4')).toBeNull();
    // path traversal
    expect(parseBackupName('../openmeet-backup-1700000000000-abc-defg-hij.mp4')).toBeNull();
    expect(parseBackupName('openmeet-backup-1700000000000-abc-defg-hij.mp4/../x')).toBeNull();
  });

  it('distinguishes screen backups from camera backups', () => {
    expect(isScreenBackup('openmeet-backup-screen-1790381338441-abc-defg-hij.mp4')).toBe(true);
    expect(isScreenBackup('openmeet-backup-host-1790381338441-abc-defg-hij.mp4')).toBe(false);
    expect(isScreenBackup('openmeet-backup-1790381338441-abc-defg-hij.mp4')).toBe(false);
  });

  it('a camera backup in room xyz-wavy-abc assembles as .mp4', async () => {
    const root = new FakeDirectoryHandle('root');
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => root as never,
      room: 'xyz-wavy-abc',
    });
    br.start();
    await Promise.resolve();
    FakeMR.last!.emit(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]));
    await waitForSavedParts(root, 1);
    const backups = await findBackups(async () => root as never);
    expect(backups).toHaveLength(1);
    expect(backups[0]!.name).toMatch(/\.mp4$/);
    expect(backups[0]!.type).not.toBe('audio/wav');
  });
});


describe('BackupRecorder — up-front fallback detection', () => {
  it('detects missing createWritable up front, warns participant, and uses RAM fallback', async () => {
    const onWarn = vi.fn();
    const fakeDirWithoutCreateWritable = {
      kind: 'directory',
      name: 'openmeet-backup-safari',
      getFileHandle: async (name: string) => ({
        kind: 'file',
        name,
        // createWritable is undefined on Safari 15.2-25
        createWritable: undefined,
        getFile: async () => new File([], name),
      }),
    };
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => ({
        getDirectoryHandle: async () => fakeDirWithoutCreateWritable as never,
        getFileHandle: vi.fn() as never,
      }),
      onWarn,
    });
    br.start();
    await Promise.resolve();
    await vi.waitFor(() => expect(onWarn).toHaveBeenCalledWith(expect.stringMatching(/memory only/i), 'no-crash-copy'));

    FakeMR.last!.emit(150);
    FakeMR.last!.emit(250);
    const backup = await br.stop();
    expect(backup).not.toBeNull();
    expect(backup?.size).toBe(400);
  });

  it('detects rejected getDirectory up front, warns participant, and uses RAM fallback', async () => {
    const onWarn = vi.fn();
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => {
        throw new Error('SecurityError: Access to OPFS denied in private browsing');
      },
      onWarn,
    });
    br.start();
    await Promise.resolve();
    await vi.waitFor(() => expect(onWarn).toHaveBeenCalledWith(expect.stringMatching(/memory only/i), 'no-crash-copy'));

    FakeMR.last!.emit(120);
    const backup = await br.stop();
    expect(backup).not.toBeNull();
    expect(backup?.size).toBe(120);
  });
});

describe('BackupRecorder — the open outcome is observable', () => {
  it('reports the directory it opened, and null when storage was unusable', async () => {
    const root = new FakeDirectoryHandle('root');
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      fileName: 'openmeet-backup-host',
      opfsRoot: async () => root as never,
    });
    expect(br.dirName).toBeNull();

    br.start();
    await br.whenOpen();
    expect(br.dirName).toMatch(/^openmeet-backup-host-\d{13}$/);

    const broken = new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      fileName: 'openmeet-backup-host',
      opfsRoot: async () => {
        throw new Error('no storage');
      },
    });
    broken.start();
    await expect(broken.whenOpen()).resolves.toBeUndefined();
    expect(broken.dirName).toBeNull();
  });
});

describe('BackupRecorder — storage that does not answer', () => {
  const MEMORY_ONLY = 'Local storage is unavailable — backup lives in memory only.';

  // Only the timeout is faked: jsdom's FileReader, which a stop reads through, needs the real clock.
  const useStorageClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  function recorderOver(root: () => Promise<FakeDirectoryHandle>, onWarn: (msg: string) => void) {
    return new BackupRecorder({
      stream: {} as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: root as never,
      onWarn,
    });
  }

  it('stop() ends after five seconds with the copy held in memory and one warning', async () => {
    useStorageClock();
    try {
      const onWarn = vi.fn();
      const br = recorderOver(heldStorage().root, onWarn);
      br.start();
      FakeMR.last!.emit(150);
      FakeMR.last!.emit(250);

      let result: Blob | null | undefined;
      const stopped = br.stop().then((r) => {
        result = r;
      });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(result).toBeUndefined();
      expect(onWarn).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await stopped;
      expect(result?.size).toBe(400);
      expect(result instanceof File).toBe(false);
      expect(br.dirName).toBeNull();
      expect(onWarn.mock.calls).toEqual([[MEMORY_ONLY, 'no-crash-copy']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('whenOpen() resolves after five seconds', async () => {
    useStorageClock();
    try {
      const br = recorderOver(heldStorage().root, vi.fn());
      br.start();
      let open = false;
      void br.whenOpen().then(() => {
        open = true;
      });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(open).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(open).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores an answer that arrives after the limit', async () => {
    useStorageClock();
    try {
      const onWarn = vi.fn();
      const root = new FakeDirectoryHandle('root');
      const storage = heldStorage();
      const br = recorderOver(storage.root, onWarn);
      br.start();
      FakeMR.last!.emit(100);
      await vi.advanceTimersByTimeAsync(5_000);

      storage.release(root);
      // A fixed wait: a late answer that is ignored leaves nothing to wait for.
      await vi.advanceTimersByTimeAsync(10);
      FakeMR.last!.emit(60);
      const result = await br.stop();

      expect(br.dirName).toBeNull();
      expect(result?.size).toBe(160);
      expect(await findBackups(async () => root as never)).toEqual([]);
      expect(onWarn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves no directory in storage when it answers after the limit', async () => {
    useStorageClock();
    try {
      const root = new FakeDirectoryHandle('root');
      const storage = heldStorage();
      const br = recorderOver(storage.root, vi.fn());
      br.start();
      await vi.advanceTimersByTimeAsync(5_000);

      storage.release(root);
      // A fixed wait: the directory comes and goes, so storage looks the same before and after.
      await vi.advanceTimersByTimeAsync(10);

      expect(br.dirName).toBeNull();
      expect([...root.entries.keys()]).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refusal that arrives after the limit does not warn a second time', async () => {
    useStorageClock();
    try {
      const onWarn = vi.fn();
      let refuse!: (err: Error) => void;
      const br = recorderOver(
        () => new Promise<FakeDirectoryHandle>((_, reject) => { refuse = reject; }),
        onWarn,
      );
      br.start();
      await vi.advanceTimersByTimeAsync(5_000);
      refuse(new Error('denied'));
      // A fixed wait: a second warning that never comes cannot be waited for.
      await vi.advanceTimersByTimeAsync(10);
      expect(onWarn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps an answer inside the limit on disk, with no warning and no timer left', async () => {
    useStorageClock();
    try {
      const onWarn = vi.fn();
      const root = new FakeDirectoryHandle('root');
      const storage = heldStorage();
      const br = recorderOver(storage.root, onWarn);
      br.start();
      FakeMR.last!.emit(150);
      await vi.advanceTimersByTimeAsync(4_000);
      storage.release(root);
      await br.whenOpen();
      expect(br.dirName).toMatch(/^openmeet-backup-\d{13}$/);
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(10_000);
      FakeMR.last!.emit(250);
      const result = await br.stop();

      expect(result?.size).toBe(400);
      expect(result instanceof File).toBe(true);
      expect(br.dirName).not.toBeNull();
      const backups = await findBackups(async () => root as never);
      expect(backups).toHaveLength(1);
      expect(backups[0]!.size).toBe(400);
      expect(onWarn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('BackupRecorder — WAV backup and crash safety', () => {
  it('assembles a valid WAV with a correct header after simulated crash (no stop())', async () => {
    const root = new FakeDirectoryHandle('root');
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mimeType: 'audio/wav',
      fileName: 'openmeet-backup-audio',
      opfsRoot: async () => root as never,
    });
    br.start();
    await Promise.resolve();

    const fmt = { sampleRate: 48000, channels: 1, bitDepth: 24 };
    const placeholderHeader = wavHeader(fmt, 0); // dataBytes = 0 placeholder
    const pcm1 = new Uint8Array(144);
    pcm1.fill(1);
    const pcm2 = new Uint8Array(288);
    pcm2.fill(2);

    br.writeChunk(placeholderHeader);
    await waitForSavedParts(root, 1);
    br.writeChunk(pcm1.buffer as ArrayBuffer);
    await waitForSavedParts(root, 2);
    br.writeChunk(pcm2.buffer as ArrayBuffer);
    await waitForSavedParts(root, 3);

    // Simulated crash: br.stop() was never called!
    const backups = await findBackups(async () => root as never);
    expect(backups).toHaveLength(1);
    const wavFile = backups[0]!;
    expect(wavFile.name).toMatch(/\.wav$/);
    expect(wavFile.type).toBe('audio/wav');
    expect(wavFile.size).toBe(WAV_HEADER_BYTES + 144 + 288);

    const buf = await wavFile.arrayBuffer();
    const view = new DataView(buf);
    // RIFF header
    expect(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3))).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(WAV_HEADER_BYTES - 8 + 144 + 288);
    expect(String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11))).toBe('WAVE');
    // data chunk
    expect(String.fromCharCode(view.getUint8(72), view.getUint8(73), view.getUint8(74), view.getUint8(75))).toBe('data');
    expect(view.getUint32(76, true)).toBe(144 + 288);
  });

  it('assembles a WAV whose first part is a header with room reserved after WAVE, 80 bytes long', async () => {
    const root = new FakeDirectoryHandle('root');
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mimeType: 'audio/wav',
      fileName: 'openmeet-backup-audio',
      opfsRoot: async () => root as never,
    });
    br.start();
    await Promise.resolve();

    const head = new Uint8Array(80);
    const v = new DataView(head.buffer);
    const ascii = (at: number, text: string) => [...text].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    ascii(0, 'RIFF');
    v.setUint32(4, 72, true);
    ascii(8, 'WAVE');
    ascii(12, 'JUNK');
    v.setUint32(16, 28, true);
    ascii(48, 'fmt ');
    v.setUint32(52, 16, true);
    v.setUint16(56, 1, true);
    v.setUint16(58, 1, true);
    v.setUint32(60, 48000, true);
    v.setUint32(64, 144000, true);
    v.setUint16(68, 3, true);
    v.setUint16(70, 24, true);
    ascii(72, 'data');

    br.writeChunk(head.buffer as ArrayBuffer);
    await waitForSavedParts(root, 1);
    br.writeChunk(new Uint8Array(144).fill(1).buffer as ArrayBuffer);
    await waitForSavedParts(root, 2);
    // Ends part-way through a 3-byte frame.
    br.writeChunk(new Uint8Array(290).fill(2).buffer as ArrayBuffer);
    await waitForSavedParts(root, 3);

    const backups = await findBackups(async () => root as never);
    expect(backups).toHaveLength(1);
    const bytes = new Uint8Array(await backups[0]!.arrayBuffer());
    expect(bytes.byteLength).toBe(80 + 144 + 290);
    const out = new DataView(bytes.buffer);
    expect(out.getUint32(4, true)).toBe(72 + 432);
    expect(out.getUint32(76, true)).toBe(432);
    // Everything but the two size fields is the head as it was, and the sound follows it untouched.
    expect(Array.from(bytes.subarray(8, 76))).toEqual(Array.from(head.subarray(8, 76)));
    expect(Array.from(bytes.subarray(80, 224))).toEqual(Array.from(new Uint8Array(144).fill(1)));
    expect(Array.from(bytes.subarray(224))).toEqual(Array.from(new Uint8Array(290).fill(2)));
  });

  it('a WAV BackupRecorder over a fake frameSource, stopped cleanly, assembles to exactly WAV_HEADER_BYTES + pcmBytes with correct size fields', async () => {
    const root = new FakeDirectoryHandle('root');
    const pcmBytes = 30; // 10 samples * 3 bytes
    const samples = [0.1, 0.2, 0.3, 0.4, 0.5, -0.1, -0.2, -0.3, -0.4, -0.5];
    const br = new BackupRecorder({
      stream: { getAudioTracks: () => [{} as MediaStreamTrack] } as unknown as MediaStream,
      mimeType: 'audio/wav',
      opfsRoot: async () => root as never,
      frameSource: fakeSourceOf([fakeFrame(samples)]),
    });
    br.start();
    await Promise.resolve();
    await waitForSavedParts(root, 1); // the header, written when the frame was read

    const file = await br.stop();
    expect(file).not.toBeNull();
    expect(file?.size).toBe(WAV_HEADER_BYTES + pcmBytes);

    const buf = await file!.arrayBuffer();
    const view = new DataView(buf);
    expect(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3))).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(WAV_HEADER_BYTES - 8 + pcmBytes);
    expect(String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11))).toBe('WAVE');
    expect(String.fromCharCode(view.getUint8(72), view.getUint8(73), view.getUint8(74), view.getUint8(75))).toBe('data');
    expect(view.getUint32(76, true)).toBe(pcmBytes);
  });

  it('assembles a WAV whose first part is a 44-byte header with no reserved room', async () => {
    const root = new FakeDirectoryHandle('root');
    const br = new BackupRecorder({
      stream: {} as MediaStream,
      mimeType: 'audio/wav',
      fileName: 'openmeet-backup-audio',
      opfsRoot: async () => root as never,
    });
    br.start();
    await Promise.resolve();

    // RIFF, size, WAVE (12 bytes), fmt (24), data (8).
    const head = new Uint8Array(44);
    const v = new DataView(head.buffer);
    const ascii = (at: number, text: string) => [...text].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    ascii(0, 'RIFF');
    v.setUint32(4, 36, true);
    ascii(8, 'WAVE');
    ascii(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, 48000, true);
    v.setUint32(28, 144000, true);
    v.setUint16(32, 3, true);
    v.setUint16(34, 24, true);
    ascii(36, 'data');

    // The first part holds the header and the start of the sound, so the sound after it is cut from where the header ends.
    const first = new Uint8Array(44 + 144);
    first.set(head);
    first.fill(1, 44);
    br.writeChunk(first.buffer as ArrayBuffer);
    await waitForSavedParts(root, 1);
    br.writeChunk(new Uint8Array(288).fill(2).buffer as ArrayBuffer);
    await waitForSavedParts(root, 2);

    const backups = await findBackups(async () => root as never);
    expect(backups).toHaveLength(1);
    const bytes = new Uint8Array(await backups[0]!.arrayBuffer());
    expect(bytes.byteLength).toBe(44 + 144 + 288);
    const out = new DataView(bytes.buffer);
    expect(out.getUint32(4, true)).toBe(36 + 432);
    expect(out.getUint32(40, true)).toBe(432);
    expect(Array.from(bytes.subarray(44, 188))).toEqual(Array.from(new Uint8Array(144).fill(1)));
    expect(Array.from(bytes.subarray(188))).toEqual(Array.from(new Uint8Array(288).fill(2)));
  });
});

describe('take journal — small closed parts in browser storage', () => {
  const INIT = { room: 'abc-defg-hij', recordingId: 'r1', take: 1, hostStartMs: 1759824000000 };
  const TAKE_DIR = 'openmeet-take-1759824000000-abc-defg-hij';

  function ab(n: number, fill = 7): ArrayBuffer {
    return new Uint8Array(n).fill(fill).buffer;
  }

  function takeDirOf(root: FakeDirectoryHandle): FakeDirectoryHandle {
    return root.entries.get(TAKE_DIR) as FakeDirectoryHandle;
  }

  function fileDirOf(root: FakeDirectoryHandle, name: string): FakeDirectoryHandle {
    return takeDirOf(root).entries.get(name) as FakeDirectoryHandle;
  }

  function open(root: FakeDirectoryHandle) {
    return openTakeJournal(INIT, async () => root as never);
  }

  async function putPart(dir: FakeDirectoryHandle, name: string, bytes: Uint8Array<ArrayBuffer>) {
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    if (bytes.length > 0) await writable.write(bytes);
    await writable.close();
    return handle;
  }

  it('a part survives a dropped journal and the next session continues it', async () => {
    const root = new FakeDirectoryHandle('root');
    const first = await open(root);
    expect(first).not.toBeNull();
    expect(first!.dirName).toBe(TAKE_DIR);
    expect(first!.root).toBe(root);

    const file = first!.file('guest_r.mp4');
    file.append(0, ab(4));
    await file.commit(1);

    const second = await open(root);
    expect(await second!.file('guest_r.mp4').position()).toEqual({ nextIdx: 1, end: 4 });
    expect(second!.bytes).toBe(4);

    second!.file('guest_r.mp4').append(4, ab(4));
    await second!.file('guest_r.mp4').commit(2);

    expect([...fileDirOf(root, 'guest_r.mp4').entries.keys()]).toEqual([
      '000000-0-1.part',
      '000001-4-2.part',
    ]);
  });

  it('bytes appended but never committed are gone, and the journal is no backup', async () => {
    const root = new FakeDirectoryHandle('root');
    const first = await open(root);
    first!.file('guest_r.mp4').append(0, ab(4));
    await first!.file('guest_r.mp4').commit(1);
    first!.file('guest_r.mp4').append(4, ab(4));
    await first!.file('guest_r.mp4').commit(2);
    first!.file('guest_r.mp4').append(8, ab(4)); // never committed

    const second = await open(root);
    expect(await second!.file('guest_r.mp4').position()).toEqual({ nextIdx: 2, end: 8 });
    expect(second!.bytes).toBe(8);

    expect(await findBackups(async () => root as never)).toEqual([]);
    expect(root.entries.has(TAKE_DIR)).toBe(true);
  });

  it('an empty part changes nothing', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    await file.commit(1);
    await putPart(fileDirOf(root, 'guest_r.mp4'), '000001-4-2.part', new Uint8Array());
    await putPart(fileDirOf(root, 'guest_r.mp4'), '000002-99999999999999999999-3.part', new Uint8Array(4));

    expect(await file.position()).toEqual({ nextIdx: 1, end: 4 });
    expect(await file.parts()).toEqual([{ offset: 0, size: 4 }]);
  });

  it('a missing seq or an unreadable part ends the file', async () => {
    // Removal that must fail this test: returning cut only when bySeq.size > seq in readParts.
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = await takeDirOf(root).getDirectoryHandle('guest_r.mp4', { create: true });
    await putPart(dir, '000000-0-1.part', new Uint8Array(4));
    await putPart(dir, '000002-4-3.part', new Uint8Array(8));

    expect(await journal.file('guest_r.mp4').position()).toEqual({ nextIdx: 1, end: 4, cut: true });

    const unreadable = await takeDirOf(root).getDirectoryHandle('guest_u.mp4', { create: true });
    await putPart(unreadable, '000000-0-1.part', new Uint8Array(4));
    const gone = await putPart(unreadable, '000001-4-2.part', new Uint8Array(8));
    gone.getFile = async () => {
      throw new Error('gone');
    };
    await putPart(unreadable, '000002-12-3.part', new Uint8Array(8));

    expect(await journal.file('guest_u.mp4').position()).toEqual({ nextIdx: 1, end: 4, cut: true });

    const zeroMiddle = await takeDirOf(root).getDirectoryHandle('guest_z.mp4', { create: true });
    await putPart(zeroMiddle, '000000-0-1.part', new Uint8Array(4));
    await putPart(zeroMiddle, '000001-4-2.part', new Uint8Array(0));
    await putPart(zeroMiddle, '000002-4-3.part', new Uint8Array(4));

    expect(await journal.file('guest_z.mp4').position()).toStrictEqual({ nextIdx: 3, end: 8 });
  });

  it('a refused append and a commit with no runs write nothing', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');
    file.append(-1, ab(4));
    file.append(1.5, ab(4));
    file.append(0, new ArrayBuffer(0));
    await expect(file.commit(1)).resolves.toBeUndefined();

    expect(await file.position()).toBeNull();
    expect(file.dead).toBe(false);
    expect(takeDirOf(root).entries.has('guest_r.mp4')).toBe(false);

    await expect(journal.file('guest_c.mp4').commit(1)).resolves.toBeUndefined();
    expect(takeDirOf(root).entries.has('guest_c.mp4')).toBe(false);
  });

  it('a write that does not continue the last one starts a new part, and replay walks them', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4, 1));
    file.append(1000, ab(44, 2));
    await file.commit(2);

    expect([...fileDirOf(root, 'guest_r.mp4').entries.keys()]).toEqual([
      '000000-0-2.part',
      '000001-1000-2.part',
    ]);
    expect(await file.position()).toEqual({ nextIdx: 2, end: 1044 });
    expect(await file.parts()).toEqual([
      { offset: 0, size: 4 },
      { offset: 1000, size: 44 },
    ]);

    const written: { position: number; first: number; size: number }[] = [];
    const end = await journal.replay('guest_r.mp4', {
      write: async (position, data) => {
        const bytes = new Uint8Array(await data.arrayBuffer());
        written.push({ position, first: bytes[0]!, size: bytes.byteLength });
      },
    });
    expect(end).toBe(1044);
    expect(written).toEqual([
      { position: 0, first: 1, size: 4 },
      { position: 1000, first: 2, size: 44 },
    ]);
  });

  it('a failed part is retried once, and a part that fails twice kills the whole journal', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = await takeDirOf(root).getDirectoryHandle('guest_r.mp4', { create: true });
    const part = await dir.getFileHandle('000000-0-1.part', { create: true });
    const realCreate = part.createWritable.bind(part);
    let attempts = 0;
    part.createWritable = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('transient disk error');
      return realCreate();
    };

    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    await file.commit(1);
    expect(attempts).toBe(2);
    expect(await file.position()).toEqual({ nextIdx: 1, end: 4 });
    expect(file.dead).toBe(false);

    const brokenRoot = new FakeDirectoryHandle('root');
    const broken = (await open(brokenRoot))!;
    const brokenDir = await takeDirOf(brokenRoot).getDirectoryHandle('guest_r.mp4', { create: true });
    brokenDir.getFileHandle = async (name) =>
      ({
        kind: 'file',
        name,
        createWritable: async () => {
          throw new Error('disk full');
        },
        getFile: async () => {
          throw new Error('unreadable');
        },
      }) as never;

    const dead = broken.file('guest_r.mp4');
    dead.append(0, ab(4));
    await expect(dead.commit(1)).resolves.toBeUndefined();
    expect(broken.bytes).toBe(0);
    expect(dead.dead).toBe(true);
    expect(broken.dead).toBe(true);
    expect(await dead.position()).toBeNull();

    dead.append(0, ab(4));
    await expect(dead.commit(1)).resolves.toBeUndefined();
    const other = broken.file('guest_c.mp4');
    other.append(0, ab(4));
    await expect(other.commit(1)).resolves.toBeUndefined();
    expect(broken.bytes).toBe(0);
    expect(takeDirOf(brokenRoot).entries.has('guest_c.mp4')).toBe(false);
  });

  it('a double failure drops the waiting commit without writing its runs', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = await takeDirOf(root).getDirectoryHandle('guest_r.mp4', { create: true });
    const realGetFile = dir.getFileHandle.bind(dir);
    dir.getFileHandle = async (name, opts) => {
      if (name === '000000-0-1.part') {
        return {
          kind: 'file',
          name,
          createWritable: async () => {
            throw new Error('disk full');
          },
        } as never;
      }
      return realGetFile(name, opts);
    };

    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    const first = file.commit(1);
    file.append(4, ab(4));
    const second = file.commit(2);

    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();

    expect(journal.dead).toBe(true);
    expect(file.dead).toBe(true);
    expect(journal.bytes).toBe(0);
    expect([...dir.entries.keys()]).toEqual([]);
    expect(await file.position()).toBeNull();
  });

  it('a run flood is bounded to eight parts and the journal stays alive', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');
    for (let i = 0; i < 9; i++) file.append(i * 100, ab(4));

    await file.commit(1);
    expect(file.dead).toBe(false);
    expect(fileDirOf(root, 'guest_r.mp4').entries.size).toBe(8);

    file.append(900, ab(4));
    await file.commit(2);
    expect(fileDirOf(root, 'guest_r.mp4').entries.size).toBe(9);
  });

  it('a commit in flight is not shared', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    const first = file.commit(1);
    file.append(4, ab(4));
    const second = file.commit(2);

    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    expect([...fileDirOf(root, 'guest_r.mp4').entries.keys()]).toEqual([
      '000000-0-1.part',
      '000001-4-2.part',
    ]);
    expect(await file.position()).toEqual({ nextIdx: 2, end: 8 });
  });

  it('openTakeJournal returns null and never rejects on unusable input', async () => {
    await expect(
      openTakeJournal(INIT, async () => {
        throw new Error('no storage');
      }),
    ).resolves.toBeNull();
    await expect(openTakeJournal(INIT, async () => ({}) as never)).resolves.toBeNull();

    const noWritable = {
      kind: 'directory',
      name: 'root',
      getDirectoryHandle: async () => noWritable,
      getFileHandle: async (name: string) => ({ kind: 'file', name }),
      removeEntry: async () => {},
    };
    await expect(openTakeJournal(INIT, async () => noWritable as never)).resolves.toBeNull();

    const root = new FakeDirectoryHandle('root');
    await expect(openTakeJournal({ ...INIT, room: '' }, async () => root as never)).resolves.toBeNull();
    await expect(openTakeJournal({ ...INIT, hostStartMs: NaN }, async () => root as never)).resolves.toBeNull();
    expect(root.entries.size).toBe(0);
  });

  it('openTakeJournal asks for persistent storage', async () => {
    const persist = vi.fn().mockResolvedValue(true);
    vi.stubGlobal('navigator', { storage: { persist } });
    try {
      const root = new FakeDirectoryHandle('root');
      const journal = await open(root);
      expect(journal).not.toBeNull();
      expect(persist).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('note() changes the notes object in place', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const notes = journal.notes;
    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));

    expect(journal.notes).toBe(notes);
    expect(notes.files).toEqual([{ file: 'guest_r.mp4', kind: 'camera' }]);
  });

  it('file() is memoised and refuses anything that is not a plain file name', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    expect(journal.file('guest_r.mp4')).toBe(journal.file('guest_r.mp4'));
    expect(journal.file('guest_r.mp4').dead).toBe(false);

    const escaped = journal.file('../guest_r.mp4');
    expect(escaped.dead).toBe(true);
    expect(await escaped.position()).toBeNull();
    expect(await escaped.parts()).toEqual([]);
    await expect(escaped.commit(1)).resolves.toBeUndefined();

    const dotdot = journal.file('..');
    expect(dotdot.dead).toBe(true);
    expect(await dotdot.position()).toBeNull();
    await expect(dotdot.commit(1)).resolves.toBeUndefined();
    expect(takeDirOf(root).entries.has('../guest_r.mp4')).toBe(false);
    expect(takeDirOf(root).entries.has('..')).toBe(false);
  });

  it('finish() removes the directory, and a failed removal leaves the finished marker', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    journal.file('guest_r.mp4').append(0, ab(4));
    await journal.file('guest_r.mp4').commit(1);

    await expect(journal.finish()).resolves.toBeUndefined();
    expect(root.entries.has(TAKE_DIR)).toBe(false);

    const reopen = (await open(root))!;
    expect(reopen.bytes).toBe(0);
    expect(await reopen.file('guest_r.mp4').position()).toBeNull();

    const locked = new FakeDirectoryHandle('root');
    const lockedJournal = (await open(locked))!;
    locked.removeEntry = async () => {
      throw new Error('locked');
    };
    await expect(lockedJournal.finish()).resolves.toBeUndefined();
    expect(takeDirOf(locked).entries.has('finished')).toBe(true);
  });

  it('a commit caught by finish() is not a failure', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = takeDirOf(root);
    // The part's directory lookup fails twice, as it does once finish() has
    // removed the directory under a commit that was already running.
    dir.getDirectoryHandle = async () => {
      throw new Error('gone');
    };
    // Hold finish() inside its marker write, so the failing commit settles
    // while the journal is already finished but not yet removed.
    const realGetFile = dir.getFileHandle.bind(dir);
    let releaseMarker!: () => void;
    const markerHold = new Promise<void>((resolve) => {
      releaseMarker = resolve;
    });
    dir.getFileHandle = async (name, opts) => {
      if (name === 'finished') await markerHold;
      return realGetFile(name, opts);
    };

    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    const committing = file.commit(1);
    const finishing = journal.finish();
    await committing;

    expect(journal.dead).toBe(false);
    expect(file.dead).toBe(false);

    releaseMarker();
    await finishing;
    expect(root.entries.has(TAKE_DIR)).toBe(false);
  });

  it('finish() retries locked removals, rewrites finished, and drops queued commits', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = takeDirOf(root);
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    await file.commit(1);

    vi.useFakeTimers();
    try {

      const fileDir = fileDirOf(root, 'guest_r.mp4');
      const createdParts: string[] = [];
      const realFileGet = fileDir.getFileHandle.bind(fileDir);
      let closeHeld = true;
      let releaseClose!: () => void;
      const closeGate = new Promise<void>((r) => {
        releaseClose = r;
      });
      fileDir.getFileHandle = async (name, opts) => {
        if (name.endsWith('.part')) createdParts.push(name);
        const handle = await realFileGet(name, opts);
        if (name.startsWith('000001-')) {
          const realCreate = handle.createWritable.bind(handle);
          handle.createWritable = async () => {
            const w = await realCreate();
            return {
              write: w.write,
              close: async () => {
                await closeGate;
                closeHeld = false;
                await w.close();
              },
            };
          };
        }
        return handle;
      };

      const realRemove = root.removeEntry.bind(root);
      let removeCalls = 0;
      root.removeEntry = async (name, opts) => {
        removeCalls += 1;
        if (closeHeld) {
          dir.entries.delete('finished');
          throw Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' });
        }
        return realRemove(name, opts);
      };

      file.append(4, ab(4));
      const active = file.commit(2);
      file.append(8, ab(4));
      const queued = file.commit(3);
      await vi.advanceTimersByTimeAsync(0);

      const finishing = journal.finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(removeCalls).toBe(1);
      expect(dir.entries.has('finished')).toBe(true);

      await vi.advanceTimersByTimeAsync(250);
      expect(removeCalls).toBe(2);
      expect(dir.entries.has('finished')).toBe(true);

      await vi.advanceTimersByTimeAsync(250);
      expect(removeCalls).toBe(3);
      expect(dir.entries.has('finished')).toBe(true);

      releaseClose();
      await active;
      await queued;
      await vi.advanceTimersByTimeAsync(250);
      await finishing;

      expect(root.entries.has(TAKE_DIR)).toBe(false);
      expect(createdParts.filter((p) => p.startsWith('000002-'))).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('findTakeJournals and findFinishedTakeJournals rewrite finished when removal is refused', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = takeDirOf(root);
    journal.file('guest_r.mp4').append(0, ab(6));
    await journal.file('guest_r.mp4').commit(1);
    await dir.getFileHandle('finished', { create: true });

    root.removeEntry = async () => {
      dir.entries.delete('finished');
      throw Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' });
    };

    expect(await findTakeJournals(async () => root as never)).toEqual([]);
    expect(dir.entries.has('finished')).toBe(true);

    const finished = await findFinishedTakeJournals(async () => root as never);
    expect(dir.entries.has('finished')).toBe(true);
    expect(finished).toEqual([
      { dirName: TAKE_DIR, room: INIT.room, startedMs: INIT.hostStartMs, bytes: 6 },
    ]);
  });

  it('findFinishedTakeJournals skips .probe, handles unreadable .part listings, and omits gone dirs', async () => {
    const root = new FakeDirectoryHandle('root');
    const lockedName = 'openmeet-take-1759824000001-abc-defg-hij';
    const unreadableName = 'openmeet-take-1759824000002-abc-defg-hij';
    const removedName = 'openmeet-take-1759824000003-abc-defg-hij';
    const missingName = 'openmeet-take-1759824000004-abc-defg-hij';

    const lockedDir = await root.getDirectoryHandle(lockedName, { create: true });
    await lockedDir.getFileHandle('finished', { create: true });
    const realLockedGet = lockedDir.getFileHandle.bind(lockedDir);
    lockedDir.getFileHandle = async (name, opts) => {
      if (name === '.probe') throw new Error('probe refused');
      return realLockedGet(name, opts);
    };
    const lockedFileDir = await lockedDir.getDirectoryHandle('guest_r.mp4', { create: true });
    await putPart(lockedFileDir, '000000-0-1.part', new Uint8Array(12).fill(1));
    const badPart = await lockedFileDir.getFileHandle('000001-12-2.part', { create: true });
    badPart.getFile = async () => {
      throw new Error('unreadable');
    };

    const unreadableDir = await root.getDirectoryHandle(unreadableName, { create: true });
    await unreadableDir.getFileHandle('finished', { create: true });
    const unreadableFileDir = await unreadableDir.getDirectoryHandle('guest_r.mp4', { create: true });
    unreadableFileDir.values = () => {
      throw new Error('list failed');
    };
    unreadableFileDir[Symbol.asyncIterator] = () => {
      throw new Error('list failed');
    };

    const removedDir = await root.getDirectoryHandle(removedName, { create: true });
    await removedDir.getFileHandle('finished', { create: true });
    const missingDir = await root.getDirectoryHandle(missingName, { create: true });
    await missingDir.getFileHandle('finished', { create: true });

    const realRemove = root.removeEntry.bind(root);
    root.removeEntry = async (name, opts) => {
      if (name === lockedName || name === unreadableName) {
        throw Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' });
      }
      if (name === missingName) {
        throw Object.assign(new Error('gone'), { name: 'NotFoundError' });
      }
      return realRemove(name, opts);
    };

    expect(await findTakeJournals(async () => root as never)).toEqual([]);
    expect(await findFinishedTakeJournals(async () => root as never)).toEqual([
      { dirName: unreadableName, room: 'abc-defg-hij', startedMs: 1759824000002, bytes: 0 },
      { dirName: lockedName, room: 'abc-defg-hij', startedMs: 1759824000001, bytes: 12 },
    ]);
  });

  it('finish() stops retrying NoModificationAllowedError after 20 s and leaves finished on disk', async () => {
    vi.useFakeTimers();
    try {
      const root = new FakeDirectoryHandle('root');
      const journal = (await open(root))!;
      const dir = takeDirOf(root);
      let removeCalls = 0;
      root.removeEntry = async () => {
        removeCalls += 1;
        throw Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' });
      };

      let done = false;
      const finishing = journal.finish().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(19_999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await finishing;

      expect(done).toBe(true);
      expect(removeCalls).toBe(81);
      expect(dir.entries.has('finished')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('finish() stops immediately on non-retryable error and leaves finished on disk', async () => {
    vi.useFakeTimers();
    try {
      const root = new FakeDirectoryHandle('root');
      const journal = (await open(root))!;
      const dir = takeDirOf(root);
      let removeCalls = 0;
      root.removeEntry = async () => {
        removeCalls += 1;
        throw Object.assign(new Error('denied'), { name: 'SecurityError' });
      };

      await journal.finish();
      expect(removeCalls).toBe(1);
      expect(dir.entries.has('finished')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('finish() mid-commit skips remaining runs and take.json', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = takeDirOf(root);
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    await file.commit(1);

    const fileDir = fileDirOf(root, 'guest_r.mp4');
    const realFileGet = fileDir.getFileHandle.bind(fileDir);
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((r) => {
      releaseClose = r;
    });
    let closeStarted!: () => void;
    const closeStartedP = new Promise<void>((r) => {
      closeStarted = r;
    });
    fileDir.getFileHandle = async (name, opts) => {
      const handle = await realFileGet(name, opts);
      if (name.startsWith('000001-')) {
        const realCreate = handle.createWritable.bind(handle);
        handle.createWritable = async () => {
          const w = await realCreate();
          return {
            write: w.write,
            close: async () => {
              closeStarted();
              await closeGate;
              await w.close();
            },
          };
        };
      }
      return handle;
    };
    root.removeEntry = async () => {
      throw Object.assign(new Error('denied'), { name: 'SecurityError' });
    };

    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));
    file.append(4, ab(4));
    file.append(12, ab(4));
    const committing = file.commit(2);
    await closeStartedP;
    await journal.finish();
    releaseClose();
    await committing;

    const partNames = [...fileDir.entries.keys()].filter((n) => n.endsWith('.part')).sort();
    expect(partNames).toEqual(['000000-0-1.part', '000001-4-2.part']);
    expect(dir.entries.has('take.json')).toBe(false);
  });

  it('finish() during the only run of a commit with a note waiting writes no take.json', async () => {
    // Removal that must fail this test: the finished check in flushNotes.
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = takeDirOf(root);
    const file = journal.file('guest_r.mp4');
    const fileDir = await dir.getDirectoryHandle('guest_r.mp4', { create: true });
    const realFileGet = fileDir.getFileHandle.bind(fileDir);
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((r) => {
      releaseClose = r;
    });
    let closeStarted!: () => void;
    const closeStartedP = new Promise<void>((r) => {
      closeStarted = r;
    });
    fileDir.getFileHandle = async (name, opts) => {
      const handle = await realFileGet(name, opts);
      const realCreate = handle.createWritable.bind(handle);
      handle.createWritable = async () => {
        const w = await realCreate();
        return {
          write: w.write,
          close: async () => {
            closeStarted();
            await closeGate;
            await w.close();
          },
        };
      };
      return handle;
    };
    root.removeEntry = async () => {
      throw Object.assign(new Error('denied'), { name: 'SecurityError' });
    };

    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));
    file.append(0, ab(4));
    const committing = file.commit(1);
    await closeStartedP;
    await journal.finish();
    releaseClose();
    await committing;

    expect(dir.entries.has('take.json')).toBe(false);
  });

  it('finish() does not wait for a hung inFlight commit when removeEntry succeeds', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    await file.commit(1);

    const fileDir = fileDirOf(root, 'guest_r.mp4');
    const realFileGet = fileDir.getFileHandle.bind(fileDir);
    fileDir.getFileHandle = async (name, opts) => {
      const handle = await realFileGet(name, opts);
      if (name.startsWith('000001-')) {
        const realCreate = handle.createWritable.bind(handle);
        handle.createWritable = async () => {
          const w = await realCreate();
          return {
            write: w.write,
            close: () => new Promise<void>(() => {}),
          };
        };
      }
      return handle;
    };

    file.append(4, ab(4));
    void file.commit(2);
    await Promise.resolve();
    await journal.finish();
    expect(root.entries.has(TAKE_DIR)).toBe(false);
  });

  it('a finished journal writes nothing more', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = takeDirOf(root);
    await journal.finish();

    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    await file.commit(1);

    expect(dir.entries.has('guest_r.mp4')).toBe(false);
    expect(journal.bytes).toBe(0);
    expect(journal.dead).toBe(false);
    expect(file.dead).toBe(false);
  });

  it('hostile input does not throw or break later steps', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');

    const hostileValues = [
      'wrong',
      1e25,
      Infinity,
      -1e25,
      NaN,
      -5,
      '',
      null,
      undefined,
      {},
      [],
      'text\nwith\nnewlines',
      'text"with\'quotes',
      '../traversal',
    ];

    for (const val of hostileValues) {
      // commit(nextIdx)
      await expect(file.commit(val as never)).resolves.toBeUndefined();
      // append(offset, data)
      expect(() => file.append(val as never, val as never)).not.toThrow();
      expect(() => file.append(val as never, ab(4))).not.toThrow();
      expect(() => file.append(0, val as never)).not.toThrow();
      // file(name)
      const f = journal.file(val as never);
      expect(f.dead).toBe(true);
      await expect(f.commit(1)).resolves.toBeUndefined();
      await expect(f.position()).resolves.toBeNull();
      await expect(f.parts()).resolves.toEqual([]);
    }
  });

  it('a waiting commit is named with the largest nextIdx among the calls it resolves', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');

    file.append(0, ab(4));
    const first = file.commit(1);

    file.append(4, ab(4));
    const second = file.commit(5);
    const third = file.commit(10);
    const fourth = file.commit(3);

    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    await expect(third).resolves.toBeUndefined();
    await expect(fourth).resolves.toBeUndefined();

    expect([...fileDirOf(root, 'guest_r.mp4').entries.keys()]).toEqual([
      '000000-0-1.part',
      '000001-4-10.part',
    ]);
    expect(await file.position()).toEqual({ nextIdx: 10, end: 8 });
  });

  it('contiguous appends in one commit coalesce into a single part', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4, 1));
    file.append(4, ab(4, 2));
    await file.commit(1);

    expect([...fileDirOf(root, 'guest_r.mp4').entries.keys()]).toEqual(['000000-0-1.part']);
    expect(await file.position()).toEqual({ nextIdx: 1, end: 8 });
    expect(await file.parts()).toEqual([{ offset: 0, size: 8 }]);
  });

  it('a later part rewriting an earlier offset does not shrink position().end', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');
    file.append(1000, ab(50));
    await file.commit(1);
    file.append(0, ab(44));
    await file.commit(2);

    expect(await file.position()).toEqual({ nextIdx: 2, end: 1050 });
  });

  it('replay stops at an unreadable part or failed write and resolves without rejecting', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    await file.commit(1);
    file.append(4, ab(4));
    await file.commit(2);

    const dir = fileDirOf(root, 'guest_r.mp4');
    const part2 = (await dir.getFileHandle('000001-4-2.part')) as FakeFileHandle;
    const realGetFile = part2.getFile.bind(part2);
    let calls = 0;
    part2.getFile = async () => {
      calls += 1;
      if (calls > 1) throw new Error('corrupt part during replay');
      return realGetFile();
    };

    const written: number[] = [];
    const end = await journal.replay('guest_r.mp4', {
      write: async (pos) => {
        written.push(pos);
      },
    });
    expect(end).toBe(4);
    expect(written).toEqual([0]);

    // Also test into.write throwing
    file.append(8, ab(4));
    await file.commit(3);
    const end2 = await journal.replay('guest_r.mp4', {
      write: async (pos) => {
        if (pos > 0) throw new Error('write failed');
      },
    });
    expect(end2).toBe(4);
  });

  async function putText(dir: FakeDirectoryHandle, name: string, text: string) {
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(new Blob([text]));
    await writable.close();
    return handle;
  }

  function record(overrides: Record<string, unknown> = {}) {
    return {
      room: 'abc-defg-hij',
      recordingId: 'r1',
      take: 1,
      hostStartMs: 1759824000000,
      files: [],
      backups: [],
      markers: [],
      ...overrides,
    };
  }

  function listed(root: FakeDirectoryHandle) {
    return findTakeJournals(async () => root as never);
  }

  it('notes round-trip through take.json', async () => {
    const root = new FakeDirectoryHandle('root');
    const first = (await open(root))!;
    first.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', key: 'k1', slot: 0, who: 'Bob' }));
    first.file('guest_r.mp4').append(0, ab(4));
    await first.file('guest_r.mp4').commit(1);

    const second = (await open(root))!;
    expect(second.notesOk).toBe(true);
    expect(second.notes).toEqual({
      room: 'abc-defg-hij',
      recordingId: 'r1',
      take: 1,
      hostStartMs: 1759824000000,
      files: [{ file: 'guest_r.mp4', kind: 'camera', key: 'k1', slot: 0, who: 'Bob' }],
      backups: [],
      markers: [],
    });
  });

  it('keeps the mark of a host file that never had a camera, and only a true one', async () => {
    const root = new FakeDirectoryHandle('root');
    const dir = 'openmeet-backup-host-1759824000000-abc-defg-hij';
    const first = (await open(root))!;
    first.note((n) =>
      n.backups.push(
        { dir, file: 'host_r.mp4', kind: 'camera', audioOnly: true },
        { dir, file: 'host_s.mp4', kind: 'camera', audioOnly: 'yes' as unknown as true }
      )
    );
    first.file('guest_r.mp4').append(0, ab(4));
    await first.file('guest_r.mp4').commit(1);

    expect((await open(root))!.notes.backups).toEqual([
      { dir, file: 'host_r.mp4', kind: 'camera', audioOnly: true },
      { dir, file: 'host_s.mp4', kind: 'camera' },
    ]);
  });

  it('a commit keeps the hash state beside the position it committed', async () => {
    const root = new FakeDirectoryHandle('root');
    const first = (await open(root))!;
    first.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', key: 'k1', slot: 0 }));
    const state = { words: [1, 2, 3, 4, 5, 6, 7, 8], remainder: [9, 10, 11], length: 3 };
    first.file('guest_r.mp4').append(0, ab(4));
    await first.file('guest_r.mp4').commit(1, state);

    const second = (await open(root))!;
    expect(second.notesOk).toBe(true);
    expect(second.notes.files[0]?.sha256State).toEqual({ nextIdx: 1, ...state });
    expect(await second.file('guest_r.mp4').position()).toEqual({ nextIdx: 1, end: 4 });
  });

  it('markEnded flushes a dirty short note, writes ended, and survives reopening', async () => {
    const root = new FakeDirectoryHandle('root');
    const first = (await open(root))!;
    first.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', key: 'k1', slot: 0 }));
    first.file('guest_r.mp4').append(0, ab(4));
    await first.file('guest_r.mp4').commit(1);

    first.note((n) => {
      n.files[0]!.short = true;
    });
    await first.markEnded();

    expect(first.ended).toBe(true);
    expect(takeDirOf(root).entries.has('ended')).toBe(true);

    const second = (await open(root))!;
    expect(second.ended).toBe(true);
    expect(second.notes.files[0]?.short).toBe(true);
  });

  it('markEnded still writes ended when a note arrives during its take.json write', async () => {
    // Change that must fail this test: deciding by notesDirty in markEnded instead of the write result.
    const root = new FakeDirectoryHandle('root');
    const first = (await open(root))!;
    const dir = takeDirOf(root);
    first.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', key: 'k1', slot: 0, short: true }));
    first.file('guest_r.mp4').append(0, ab(4));
    await first.file('guest_r.mp4').commit(1);

    const realGetFile = dir.getFileHandle.bind(dir);
    let closeStarted!: () => void;
    const closeStartedP = new Promise<void>((r) => {
      closeStarted = r;
    });
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((r) => {
      releaseClose = r;
    });
    dir.getFileHandle = async (name, opts) => {
      const handle = await realGetFile(name, opts);
      if (name === 'take.json') {
        const realCreate = handle.createWritable.bind(handle);
        handle.createWritable = async () => {
          const w = await realCreate();
          return {
            write: w.write,
            close: async () => {
              closeStarted();
              await closeGate;
              await w.close();
            },
          };
        };
      }
      return handle;
    };

    const marking = first.markEnded();
    await closeStartedP;
    first.note((n) => n.markers.push({ atMs: 100, label: 'late', from: 'guest' }));
    releaseClose();
    await marking;

    expect(dir.entries.has('ended')).toBe(true);
    const reopened = (await open(root))!;
    expect(reopened.ended).toBe(true);
    expect(reopened.notes.files[0]?.short).toBe(true);
  });

  it('markEnded writes take.json itself while a commit write is held, and skips ended if its write fails', async () => {
    // Change that must fail this test: (a) making the writes of take.json wait for one another; (b) dropping this.notesDirty = true in markEnded or ignoring flushNotes().
    const root = new FakeDirectoryHandle('root');
    const first = (await open(root))!;
    const dir = takeDirOf(root);
    first.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', key: 'k1', slot: 0 }));
    first.file('guest_r.mp4').append(0, ab(4));
    await first.file('guest_r.mp4').commit(1);

    const realGetFile = dir.getFileHandle.bind(dir);
    let writeCount = 0;
    let firstStarted!: () => void;
    const firstStartedP = new Promise<void>((r) => {
      firstStarted = r;
    });
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    dir.getFileHandle = async (name, opts) => {
      const handle = await realGetFile(name, opts);
      if (name === 'take.json') {
        const realCreate = handle.createWritable.bind(handle);
        handle.createWritable = async () => {
          const nth = ++writeCount;
          const w = await realCreate();
          return {
            write: w.write,
            close: async () => {
              if (nth === 1) {
                firstStarted();
                await firstGate;
              }
              await w.close();
            },
          };
        };
      }
      return handle;
    };

    first.note((n) => {
      n.files[0]!.short = true;
    });
    first.file('guest_r.mp4').append(4, ab(4));
    const committing = first.file('guest_r.mp4').commit(2);
    await firstStartedP;

    await first.markEnded();
    expect(dir.entries.has('ended')).toBe(true);
    const during = (await open(root))!;
    expect(during.notes.files[0]?.short).toBe(true);

    releaseFirst();
    await committing;
    expect(dir.entries.has('ended')).toBe(true);
    const after = (await open(root))!;
    expect(after.notes.files[0]?.short).toBe(true);

    // (b) Both the held commit write and markEnded's own write fail: ended must not be written.
    const root2 = new FakeDirectoryHandle('root');
    const second = (await open(root2))!;
    const dir2 = takeDirOf(root2);
    second.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', short: true }));
    const realGet2 = dir2.getFileHandle.bind(dir2);
    let rejectFirst!: (err: Error) => void;
    let first2Started!: () => void;
    const first2StartedP = new Promise<void>((r) => {
      first2Started = r;
    });
    let writeCount2 = 0;
    dir2.getFileHandle = async (name, opts) => {
      const handle = await realGet2(name, opts);
      if (name === 'take.json') {
        handle.createWritable = async () => {
          const nth = ++writeCount2;
          return {
            write: async () => {},
            close: () => {
              if (nth === 1) {
                first2Started();
                return new Promise<void>((_res, rej) => {
                  rejectFirst = rej;
                });
              }
              return Promise.reject(new Error('disk full'));
            },
          };
        };
      }
      return handle;
    };

    second.file('guest_r.mp4').append(0, ab(4));
    const committing2 = second.file('guest_r.mp4').commit(1);
    await first2StartedP;

    await second.markEnded();
    expect(dir2.entries.has('ended')).toBe(false);
    rejectFirst(new Error('disk full'));
    await committing2;
    expect(dir2.entries.has('ended')).toBe(false);
  });

  it('a take.json write that never settles does not hold up another file commit', async () => {
    // Change that must fail this test: making the writes of take.json wait for one another.
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = takeDirOf(root);
    const realGetFile = dir.getFileHandle.bind(dir);
    let hungStarted!: () => void;
    const hungStartedP = new Promise<void>((r) => {
      hungStarted = r;
    });
    dir.getFileHandle = async (name, opts) => {
      const handle = await realGetFile(name, opts);
      if (name === 'take.json') {
        handle.createWritable = async () => ({
          write: async () => {},
          close: () => {
            hungStarted();
            return new Promise<void>(() => {});
          },
        });
      }
      return handle;
    };

    journal.note((n) => n.files.push({ file: 'guest_a.mp4', kind: 'camera' }));
    journal.file('guest_a.mp4').append(0, ab(4));
    void journal.file('guest_a.mp4').commit(1);
    await hungStartedP;

    journal.file('guest_b.mp4').append(0, ab(4));
    await expect(journal.file('guest_b.mp4').commit(1)).resolves.toBeUndefined();
    expect(fileDirOf(root, 'guest_b.mp4').entries.has('000000-0-1.part')).toBe(true);
  });

  it('fileNoteFrom keeps short: true and drops non-true values', async () => {
    const root = new FakeDirectoryHandle('root');
    const dir = await root.getDirectoryHandle(TAKE_DIR, { create: true });
    await putPart(
      dir,
      'take.json',
      new TextEncoder().encode(
        JSON.stringify({
          room: INIT.room,
          recordingId: 'r1',
          take: 1,
          hostStartMs: INIT.hostStartMs,
          files: [
            { file: 'a.mp4', kind: 'camera', short: true },
            { file: 'b.mp4', kind: 'camera', short: false },
            { file: 'c.mp4', kind: 'camera', short: 'yes' },
          ],
          backups: [],
          markers: [],
        })
      )
    );
    const reopened = (await open(root))!;
    expect(reopened.notes.files[0]?.short).toBe(true);
    expect('short' in reopened.notes.files[1]!).toBe(false);
    expect('short' in reopened.notes.files[2]!).toBe(false);
  });

  it('drops a sha256State that does not describe a running hash, keeping the note', async () => {
    const words = [1, 2, 3, 4, 5, 6, 7, 8];
    const good = { nextIdx: 1, words, remainder: [9, 10, 11], length: 3 };
    const cases: unknown[] = [
      { ...good, words: [...words, 9] },
      { ...good, length: -1 },
      { ...good, remainder: [9, 10] },
      { ...good, nextIdx: -1 },
      { ...good, nextIdx: 1.5 },
    ];

    for (const sha256State of cases) {
      const root = new FakeDirectoryHandle('root');
      const journal = (await open(root))!;
      journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', key: 'k1' }));
      journal.file('guest_r.mp4').append(0, ab(4));
      await journal.file('guest_r.mp4').commit(1);
      await putText(
        takeDirOf(root),
        'take.json',
        JSON.stringify({
          room: 'abc-defg-hij',
          recordingId: 'r1',
          take: 1,
          hostStartMs: 1759824000000,
          files: [{ file: 'guest_r.mp4', kind: 'camera', key: 'k1', sha256State }],
          backups: [],
          markers: [],
        })
      );

      const reopened = (await open(root))!;
      expect(reopened.notesOk).toBe(true);
      expect(reopened.notes.files).toEqual([{ file: 'guest_r.mp4', kind: 'camera', key: 'k1' }]);
    }
  });

  it('a failed commit and a commit with no state leave the previous state alone', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', key: 'k1' }));
    const file = journal.file('guest_r.mp4');
    const first = { words: [1, 2, 3, 4, 5, 6, 7, 8], remainder: [], length: 0 };
    file.append(0, ab(4));
    await file.commit(1, first);

    file.append(4, ab(4));
    await file.commit(2);
    expect(journal.notes.files[0]?.sha256State).toEqual({ nextIdx: 1, ...first });

    const fileDir = await takeDirOf(root).getDirectoryHandle('guest_r.mp4', { create: true });
    fileDir.getFileHandle = async () => {
      throw new Error('disk full');
    };
    file.append(8, ab(4));
    await expect(file.commit(3, { words: first.words, remainder: [], length: 8 })).resolves.toBeUndefined();
    expect(file.dead).toBe(true);
    expect(journal.notes.files[0]?.sha256State).toEqual({ nextIdx: 1, ...first });
  });

  it('coalesced commits keep the hash state of the later commit', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', key: 'k1' }));
    const file = journal.file('guest_r.mp4');
    const state1 = { words: [1, 2, 3, 4, 5, 6, 7, 8], remainder: [], length: 0 };
    const state2 = { words: [1, 2, 3, 4, 5, 6, 7, 8], remainder: [1, 2, 3, 4], length: 4 };
    const state3 = { words: [1, 2, 3, 4, 5, 6, 7, 8], remainder: [1, 2, 3, 4, 5, 6, 7, 8], length: 8 };

    file.append(0, ab(4));
    const p1 = file.commit(1, state1);
    file.append(4, ab(4));
    const p2 = file.commit(2, state2);
    file.append(8, ab(4));
    const p3 = file.commit(3, state3);

    await Promise.all([p1, p2, p3]);

    const reopened = (await open(root))!;
    expect(reopened.notes.files[0]?.sha256State).toEqual({ nextIdx: 3, ...state3 });
  });

  it('committing a file with no note entry does not throw or fail', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const file = journal.file('unnoted.mp4');
    file.append(0, ab(4));
    const state = { words: [1, 2, 3, 4, 5, 6, 7, 8], remainder: [], length: 0 };
    await expect(file.commit(1, state)).resolves.toBeUndefined();
    expect(file.dead).toBe(false);
  });

  it('take.json is written once per change, not once per commit', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = takeDirOf(root);
    const real = dir.getFileHandle.bind(dir);
    let creates = 0;
    dir.getFileHandle = async (name, opts) => {
      if (name === 'take.json' && opts?.create) creates += 1;
      return real(name, opts);
    };

    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    await file.commit(1);
    file.append(4, ab(4));
    await file.commit(2);

    expect(creates).toBe(1);
    expect(dir.entries.has('take.json')).toBe(true);

    // Adopting a record is not a change to it
    const reopened = (await open(root))!;
    reopened.file('guest_r.mp4').append(8, ab(4));
    await reopened.file('guest_r.mp4').commit(3);
    expect(creates).toBe(1);
  });

  it('note() alone never writes take.json', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));

    expect(takeDirOf(root).entries.has('take.json')).toBe(false);
  });

  it('a commit with no runs to write flushes dirty notes to take.json', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));

    await journal.file('guest_r.mp4').commit(0);

    const dir = takeDirOf(root);
    expect(dir.entries.has('take.json')).toBe(true);
    const written = await (dir.entries.get('take.json') as FakeFileHandle).getFile();
    expect(JSON.parse(new TextDecoder().decode(await written.arrayBuffer()))).toEqual({
      room: 'abc-defg-hij',
      recordingId: 'r1',
      take: 1,
      hostStartMs: 1759824000000,
      files: [{ file: 'guest_r.mp4', kind: 'camera' }],
      backups: [],
      markers: [],
    });
  });

  it('a failed take.json write leaves the journal alive and the notes dirty', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = takeDirOf(root);
    const real = dir.getFileHandle.bind(dir);
    dir.getFileHandle = async (name, opts) => {
      if (name === 'take.json' && opts?.create) throw new Error('disk full');
      return real(name, opts);
    };

    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    await expect(file.commit(1)).resolves.toBeUndefined();

    expect(journal.dead).toBe(false);
    expect(journal.bytes).toBe(4);
    expect(dir.entries.has('take.json')).toBe(false);

    dir.getFileHandle = real;
    file.append(4, ab(4));
    await file.commit(2);

    const written = await (dir.entries.get('take.json') as FakeFileHandle).getFile();
    expect(JSON.parse(new TextDecoder().decode(await written.arrayBuffer()))).toEqual({
      room: 'abc-defg-hij',
      recordingId: 'r1',
      take: 1,
      hostStartMs: 1759824000000,
      files: [{ file: 'guest_r.mp4', kind: 'camera' }],
      backups: [],
      markers: [],
    });
  });

  it('a bad record is no record and the directory name is the fallback', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    journal.file('guest_r.mp4').append(0, ab(4));
    await journal.file('guest_r.mp4').commit(1);
    await putText(takeDirOf(root), 'take.json', '{');

    const unreadableDir = 'openmeet-take-1759824000001-abc-defg-hij';
    const unreadable = await root.getDirectoryHandle(unreadableDir, { create: true });
    const broken = await putText(unreadable, 'take.json', '{}');
    broken.getFile = async () => {
      throw new Error('unreadable');
    };
    await putPart(await unreadable.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));

    const found = await listed(root);
    expect(found.map((j) => j.dirName)).toEqual([unreadableDir, TAKE_DIR]);
    expect(found.map((j) => j.notes.hostStartMs)).toEqual([1759824000001, 1759824000000]);
    for (const live of found) {
      expect(live.notesOk).toBe(false);
      expect(live.notes.files).toEqual([]);
      expect(live.notes.backups).toEqual([]);
      expect(live.notes.markers).toEqual([]);
      expect(live.notes.room).toBe('abc-defg-hij');
      expect(live.notes.recordingId).toBe('');
      expect(live.notes.take).toBe(1);
    }

    // There is nothing usable to rewrite, so a later commit leaves the bad record alone
    found[0]!.file('guest_r.mp4').append(4, ab(4));
    await found[0]!.file('guest_r.mp4').commit(2);
    expect(new TextDecoder().decode(broken.content)).toBe('{}');
  });

  it('keeps and lists a take directory holding only a take.json whose getFile() refuses', async () => {
    const root = new FakeDirectoryHandle('root');
    const onlyNotesDir = 'openmeet-take-1759824000002-abc-defg-hij';
    const onlyNotes = await root.getDirectoryHandle(onlyNotesDir, { create: true });
    const refusedNotes = await putText(onlyNotes, 'take.json', '{}');
    refusedNotes.getFile = async () => {
      throw Object.assign(new Error('refused'), { name: 'NotReadableError' });
    };

    const found = await listed(root);

    expect(root.entries.has(onlyNotesDir)).toBe(true);
    expect(found.map((j) => j.dirName)).toEqual([onlyNotesDir]);
    expect(found[0]!.unread).toBe(true);
  });

  it('tracks unread separately from bad JSON, zero-byte parts, and missing take.json', async () => {
    const root = new FakeDirectoryHandle('root');
    const badJson = await root.getDirectoryHandle(TAKE_DIR, { create: true });
    await putText(badJson, 'take.json', '{');
    await putPart(await badJson.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));

    const cleanDir = 'openmeet-take-1759824000001-abc-defg-hij';
    const clean = await root.getDirectoryHandle(cleanDir, { create: true });
    await putPart(await clean.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(0));

    const refusedMarkDir = 'openmeet-take-1759824000003-abc-defg-hij';
    const refusedMark = await root.getDirectoryHandle(refusedMarkDir, { create: true });
    await putPart(await refusedMark.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));
    const realGetHandle = refusedMark.getFileHandle.bind(refusedMark);
    refusedMark.getFileHandle = async (name, opts) => {
      if (name === 'ended') throw Object.assign(new Error('refused'), { name: 'NotReadableError' });
      return realGetHandle(name, opts);
    };

    const found = await listed(root);
    const byDir = new Map(found.map((j) => [j.dirName, j]));

    expect(byDir.get(TAKE_DIR)!.notesOk).toBe(false);
    expect(byDir.get(TAKE_DIR)!.unread).toBe(false);

    expect(byDir.get(cleanDir)!.notesOk).toBe(true);
    expect(byDir.get(cleanDir)!.unread).toBe(false);

    expect(byDir.get(refusedMarkDir)!.unread).toBe(true);
  });

  it('one bad entry does not cost the record its other files', async () => {
    const root = new FakeDirectoryHandle('root');
    const dir = await root.getDirectoryHandle(TAKE_DIR, { create: true });
    await putText(dir, 'take.json', JSON.stringify(record({
      recordingId: 'r6',
      hostStartMs: 1759824000123,
      future: { added: 'by a newer build' },
      files: [
        { file: 'guest_r.mp4', kind: 'camera', key: 'k1', slot: 0, who: 'Bob', guestStartHostMs: null, rttMs: 12, startedAtMs: 5 },
        { file: 'guest_b.mp4', kind: 'camera', key: 'k'.repeat(65) },
        { file: '../escape.mp4', kind: 'camera' },
        { file: 'guest_z.wav', kind: 'wav', key: 'bad key', slot: -1, segment: 0, who: 'w'.repeat(201), guestStartHostMs: 'x', rttMs: 'x', startedAtMs: null },
      ],
      markers: [
        { atMs: 1, label: 'l'.repeat(201), from: 'host' },
        { atMs: 'x', label: 'late', from: 'host' },
        { atMs: 2, label: 'ok', from: 'robot' },
        { atMs: 3, label: 'kept', from: 'guest', name: 'n'.repeat(201) },
      ],
    })));

    const found = await listed(root);
    expect(found).toHaveLength(1);
    const notes = found[0]!.notes;
    expect(found[0]!.notesOk).toBe(true);
    expect(found[0]!.notes.recordingId).toBe('r6');
    expect(found[0]!.notes.hostStartMs).toBe(1759824000123);
    expect(notes.files).toEqual([
      { file: 'guest_r.mp4', kind: 'camera', key: 'k1', slot: 0, who: 'Bob', guestStartHostMs: null, rttMs: 12, startedAtMs: 5 },
      { file: 'guest_b.mp4', kind: 'camera' },
      { file: 'guest_z.wav', kind: 'wav' },
    ]);
    expect(notes.markers).toEqual([{ atMs: 3, label: 'kept', from: 'guest' }]);
  });

  // The call cuts a label to this length so that the crash copy reads it back.
  it('keeps a marker whose label is as long as a label may be', async () => {
    const root = new FakeDirectoryHandle('root');
    const dir = await root.getDirectoryHandle(TAKE_DIR, { create: true });
    const label = 'n'.repeat(MAX_MARKER_LABEL_LENGTH);
    await putText(dir, 'take.json', JSON.stringify(record({ markers: [{ atMs: 1, label, from: 'host' }] })));

    const found = await listed(root);
    expect(found[0]!.notes.markers).toEqual([{ atMs: 1, label, from: 'host' }]);
  });

  it('backups keep only known directory names and the first sixteen', async () => {
    const root = new FakeDirectoryHandle('root');
    const dir = await root.getDirectoryHandle(TAKE_DIR, { create: true });
    const backups = [
      { dir: 'openmeet-backup-1759824000000-abc-defg-hij', file: 'guest_r.mp4', kind: 'camera' },
      { dir: '../../etc', file: 'guest_r.mp4', kind: 'camera' },
      { dir: 'openmeet-backup-host-audio-1759824000000-abc-defg-hij', file: 'master.wav', kind: 'wav' },
      { dir: 'openmeet-backup-1759824000000-abc-defg-hij', file: 'take.json', kind: 'camera' },
      { dir: 'openmeet-backup-1759824000000-abc-defg-hij', file: 'guest_r.mp4', kind: 'document' },
      ...Array.from({ length: 20 }, (_, i) => ({
        dir: `openmeet-backup-${1759824000000 + i}-abc-defg-hij`,
        file: `guest_${i}.mp4`,
        kind: 'camera',
      })),
    ];
    await putText(dir, 'take.json', JSON.stringify(record({ backups })));

    const found = await listed(root);
    expect(found).toHaveLength(1);
    const kept = found[0]!.notes.backups;
    // The first sixteen, minus the three bad names inside them
    expect(kept).toHaveLength(13);
    expect(kept[0]!.dir).toBe('openmeet-backup-1759824000000-abc-defg-hij');
    expect(kept[1]!.dir).toBe('openmeet-backup-host-audio-1759824000000-abc-defg-hij');
  });

  it('a record whose own fields are out of bounds is no record', async () => {
    const root = new FakeDirectoryHandle('root');
    const outOfBounds: Record<string, unknown>[] = [
      { room: 'r'.repeat(65) },
      { recordingId: 'r'.repeat(65) },
      { recordingId: '../../evil' },
      { recordingId: '' },
      { recordingId: 42 },
      { take: 0 },
      { hostStartMs: -1 },
      { files: 'nope' },
      { markers: 'nope' },
    ];
    const names = outOfBounds.map((bad, i) => `openmeet-take-${1759824000000 + i}-abc-defg-hij`);
    for (let i = 0; i < outOfBounds.length; i++) {
      const dir = await root.getDirectoryHandle(names[i]!, { create: true });
      await putText(dir, 'take.json', JSON.stringify(record(outOfBounds[i])));
      await putPart(await dir.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));
    }

    const found = await listed(root);
    expect(found.map((j) => j.dirName)).toEqual([...names].reverse());
    expect(found.map((j) => j.notesOk)).toEqual(outOfBounds.map(() => false));
  });

  it('the notes are written after the parts of their commit', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dir = takeDirOf(root);
    const real = dir.getFileHandle.bind(dir);
    let partsWhenNotesWritten = -1;
    dir.getFileHandle = async (name, opts) => {
      if (name === 'take.json' && opts?.create) {
        const fileDir = dir.entries.get('guest_r.mp4') as FakeDirectoryHandle | undefined;
        partsWhenNotesWritten = fileDir ? fileDir.entries.size : 0;
      }
      return real(name, opts);
    };

    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(4));
    file.append(4, ab(4));
    await file.commit(2);

    expect(partsWhenNotesWritten).toBe(1);
  });

  it('a take with a hundred files is not rejected', async () => {
    const root = new FakeDirectoryHandle('root');
    const dir = await root.getDirectoryHandle(TAKE_DIR, { create: true });
    const files = Array.from({ length: 100 }, (_, i) => ({ file: `guest_${i}.mp4`, kind: 'camera' }));
    const markers = Array.from({ length: 100 }, (_, i) => ({ atMs: i, label: `m${i}`, from: 'host' }));
    await putText(dir, 'take.json', JSON.stringify(record({ files, markers })));

    const found = await listed(root);
    expect(found).toHaveLength(1);
    expect(found[0]!.notesOk).toBe(true);
    expect(found[0]!.notes.files).toHaveLength(100);
    expect(found[0]!.notes.markers).toHaveLength(100);
  });

  it('an empty or finished journal is removed rather than listed', async () => {
    const root = new FakeDirectoryHandle('root');
    const emptyDir = 'openmeet-take-1759824000000-abc-defg-hij';
    const badDir = 'openmeet-take-1759824000001-abc-defg-hij';
    const finishedDir = 'openmeet-take-1759824000002-abc-defg-hij';
    const liveDir = 'openmeet-take-1759824000003-abc-defg-hij';
    await root.getDirectoryHandle(emptyDir, { create: true });
    await putText(await root.getDirectoryHandle(badDir, { create: true }), 'take.json', '{');
    const finished = await root.getDirectoryHandle(finishedDir, { create: true });
    await putText(finished, 'take.json', JSON.stringify(record()));
    await putPart(await finished.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));
    await finished.getFileHandle('finished', { create: true });
    const live = await root.getDirectoryHandle(liveDir, { create: true });
    await putText(live, 'take.json', JSON.stringify(record()));
    await putPart(await live.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));

    expect((await listed(root)).map((j) => j.dirName)).toEqual([liveDir]);
    expect(root.entries.has(emptyDir)).toBe(false);
    expect(root.entries.has(badDir)).toBe(false);
    expect(root.entries.has(finishedDir)).toBe(false);

    // A locked root still lists what it can
    const locked = new FakeDirectoryHandle('root');
    const lockedLive = await locked.getDirectoryHandle(liveDir, { create: true });
    await putPart(await lockedLive.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));
    await locked.getDirectoryHandle(emptyDir, { create: true });
    locked.removeEntry = async () => {
      throw new Error('locked');
    };
    expect((await listed(locked)).map((j) => j.dirName)).toEqual([liveDir]);
  });

  it('leaves an empty journal alone while a tab records its room', async () => {
    const root = new FakeDirectoryHandle('root');
    const live = (await open(root))!;
    live.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', slot: 0 }));
    const otherRoom = 'openmeet-take-1759824000000-xyz-abcd-pqr';
    await root.getDirectoryHandle(otherRoom, { create: true });
    // A tab of this browser holds the take lock of abc-defg-hij, and of no other room.
    const request = vi.fn(async (name: string, _opts: unknown, cb: (lock: unknown) => unknown) =>
      cb(name === 'openmeet-take:abc-defg-hij' ? null : {})
    );
    vi.stubGlobal('navigator', { locks: { request } });
    try {
      // Another tab opens a lobby before the take's first commit.
      expect(await listed(root)).toEqual([]);
      expect(root.entries.has(TAKE_DIR)).toBe(true);
      expect(root.entries.has(otherRoom)).toBe(false);

      // The take goes on, and its bytes are there for the next listing.
      live.file('guest_r.mp4').append(0, ab(1000));
      await live.file('guest_r.mp4').commit(1);
      const found = await listed(root);
      expect(found.map((j) => j.dirName)).toEqual([TAKE_DIR]);
      expect(found[0]!.bytes).toBe(1000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a journal that stopped taking bytes says so to the next session', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera', key: 'k1', slot: 0 }));
    const file = journal.file('guest_r.mp4');
    file.append(0, ab(100));
    await file.commit(1);
    expect((await listed(root))[0]!.dead).toBe(false);

    // Storage starts refusing writes into the file's directory; reads still work.
    const takeDir = takeDirOf(root);
    const realGet = takeDir.getDirectoryHandle.bind(takeDir);
    takeDir.getDirectoryHandle = async (name, opts) => {
      if (opts?.create) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
      return realGet(name, opts);
    };
    file.append(100, ab(100));
    await file.commit(2);
    expect(journal.dead).toBe(true);
    // The mark is written without holding the commit.
    await vi.waitFor(() => expect(takeDir.entries.has('dead')).toBe(true));

    const [again] = await listed(root);
    expect(again!.dead).toBe(true);
    // What it holds can still be read back and saved.
    expect(again!.bytes).toBe(100);
    const wrote: number[] = [];
    const end = await again!.replay('guest_r.mp4', { write: async (position, data) => void wrote.push(position, data.size) });
    expect([end, ...wrote]).toEqual([100, 0, 100]);
  });

  it('fileNames lists every file directory on disk, noted or not, and nothing else', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));
    journal.file('guest_r.mp4').append(0, ab(4));
    await journal.file('guest_r.mp4').commit(1);
    journal.file('guest2_r.mp4').append(0, ab(4));
    await journal.file('guest2_r.mp4').commit(1);
    journal.file('never_committed.mp4');
    await takeDirOf(root).getDirectoryHandle('not-a-recording', { create: true });

    expect((await journal.fileNames()).sort()).toEqual(['guest2_r.mp4', 'guest_r.mp4']);
    expect((await (await listed(root))[0]!.fileNames()).sort()).toEqual(['guest2_r.mp4', 'guest_r.mp4']);

    takeDirOf(root).values = () => {
      throw new Error('listing failed');
    };
    await expect(journal.fileNames()).resolves.toEqual([]);
  });

  it('findTakeJournals lists newest first', async () => {
    const root = new FakeDirectoryHandle('root');
    const olderDir = 'openmeet-take-1759824000000-abc-defg-hij';
    const older = await root.getDirectoryHandle(olderDir, { create: true });
    // The record's own start is later than the name's; the order still comes
    // from the name, the one stamp a crash is guaranteed to leave in place.
    await putText(older, 'take.json', JSON.stringify(record({ hostStartMs: 1759824009999 })));
    await putPart(await older.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));
    const newerDir = 'openmeet-take-1759824000500-abc-defg-hij';
    const newer = await root.getDirectoryHandle(newerDir, { create: true });
    await putPart(await newer.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));

    const found = await listed(root);
    expect(found.map((j) => j.dirName)).toEqual([newerDir, olderDir]);
    expect(found.map((j) => j.notes.hostStartMs)).toEqual([1759824000500, 1759824009999]);

    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } });
    try {
      expect((await findTakeJournals()).map((j) => j.dirName)).toEqual([newerDir, olderDir]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a listed journal is live with its bytes, position, root and next seq', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    journal.file('guest_r.mp4').append(0, ab(4));
    await journal.file('guest_r.mp4').commit(1);

    const found = await listed(root);
    expect(found).toHaveLength(1);
    const live = found[0]!;
    expect(live.bytes).toBe(4);
    expect(await live.file('guest_r.mp4').position()).toEqual({ nextIdx: 1, end: 4 });
    expect(live.dead).toBe(false);
    expect(live.root).toBe(root);

    live.file('guest_r.mp4').append(4, ab(4));
    await live.file('guest_r.mp4').commit(2);
    expect([...fileDirOf(root, 'guest_r.mp4').entries.keys()]).toEqual([
      '000000-0-1.part',
      '000001-4-2.part',
    ]);
  });

  it('foreign names are ignored by the listing', async () => {
    const root = new FakeDirectoryHandle('root');
    const twelve = await root.getDirectoryHandle('openmeet-take-175982400000-xyz-abcd-pqr', { create: true });
    await putPart(await twelve.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));
    const takeX = await root.getDirectoryHandle('openmeet-takeX-1759824000000-xyz-abcd-pqr', { create: true });
    await putPart(await takeX.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));
    await root.getFileHandle('openmeet-take-1759824009999-xyz-abcd-pqr', { create: true });
    const backup = await root.getDirectoryHandle('openmeet-backup-1759824000000-xyz-abcd-pqr', { create: true });
    await putPart(backup, '000000.part', new Uint8Array(4));
    // A matching name whose open gives up: skipped without losing the others
    const broken = await root.getDirectoryHandle('openmeet-take-1759824001500-xyz-abcd-pqr', { create: true });
    const realGetFileHandle = broken.getFileHandle.bind(broken);
    broken.getFileHandle = async (name, opts) => {
      if (name === '.probe') return { kind: 'file', name } as never;
      return realGetFileHandle(name, opts);
    };
    await putText(broken, 'take.json', '{}');
    const liveDir = 'openmeet-take-1759824002000-xyz-abcd-pqr';
    const live = await root.getDirectoryHandle(liveDir, { create: true });
    await putPart(await live.getDirectoryHandle('guest_r.mp4', { create: true }), '000000-0-1.part', new Uint8Array(4));

    expect((await listed(root)).map((j) => j.dirName)).toEqual([liveDir]);

    const backups = await findBackups(async () => root as never);
    expect(backups).toHaveLength(1);
    expect(backups[0]!.name).not.toContain('openmeet-take');
  });

  it('file() refuses a name that is not a journal file name', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;

    expect(isJournalFileName('guest_r.mp4')).toBe(true);
    expect(isJournalFileName('take.json')).toBe(false);
    expect(isJournalFileName('../x.mp4')).toBe(false);

    const notes = journal.file('take.json');
    expect(notes.dead).toBe(true);
    await expect(notes.commit(1)).resolves.toBeUndefined();
    expect(await notes.position()).toBeNull();

    const escape = journal.file('../x.mp4');
    expect(escape.dead).toBe(true);
    await expect(escape.commit(1)).resolves.toBeUndefined();

    expect(takeDirOf(root).entries.has('take.json')).toBe(false);
    expect(takeDirOf(root).entries.has('../x.mp4')).toBe(false);
    expect(journal.file('guest_r.mp4').dead).toBe(false);
  });

  it('accepts a file name that carries a person, and still refuses separators and unknown extensions', () => {
    expect(isJournalFileName('host-maría_r.mp4')).toBe(true);
    expect(isJournalFileName('host-名前_r.wav')).toBe(true);
    expect(isJournalFileName('host-प्रांशु_r.mp4')).toBe(true);
    for (const bad of [
      '../x.mp4',
      'a/b.mp4',
      'a\\b.mp4',
      '.x.mp4',
      'a b.mp4',
      'a\u0000b.mp4',
      '-x.mp4',
      'x.json',
    ]) {
      expect(isJournalFileName(bad)).toBe(false);
    }
  });

  it('deleteTakeJournal removes one directory recursively and refuses anything else', async () => {
    const root = new FakeDirectoryHandle('root');
    await root.getDirectoryHandle(TAKE_DIR, { create: true });
    const realRemove = root.removeEntry.bind(root);
    const remove = vi.spyOn(root, 'removeEntry');

    await expect(deleteTakeJournal(TAKE_DIR, async () => root as never)).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith(TAKE_DIR, { recursive: true });
    expect(root.entries.has(TAKE_DIR)).toBe(false);

    await root.getDirectoryHandle('openmeet-take-xyz', { create: true });
    await expect(deleteTakeJournal('openmeet-take-xyz', async () => root as never)).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledTimes(1);
    expect(root.entries.has('openmeet-take-xyz')).toBe(true);

    // A missing directory succeeds; unreachable root, missing removeEntry, and
    // non-NotFoundError failures reject so the lobby keeps the row.
    await expect(deleteTakeJournal(TAKE_DIR, async () => root as never)).resolves.toBeUndefined();
    await expect(deleteTakeJournal(TAKE_DIR, async () => { throw new Error('no storage'); })).rejects.toThrow('no storage');
    await expect(deleteTakeJournal(TAKE_DIR, async () => null as never)).rejects.toThrow();
    await expect(deleteTakeJournal(TAKE_DIR, async () => ({}) as never)).rejects.toThrow();
    root.removeEntry = async () => {
      const err = new Error('denied');
      err.name = 'SecurityError';
      throw err;
    };
    await expect(deleteTakeJournal(TAKE_DIR, async () => root as never)).rejects.toThrow('denied');
    root.removeEntry = realRemove;

    const byDefaultRoot = 'openmeet-take-1759824000001-abc-defg-hij';
    await root.getDirectoryHandle(byDefaultRoot, { create: true });
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } });
    try {
      await expect(deleteTakeJournal(byDefaultRoot)).resolves.toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(root.entries.has(byDefaultRoot)).toBe(false);

    await expect(findTakeJournals(async () => { throw new Error('no storage'); })).resolves.toEqual([]);
    const angry = new FakeDirectoryHandle('root');
    angry.values = () => {
      throw new Error('listing failed');
    };
    await expect(listed(angry)).resolves.toEqual([]);
  });

  it.each(['finished', 'ended', 'dead'] as const)(
    'deleteTakeJournal restores the %s mark when removeEntry deletes it and then rejects',
    async (mark) => {
      // Removal that must fail this test: restoring the saved marks in deleteTakeJournal's catch.
      const root = new FakeDirectoryHandle('root');
      const dir = await root.getDirectoryHandle(TAKE_DIR, { create: true });
      await dir.getFileHandle(mark, { create: true });
      root.removeEntry = async () => {
        dir.entries.delete(mark);
        throw Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' });
      };

      await expect(deleteTakeJournal(TAKE_DIR, async () => root as never)).rejects.toMatchObject({
        name: 'NoModificationAllowedError',
      });
      for (const other of ['finished', 'ended', 'dead']) {
        expect(dir.entries.has(other)).toBe(other === mark);
      }
    }
  );
});

describe('a room with a chosen name', () => {
  const ROOM = 'my-show';
  const INIT = { room: ROOM, recordingId: 'r1', take: 1, hostStartMs: 1759824000000 };
  const TAKE_DIR = 'openmeet-take-1759824000000-my-show';
  const open = (root: FakeDirectoryHandle) => openTakeJournal(INIT, async () => root as never);

  it('parseBackupName reads the room from all three name shapes', () => {
    expect(parseBackupName('openmeet-backup-1700000000000-my-show.mp4')).toEqual({
      kind: 'camera',
      startedMs: 1700000000000,
      room: ROOM,
      ext: 'mp4',
    });
    expect(parseBackupName('openmeet-backup-audio-1700000000000-my-show.wav')?.room).toBe(ROOM);
    expect(parseBackupName('openmeet-backup-screen-1700000000000-my-show.mp4')?.room).toBe(ROOM);
  });

  it('opens a crash copy, lists it and removes it', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = await open(root);
    expect(journal).not.toBeNull();
    journal!.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));
    journal!.file('guest_r.mp4').append(0, new Uint8Array(4).buffer);
    await journal!.file('guest_r.mp4').commit(1);

    const found = await findTakeJournals(async () => root as never);
    expect(found.map((j) => j.dirName)).toEqual([TAKE_DIR]);
    expect(found[0]!.notes.room).toBe(ROOM);

    await deleteTakeJournal(TAKE_DIR, async () => root as never);
    expect(root.entries.has(TAKE_DIR)).toBe(false);
  });

  it('keeps a backup note whose directory carries the name', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    journal.note((n) =>
      n.backups.push({ dir: 'openmeet-backup-host-1700000000000-my-show', file: 'guest_r.mp4', kind: 'camera' })
    );
    journal.file('guest_r.mp4').append(0, new Uint8Array(4).buffer);
    await journal.file('guest_r.mp4').commit(1);

    const [found] = await findTakeJournals(async () => root as never);
    expect(found!.notes.backups).toEqual([
      { dir: 'openmeet-backup-host-1700000000000-my-show', file: 'guest_r.mp4', kind: 'camera' },
    ]);
  });

  it('opens no crash copy for text before or after a name', async () => {
    for (const room of ['my-show!', '!my-show', 'my-show/x', ' my-show']) {
      const root = new FakeDirectoryHandle('root');
      await expect(openTakeJournal({ ...INIT, room }, async () => root as never), room).resolves.toBeNull();
      expect(root.entries.size, room).toBe(0);
    }
  });

  it('neither lists nor removes a take directory with text around the name', async () => {
    for (const odd of [`${TAKE_DIR}/x`, `${TAKE_DIR}!`, `x-${TAKE_DIR}`]) {
      const root = new FakeDirectoryHandle('root');
      const journal = (await open(root))!;
      journal.note((n) => n.files.push({ file: 'guest_r.mp4', kind: 'camera' }));
      journal.file('guest_r.mp4').append(0, new Uint8Array(4).buffer);
      await journal.file('guest_r.mp4').commit(1);

      const dir = root.entries.get(TAKE_DIR)!;
      dir.name = odd;
      root.entries.set(odd, dir);
      root.entries.delete(TAKE_DIR);

      expect(await findTakeJournals(async () => root as never), odd).toEqual([]);
      await deleteTakeJournal(odd, async () => root as never);
      expect(root.entries.has(odd), odd).toBe(true);
    }
  });

  it('drops a backup note whose directory has anything but a name after the date', async () => {
    const root = new FakeDirectoryHandle('root');
    const journal = (await open(root))!;
    const dirs = [
      'openmeet-backup-host-1700000000000-my-show',
      'openmeet-backup-host-1700000000000-my-show-',
      'openmeet-backup-host-1700000000000-my-show!',
      'openmeet-backup-host-1700000000000-!my-show',
      'openmeet-backup-host-1700000000000-my-show-x/y',
      'x-openmeet-backup-host-1700000000000-my-show',
    ];
    journal.note((n) => dirs.forEach((dir) => n.backups.push({ dir, file: 'guest_r.mp4', kind: 'camera' })));
    journal.file('guest_r.mp4').append(0, new Uint8Array(4).buffer);
    await journal.file('guest_r.mp4').commit(1);

    const [found] = await findTakeJournals(async () => root as never);
    expect(found!.notes.backups.map((b) => b.dir)).toEqual([dirs[0]]);
  });
});

describe('a take recorded alone', () => {
  const ROOM = 'abc-defg-hij';

  it('parses both solo names as solo, with the same kind, start, room and extension', () => {
    expect(parseBackupName(`openmeet-backup-solo-1700000000000-${ROOM}.mp4`)).toEqual({
      kind: 'camera',
      startedMs: 1700000000000,
      room: ROOM,
      ext: 'mp4',
      solo: true,
    });
    expect(parseBackupName(`openmeet-backup-solo-audio-1700000000000-${ROOM}.wav`)).toEqual({
      kind: 'audio',
      startedMs: 1700000000000,
      room: ROOM,
      ext: 'wav',
      solo: true,
    });
  });

  it('refuses a solo screen name and a solo name with the wrong extension or an unsafe room', () => {
    expect(parseBackupName(`openmeet-backup-solo-screen-1700000000000-${ROOM}.mp4`)).toBeNull();
    expect(parseBackupName(`openmeet-backup-solo-1700000000000-${ROOM}.wav`)).toBeNull();
    expect(parseBackupName(`openmeet-backup-solo-audio-1700000000000-${ROOM}.mp4`)).toBeNull();
    expect(parseBackupName('openmeet-backup-solo-1700000000000-../../etc.mp4')).toBeNull();
    expect(parseBackupName(`openmeet-backup-solo-solo-1700000000000-${ROOM}.mp4`)).toBeNull();
  });

  it('leaves the result of an ordinary name without a solo key', () => {
    const parsed = parseBackupName(`openmeet-backup-1700000000000-${ROOM}.mp4`);
    expect(parsed).not.toBeNull();
    expect('solo' in parsed!).toBe(false);
  });

  it('reads the room out of both solo names', () => {
    expect(backupRoom(`openmeet-backup-solo-1790381338441-${ROOM}.mp4`)).toBe(ROOM);
    expect(backupRoom(`openmeet-backup-solo-audio-1790381338441-${ROOM}.wav`)).toBe(ROOM);
  });
});

describe('BackupRecorder.whenFlushed', () => {
  it('resolves after RECORDER_STOP_TIMEOUT_MS while stop keeps waiting and captures the late piece', async () => {
    vi.useFakeTimers();
    try {
      let lastMr!: {
        state: string;
        ondataavailable: ((ev: { data: Blob }) => void) | null;
        onstop: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      const mrFactory = () => {
        lastMr = {
          state: 'inactive',
          ondataavailable: null,
          onstop: null,
          start() {
            this.state = 'recording';
          },
          stop() {
            this.state = 'inactive';
          },
        };
        return lastMr as unknown as MediaRecorder;
      };
      const br = new BackupRecorder({
        stream: { getVideoTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream,
        mrFactory,
        opfsRoot: async () => {
          throw new Error('no opfs');
        },
      });
      br.start();
      lastMr.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2])]) });

      let flushed = false;
      let stopped = false;
      void br.whenFlushed().then(() => (flushed = true));
      const stopPromise = br.stop().then((blob) => {
        stopped = true;
        return blob;
      });

      await vi.advanceTimersByTimeAsync(RECORDER_STOP_TIMEOUT_MS - 1);
      expect(flushed).toBe(false);
      expect(stopped).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(flushed).toBe(true);
      expect(stopped).toBe(false);

      // Restore real timers so jsdom's FileReader-backed arrayBuffer() runs normally.
      vi.useRealTimers();
      lastMr.ondataavailable?.({ data: new Blob([new Uint8Array([3, 4, 5])]) });
      lastMr.onstop?.();
      const file = await stopPromise;
      expect(stopped).toBe(true);
      expect(file).not.toBeNull();
      expect(Array.from(new Uint8Array(await file!.arrayBuffer()))).toEqual([1, 2, 3, 4, 5]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stop gives up on a recorder that never answers after 30 s and keeps the pieces that arrived', async () => {
    // Only the ticks of the limit: jsdom's FileReader needs the real setTimeout.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const br = new BackupRecorder({
        stream: { getVideoTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream,
        mrFactory: () => new FakeMR() as unknown as MediaRecorder,
        opfsRoot: async () => {
          throw new Error('no opfs');
        },
      });
      br.start();
      FakeMR.last!.stop = () => {};
      FakeMR.last!.emit(new Uint8Array([1, 2]));
      FakeMR.last!.emit(new Uint8Array([3]));

      let backup: Blob | null | undefined;
      void br.stop().then((blob) => (backup = blob));
      const settle = () => new Promise((r) => setTimeout(r, 50));

      await vi.advanceTimersByTimeAsync(29_999);
      await settle();
      expect(backup).toBeUndefined();

      await vi.advanceTimersByTimeAsync(1);
      await settle();
      expect(backup).toBeInstanceOf(Blob);
      expect(Array.from(new Uint8Array(await backup!.arrayBuffer()))).toEqual([1, 2, 3]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves no timer behind when the recorder answers', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const br = new BackupRecorder({
        stream: { getVideoTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream,
        mrFactory: () => new FakeMR() as unknown as MediaRecorder,
        opfsRoot: async () => {
          throw new Error('no opfs');
        },
      });
      br.start();
      FakeMR.last!.emit(4);
      await br.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves whenFlushed when the recorder’s stop throws', async () => {
    const br = new BackupRecorder({
      stream: { getVideoTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => {
        throw new Error('no opfs');
      },
    });
    br.start();
    FakeMR.last!.stop = () => {
      throw new Error('encoder died');
    };
    let flushed = false;
    void br.whenFlushed().then(() => (flushed = true));
    await expect(br.stop()).rejects.toThrow('encoder died');
    expect(flushed).toBe(true);
  });

  it('resolves whenFlushed while storage open or OPFS assembly is still stuck', async () => {
    const stuckOpen = new BackupRecorder({
      stream: { getVideoTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: () => new Promise(() => {}),
    });
    stuckOpen.start();
    FakeMR.last!.emit(4);
    let openFlushed = false;
    let openStopped = false;
    void stuckOpen.whenFlushed().then(() => (openFlushed = true));
    void stuckOpen.stop().then(() => (openStopped = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(openFlushed).toBe(true);
    expect(openStopped).toBe(false);

    const root = new FakeDirectoryHandle('root');
    const origGetDir = root.getDirectoryHandle.bind(root);
    let releaseValues!: () => void;
    let firstValues = true;
    const br = new BackupRecorder({
      stream: { getVideoTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream,
      mrFactory: () => new FakeMR() as unknown as MediaRecorder,
      opfsRoot: async () => ({
        getFileHandle: root.getFileHandle.bind(root),
        getDirectoryHandle: async (name: string, opts?: { create?: boolean }) => {
          const dir = await origGetDir(name, opts);
          const origValues = dir.values.bind(dir);
          dir.values = async function* () {
            if (firstValues) {
              firstValues = false;
              await new Promise<void>((r) => (releaseValues = r));
            }
            yield* origValues();
          };
          return dir;
        },
      }),
    });
    br.start();
    FakeMR.last!.emit(4);
    await br.whenOpen();

    let flushed = false;
    let stopped = false;
    void br.whenFlushed().then(() => (flushed = true));
    const stopPromise = br.stop().then((blob) => {
      stopped = true;
      return blob;
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(flushed).toBe(true);
    expect(stopped).toBe(false);

    releaseValues();
    const blob = await stopPromise;
    expect(blob).not.toBeNull();
  });
});
