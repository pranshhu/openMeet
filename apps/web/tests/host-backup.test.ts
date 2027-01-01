import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CHUNK_TIMESLICE_MS } from '@openmeet/protocol';
import {
  startHostRecording,
  endHostRecording,
  bindHostGuestChannel,
  bindHostAudioChannel,
  collectFileChecks,
  collectGuestReports,
  allWriters,
  resumeHostRecording,
  startGuestRecording,
  startScreenRecording,
  stopScreenRecording,
  type RecordingHandles,
} from '@/hooks/recording-controller';
import { BackupRecorder } from '@/lib/backup-recorder';
import { presetById, DEFAULT_BITRATE_ID, chooseBitrate } from '@/lib/quality';
import { buildSyncReport } from '@/lib/sync-report';
import type { RecoveredFile } from '@/lib/take-recovery';
import { findTakeJournals, openTakeJournal, type TakeJournal, type TakeNotes } from '@/lib/take-journal';
import { FakeDirectoryHandle, FakeFileHandle } from './fake-opfs';

/**
 * `copyBackupInto` replaced by a plain function, not a spy: vitest's spies keep
 * a handle on the promises a mock returns, so a rejection that escaped the
 * resume would never surface as an unhandled rejection through one.
 */
const recovery = vi.hoisted(() => ({
  copy: undefined as undefined | ((...args: unknown[]) => Promise<RecoveredFile>),
  calls: [] as unknown[][],
}));

vi.mock('@/lib/take-recovery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/take-recovery')>();
  return {
    ...actual,
    copyBackupInto: (...args: unknown[]) => {
      recovery.calls.push(args);
      if (recovery.copy) return recovery.copy(...args);
      return (actual.copyBackupInto as (...a: unknown[]) => Promise<RecoveredFile>)(...args);
    },
  };
});

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported = (_m: string) => true;

  ondataavailable: ((ev: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  state = 'inactive';

  constructor(public stream: unknown, public opts: unknown) {
    FakeMediaRecorder.instances.push(this);
  }

  start(_timeslice?: number) {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    this.onstop?.();
  }

  emit(bytes: number = 64) {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) });
  }
}

/**
 * Binds the first guest's camera channel, which is what opens slot 0's file and
 * builds its receiver. The channel is closed, so ending the take waits for no one.
 */
async function bindFirstGuest(handles: RecordingHandles) {
  const ch = {
    label: '',
    binaryType: '',
    readyState: 'closed',
    onmessage: null as ((ev: { data: unknown }) => void) | null,
    send() {},
  };
  await bindHostGuestChannel(ch as unknown as RTCDataChannel, handles, 'peer-a');
  return ch;
}

/** An empty folder that keeps nothing. */
function fakeDir() {
  return {
    getFileHandle: async (name: string, opts?: { create?: boolean }) => {
      if (!opts?.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
      return {
        name,
        createWritable: async () => ({
          write: async () => {},
          close: async () => {},
        }),
      };
    },
  };
}

function fakeStream(height = 1080) {
  const track = {
    getSettings: () => ({ width: 1920, height, frameRate: 30 }),
  };
  return {
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
  } as unknown as MediaStream;
}

/**
 * A journal as a resumed take reads it: the take's id, its original start 90 s
 * ago and the backups this browser wrote before the crash. No real storage.
 */
function resumeJournal(backups: TakeNotes['backups'] = []) {
  const finish = vi.fn().mockResolvedValue(undefined);
  const notes: TakeNotes = {
    room: 'abc-defg-hij',
    recordingId: 'rec',
    take: 1,
    hostStartMs: Date.now() - 90_000,
    files: [],
    backups,
    markers: [],
  };
  const journal = {
    dirName: 'openmeet-take-1-abc-defg-hij',
    notes,
    finish,
    note: (change: (n: TakeNotes) => void) => change(notes),
    file: () => ({ append: () => {}, commit: async () => {}, dead: false }),
  } as unknown as TakeJournal;
  return { journal, finish };
}

/** A folder that records the names it opened (with create) and the names it closed. */
function trackingDir(opened: string[], closed: string[], seeded: string[] = []) {
  const holds = new Set(seeded);
  return {
    getFileHandle: async (name: string, opts?: { create?: boolean }) => {
      if (opts?.create) {
        opened.push(name);
        holds.add(name);
      } else if (!holds.has(name)) {
        throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
      }
      return {
        name,
        createWritable: async () => ({
          write: async () => {},
          close: async () => {
            closed.push(name);
          },
        }),
      };
    },
  };
}

describe('host backup recording', () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder;
    recovery.copy = undefined;
    recovery.calls.length = 0;
  });

  afterEach(() => {
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
  });

  it('startHostRecording gives handles carrying a started backup and endHostRecording returns its blob', async () => {
    const stream = fakeStream();
    const dir = fakeDir();

    const handles = await startHostRecording({
      recordingId: 'test-rec-1',
      localStream: stream,
      dir: dir as never,
    });

    expect(handles.backup).toBeDefined();
    expect(handles.backup).toBeInstanceOf(BackupRecorder);
    expect((handles.backup as unknown as { opts: { fileName?: string } }).opts.fileName).toBe(
      'openmeet-backup-host'
    );
    // Also without a crash copy the end of the take can ask whether the folder has this file.
    expect(handles.journal).toBeUndefined();
    expect(handles.backupFiles?.get(handles.backup!)).toBe(handles.hostWriter!.fileName);

    for (const mr of FakeMediaRecorder.instances) {
      if (mr.state === 'recording') {
        mr.emit(128);
      }
    }

    const result = await endHostRecording(handles);
    expect(result.backup).toBeDefined();
    expect(result.backup).toBeInstanceOf(Blob);
    expect(result.backup?.size).toBeGreaterThan(0);
  });

  it('records the host camera and its backup at the same bitrate', async () => {
    const handles = await startHostRecording({
      recordingId: 'test-rec-bitrate',
      localStream: fakeStream(720),
      dir: fakeDir() as never,
    });
    expect(
      FakeMediaRecorder.instances.map((m) => (m.opts as MediaRecorderOptions).videoBitsPerSecond)
    ).toEqual([presetById('720p').videoBps, presetById('720p').videoBps]);
    await endHostRecording(handles);
  });

  it('names the host backup after its room, so the lobby can label it', async () => {
    const handles = await startHostRecording({
      recordingId: 'test-rec-room',
      localStream: fakeStream(),
      dir: fakeDir() as never,
      room: 'abc-defg-hij',
    });
    expect((handles.backup as unknown as { opts: { room?: string } }).opts.room).toBe('abc-defg-hij');
    await endHostRecording(handles);
  });

  it('endHostRecording returns backup: null when handles has no backup', async () => {
    const result = await endHostRecording({ recordingId: 'test-rec-2' });
    expect(result.backup).toBeNull();
  });

  // A writer errored by a full disk rejects close(). Closed in series, that
  // skipped committing every guest and screen file after it.
  it('closes every writer even when one close fails, then reports the failure', async () => {
    const host = { close: vi.fn().mockRejectedValue(new Error('disk full')) };
    const guest = { close: vi.fn().mockResolvedValue(undefined) };
    const screen = { close: vi.fn().mockResolvedValue(undefined) };
    await expect(
      endHostRecording({ recordingId: 'test-rec-3', hostWriter: host, guestWriter: guest, screenWriters: [screen] } as never)
    ).rejects.toThrow('disk full');
    expect(guest.close).toHaveBeenCalled();
    expect(screen.close).toHaveBeenCalled();
  });

  describe('while a shared screen and a guest are in the take', () => {
    /** The guest's file is on its way until `guestDone`; the screen's file closes as `closeScreen` says. */
    async function takeWithScreen(closeScreen: () => Promise<void> = async () => {}) {
      const closed: string[] = [];
      const dir = {
        getFileHandle: async (name: string) => ({
          name,
          createWritable: async () => ({
            write: async () => {},
            close: async () => {
              if (name.includes('screen')) await closeScreen();
              closed.push(name);
            },
          }),
        }),
      };
      const handles = await startHostRecording({ recordingId: 'rec', localStream: fakeStream(), dir: dir as never });
      const ch = {
        label: '',
        binaryType: '',
        readyState: 'open',
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        send() {},
      };
      await bindHostGuestChannel(ch as unknown as RTCDataChannel, handles, 'peer-a');
      ch.onmessage?.({ data: JSON.stringify({ idx: 0, offset: 0, size: 4, ts: 0 }) });
      ch.onmessage?.({ data: new ArrayBuffer(4) });
      const track = { readyState: 'live', getSettings: () => ({ width: 1920, height: 1080, frameRate: 30 }) };
      const screen = { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] };
      await startScreenRecording(handles, screen as unknown as MediaStream, 'host', null);
      // The camera, its backup and the screen, which feeds its own backup.
      expect(recorders()).toEqual(['recording', 'recording', 'recording']);
      for (const mr of FakeMediaRecorder.instances) mr.emit(64);
      const guestDone = () =>
        ch.onmessage?.({
          data: JSON.stringify({ type: 'recording-finalized', recordingId: 'rec', totalBytes: 4, sha256: 'abc' }),
        });
      return { handles, closed, guestDone };
    }
    const recorders = () => FakeMediaRecorder.instances.map((mr) => mr.state);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

    it.each<[string, (() => Promise<void>) | undefined]>([
      ['a guest file that never finishes', undefined],
      ['a screen file whose close hangs', () => new Promise(() => {})],
    ])('says once that the host is recorded, while the save still waits for %s', async (_what, closeScreen) => {
      const { handles } = await takeWithScreen(closeScreen);
      const onCaptured = vi.fn(recorders);
      let ended = false;
      void endHostRecording(handles, { onCaptured }).then(() => (ended = true));
      await settle();
      expect(onCaptured).toHaveBeenCalledTimes(1);
      expect(onCaptured).toHaveReturnedWith(['inactive', 'inactive', 'inactive']);
      expect(ended).toBe(false);
    });

    it.each([
      ['no one asks when the host is recorded', undefined],
      ['the answer to it throws', { onCaptured: () => { throw new Error('teardown boom'); } }],
    ])('closes the screen first and the other files once the guest is done, when %s', async (_when, opts) => {
      const { handles, closed, guestDone } = await takeWithScreen();
      const ending = endHostRecording(handles, opts);
      await settle();
      expect(closed).toEqual([handles.screenWriters![0]!.fileName]);

      guestDone();
      const { backup } = await ending;
      expect(backup?.size).toBe(64);
      expect([...closed].sort()).toEqual(['guest_rec.mp4', 'host_rec.mp4', handles.screenWriters![0]!.fileName]);
    });

    it('stops every recorder of the host when the screen’s file cannot be closed, and says why', async () => {
      const { handles } = await takeWithScreen(async () => {
        throw new Error('disk full');
      });
      // The caller closes every file on a failure, so the camera's last piece has to be there first.
      const camera = FakeMediaRecorder.instances[0]!;
      let lastPiece = false;
      camera.stop = () => {
        camera.state = 'inactive';
        setTimeout(() => {
          camera.emit(64);
          lastPiece = true;
          camera.onstop?.();
        }, 20);
      };
      await expect(endHostRecording(handles)).rejects.toThrow('disk full');
      expect(lastPiece).toBe(true);
      expect(recorders()).toEqual(['inactive', 'inactive', 'inactive']);
    });

    it('waits for the screen’s last piece before it says that the host is recorded', async () => {
      const { handles } = await takeWithScreen();
      const screenRecorder = FakeMediaRecorder.instances[2]!;
      screenRecorder.stop = () => void (screenRecorder.state = 'inactive');
      const onCaptured = vi.fn();
      void endHostRecording(handles, { onCaptured });
      await settle();
      expect(onCaptured).not.toHaveBeenCalled();
      screenRecorder.onstop?.();
      await settle();
      expect(onCaptured).toHaveBeenCalledTimes(1);
    });
  });

  it('starts a WAV backup for host when PCM capture is supported and audio is present', async () => {
    class FakeTrackProcessor {
      readable = new ReadableStream({
        start(controller) {
          controller.close();
        },
      });
    }
    (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor = FakeTrackProcessor;

    try {
      const videoTrack = { getSettings: () => ({ width: 1920, height: 1080, frameRate: 30 }) };
      const audioTrack = {};
      const stream = {
        getTracks: () => [videoTrack, audioTrack],
        getVideoTracks: () => [videoTrack],
        getAudioTracks: () => [audioTrack],
      } as unknown as MediaStream;

      const handles = await startHostRecording({
        recordingId: 'test-rec-wav',
        localStream: stream,
        dir: fakeDir() as never,
        room: 'my-room',
      });

      expect(handles.wavBackup).toBeDefined();
      expect(handles.wavBackup).toBeInstanceOf(BackupRecorder);
      expect((handles.wavBackup as unknown as { opts: { fileName?: string; room?: string } }).opts.fileName).toBe(
        'openmeet-backup-host-audio'
      );
      expect((handles.wavBackup as unknown as { opts: { room?: string } }).opts.room).toBe('my-room');

      const result = await endHostRecording(handles);
      expect(result.wavBackup).toBeDefined();
    } finally {
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    }
  });

  it('startHostRecording with an empty stream opens no host_*.mp4/.wav and throws nothing', async () => {
    const openedFiles: string[] = [];
    const dir = {
      getFileHandle: async (name: string) => {
        openedFiles.push(name);
        return {
          name,
          createWritable: async () => ({
            write: async () => {},
            close: async () => {},
          }),
        };
      },
    };
    const emptyStream = {
      getTracks: () => [],
      getVideoTracks: () => [],
      getAudioTracks: () => [],
    } as unknown as MediaStream;

    const handles = await startHostRecording({
      recordingId: 'test-rec-empty',
      localStream: emptyStream,
      dir: dir as never,
    });

    expect(handles.hostWriter).toBeUndefined();
    expect(handles.hostRecorder).toBeUndefined();
    expect(handles.backup).toBeUndefined();
    expect(handles.hostWavWriter).toBeUndefined();
    expect(handles.hostPcm).toBeUndefined();
    expect(handles.wavBackup).toBeUndefined();
    expect(openedFiles.some((f) => f.startsWith('host_'))).toBe(false);
    expect(openedFiles.some((f) => f.startsWith('guest'))).toBe(false);

    const result = await endHostRecording(handles);
    expect(result.backup).toBeNull();
  });

  it('keeps the frame rate the camera reported when the take started', async () => {
    let reported = 25;
    const trackWithFps = {
      getSettings: () => ({ width: 1280, height: 720, frameRate: reported }),
    };
    const streamWithFps = {
      getTracks: () => [trackWithFps],
      getVideoTracks: () => [trackWithFps],
      getAudioTracks: () => [],
    } as unknown as MediaStream;

    const handles1 = await startHostRecording({
      recordingId: 'test-rec-fps-1',
      localStream: streamWithFps,
      dir: fakeDir() as never,
    });
    reported = 30;
    expect(handles1.videoFps).toBe(25);
    await endHostRecording(handles1);

    const trackWithoutFps = {
      getSettings: () => ({ width: 1280, height: 720 }),
    };
    const streamWithoutFps = {
      getTracks: () => [trackWithoutFps],
      getVideoTracks: () => [trackWithoutFps],
      getAudioTracks: () => [],
    } as unknown as MediaStream;

    const handles2 = await startHostRecording({
      recordingId: 'test-rec-fps-2',
      localStream: streamWithoutFps,
      dir: fakeDir() as never,
    });
    expect(handles2.videoFps).toBeUndefined();
    await endHostRecording(handles2);

    const trackWithoutSettings = {};
    const streamWithoutSettings = {
      getTracks: () => [trackWithoutSettings],
      getVideoTracks: () => [trackWithoutSettings],
      getAudioTracks: () => [],
    } as unknown as MediaStream;

    const handles3 = await startHostRecording({
      recordingId: 'test-rec-fps-3',
      localStream: streamWithoutSettings,
      dir: fakeDir() as never,
    });
    expect(handles3.videoFps).toBeUndefined();
    await endHostRecording(handles3);
  });

  it('slot 0 camera file carries sender facts and host file carries none', async () => {
    const handles = await startHostRecording({
      recordingId: 'test-rec-facts',
      localStream: fakeStream(),
      dir: fakeDir() as never,
    });
    const ch = {
      label: '',
      binaryType: '',
      readyState: 'open',
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      send() {},
    };
    await bindHostGuestChannel(ch as unknown as RTCDataChannel, handles, 'peer-a');
    ch.onmessage?.({ data: JSON.stringify({ idx: 0, offset: 0, size: 4, ts: 0 }) });
    ch.onmessage?.({ data: new ArrayBuffer(4) });
    ch.onmessage?.({
      data: JSON.stringify({
        type: 'recording-finalized',
        recordingId: 'test-rec-facts',
        totalBytes: 4,
        sha256: 'abc',
      }),
    });
    await endHostRecording(handles);
    const checks = await collectFileChecks(handles);
    expect(checks.get('host_test-rec-facts.mp4')).toBeDefined();
    expect(checks.get('host_test-rec-facts.mp4')?.received).toBeUndefined();
    expect(checks.get('guest_test-rec-facts.mp4')).toMatchObject({
      bytes: 4,
      received: { finalized: true, sha256Sent: 'abc' },
    });
  });

  it('opens a take journal for slot 0 and commits parts into it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const root = new FakeDirectoryHandle();
      const warn = vi.fn();
      const handles = await startHostRecording({
        recordingId: 'test-rec-j',
        localStream: fakeStream(),
        dir: fakeDir() as never,
        room: 'abc-defg-hij',
        journalRoot: async () => root as never,
        onWarn: warn,
      });

      expect(handles.journal).toBeDefined();
      expect(handles.unprotected).toBeUndefined();
      expect(handles.onWarn).toBe(warn);

      const takeDir = `openmeet-take-${handles.hostStartMs}-abc-defg-hij`;
      expect(root.entries.has(takeDir)).toBe(true);

      await bindFirstGuest(handles);
      await handles.receiver!.handleMessage(JSON.stringify({ idx: 0, offset: 0, size: 4, ts: 0 }));
      await handles.receiver!.handleMessage(new ArrayBuffer(4));
      vi.setSystemTime(Date.now() + CHUNK_TIMESLICE_MS);
      await handles.receiver!.handleMessage(JSON.stringify({ idx: 1, offset: 4, size: 4, ts: 0 }));
      await handles.receiver!.handleMessage(new ArrayBuffer(4));
      await new Promise((r) => setTimeout(r, 0));

      const take = root.entries.get(takeDir) as FakeDirectoryHandle;
      const fileDir = take.entries.get('guest_test-rec-j.mp4') as FakeDirectoryHandle;
      await vi.waitFor(() => {
        expect([...fileDir.entries.keys()]).toEqual(['000000-0-2.part']);
        expect((fileDir.entries.get('000000-0-2.part') as FakeFileHandle).content.byteLength).toBe(8);
      });
      const notesFile = take.entries.get('take.json') as FakeFileHandle;
      await vi.waitFor(() => {
        expect(JSON.parse(new TextDecoder().decode(notesFile.content)).files).toEqual([
          {
            file: 'guest_test-rec-j.mp4',
            kind: 'camera',
            key: 'peer-a',
            slot: 0,
            // The 8 bytes of the part, and the hash state that covers them.
            sha256State: {
              nextIdx: 2,
              words: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
              ],
              remainder: [0, 0, 0, 0, 0, 0, 0, 0],
              length: 8,
            },
          },
        ]);
      });

      await endHostRecording(handles);
    } finally {
      vi.useRealTimers();
    }
  });

  it('journal: false is an unprotected take that still records', async () => {
    const handles = await startHostRecording({
      recordingId: 'test-rec-off',
      localStream: fakeStream(),
      dir: fakeDir() as never,
      room: 'abc-defg-hij',
      journal: false,
      journalRoot: async () => new FakeDirectoryHandle() as never,
    });

    expect(handles.journal).toBeUndefined();
    expect(handles.unprotected).toBe(true);
    await bindFirstGuest(handles);
    expect(handles.guestWriter?.fileName).toBe('guest_test-rec-off.mp4');
    await expect(endHostRecording(handles)).resolves.toBeDefined();
  });

  it('no storage means an unprotected take that still records', async () => {
    const handles = await startHostRecording({
      recordingId: 'test-rec-nostore',
      localStream: fakeStream(),
      dir: fakeDir() as never,
      room: 'abc-defg-hij',
      journalRoot: async () => {
        throw new Error('no storage');
      },
    });

    expect(handles.journal).toBeUndefined();
    expect(handles.unprotected).toBe(true);
    await bindFirstGuest(handles);
    expect(handles.guestWriter?.fileName).toBe('guest_test-rec-nostore.mp4');
    await expect(endHostRecording(handles)).resolves.toBeDefined();
  });

  it('a cancelled folder prompt touches no journal', async () => {
    const root = new FakeDirectoryHandle();
    const getDirectoryHandle = vi.spyOn(root, 'getDirectoryHandle');
    const abort = new Error('The user aborted a request.');
    abort.name = 'AbortError';

    const started = startHostRecording({
      recordingId: 'test-rec-abort',
      localStream: fakeStream(),
      directoryPicker: async () => {
        throw abort;
      },
      room: 'abc-defg-hij',
      journalRoot: async () => root as never,
    });

    await expect(started).rejects.toBe(abort);
    expect(getDirectoryHandle).not.toHaveBeenCalled();
  });

  it("the notes name the host's own backups, in the background", async () => {
    const whenOpen = vi.spyOn(BackupRecorder.prototype, 'whenOpen').mockResolvedValue(undefined);
    class FakeTrackProcessor {
      readable = new ReadableStream({
        start(controller) {
          controller.close();
        },
      });
    }
    (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor = FakeTrackProcessor;
    const dirName = vi
      .spyOn(BackupRecorder.prototype, 'dirName', 'get')
      .mockReturnValue('openmeet-backup-host-1-abc-defg-hij');
    try {
      const videoTrack = { getSettings: () => ({ width: 1920, height: 1080, frameRate: 30 }) };
      const audioTrack = {};
      const stream = {
        getTracks: () => [videoTrack, audioTrack],
        getVideoTracks: () => [videoTrack],
        getAudioTracks: () => [audioTrack],
      } as unknown as MediaStream;

      const handles = await startHostRecording({
        recordingId: 'test-rec-bg',
        localStream: stream,
        dir: fakeDir() as never,
        room: 'abc-defg-hij',
        journalRoot: async () => new FakeDirectoryHandle() as never,
      });
      await Promise.resolve();

      expect(handles.journal?.notes.backups).toContainEqual({
        dir: 'openmeet-backup-host-1-abc-defg-hij',
        file: handles.hostWriter?.fileName,
        kind: 'camera',
      });
      expect(handles.journal?.notes.backups).toContainEqual({
        dir: 'openmeet-backup-host-1-abc-defg-hij',
        file: handles.hostWavWriter?.fileName,
        kind: 'wav',
      });
      await endHostRecording(handles);
    } finally {
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
      whenOpen.mockRestore();
      dirName.mockRestore();
    }

    const stuck = vi.spyOn(BackupRecorder.prototype, 'whenOpen').mockReturnValue(new Promise(() => {}));
    try {
      const handles = await startHostRecording({
        recordingId: 'test-rec-bg2',
        localStream: fakeStream(),
        dir: fakeDir() as never,
        room: 'abc-defg-hij',
        journalRoot: async () => new FakeDirectoryHandle() as never,
      });
      await Promise.resolve();

      expect(handles.journal?.notes.backups).toEqual([]);
      await endHostRecording(handles);
    } finally {
      stuck.mockRestore();
    }
  });

  it("keeps a named host file in the notes when the journal is read back", async () => {
    const whenOpen = vi.spyOn(BackupRecorder.prototype, 'whenOpen').mockResolvedValue(undefined);
    const dirName = vi
      .spyOn(BackupRecorder.prototype, 'dirName', 'get')
      .mockReturnValue('openmeet-backup-host-1759824000000-abc-defg-hij');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const root = new FakeDirectoryHandle();
      const handles = await startHostRecording({
        recordingId: 'test-rec-name',
        localStream: fakeStream(),
        dir: fakeDir() as never,
        room: 'abc-defg-hij',
        hostName: 'María',
        journalRoot: async () => root as never,
      });
      await Promise.resolve();

      const named = handles.hostWriter?.fileName ?? '';
      expect(named).toBe('host-maría_test-rec-name.mp4');
      expect(handles.journal?.notes.backups).toContainEqual({
        dir: 'openmeet-backup-host-1759824000000-abc-defg-hij',
        file: named,
        kind: 'camera',
      });

      // The note reaches storage with the next commit, and a later session reads it back.
      await bindFirstGuest(handles);
      await handles.receiver!.handleMessage(JSON.stringify({ idx: 0, offset: 0, size: 4, ts: 0 }));
      await handles.receiver!.handleMessage(new ArrayBuffer(4));
      vi.setSystemTime(Date.now() + CHUNK_TIMESLICE_MS);
      await handles.receiver!.handleMessage(JSON.stringify({ idx: 1, offset: 4, size: 4, ts: 0 }));
      await handles.receiver!.handleMessage(new ArrayBuffer(4));
      await vi.waitFor(async () => {
        const [found] = await findTakeJournals(async () => root as never);
        expect(found?.notes.backups).toContainEqual({
          dir: 'openmeet-backup-host-1759824000000-abc-defg-hij',
          file: named,
          kind: 'camera',
        });
      });

      await endHostRecording(handles);
    } finally {
      vi.useRealTimers();
      whenOpen.mockRestore();
      dirName.mockRestore();
    }
  });

  it('reads the start of a later host part back from the notes, and only as a number', async () => {
    const root = new FakeDirectoryHandle();
    const journal = (await openTakeJournal(
      { room: 'abc-defg-hij', recordingId: 'rec', take: 1, hostStartMs: 1_759_824_000_000 },
      async () => root as never
    ))!;
    const dir = 'openmeet-backup-host-1759824000000-abc-defg-hij';
    const starts = [90_000, '90000', -1, null];
    journal.note((n) => {
      n.backups = starts.map((offsetMs, i) => ({ dir, file: `host_${i}.mp4`, kind: 'camera', offsetMs }) as never);
    });
    await journal.markEnded();

    const [found] = await findTakeJournals(async () => root as never);
    expect(found?.notes.backups.map((b) => b.offsetMs)).toEqual([90_000, undefined, undefined, undefined]);
  });

  it("records the host's own track into a second file after a resume", async () => {
    const entry = { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec.mp4', kind: 'camera' as const };
    const opened: string[] = [];
    const { journal } = resumeJournal([entry]);
    recovery.copy = async () => ({ name: 'host_rec.mp4', bytes: 500, source: 'backup' });

    const handles = await resumeHostRecording({
      journal,
      dir: trackingDir(opened, []) as never,
      localStream: fakeStream(),
      channels: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(handles.resumed).toBe(true);
    expect(opened).toEqual(['host_rec_resumed.mp4']);
    expect(handles.hostWriter?.fileName).toBe('host_rec_resumed.mp4');
    expect(handles.hostRecorder).toBeDefined();
    expect(handles.backup).toBeDefined();
    const cameraParts = (handles.hostParts ?? []).filter((p) => p.kind === 'camera');
    expect(cameraParts.map((p) => p.name)).toEqual(['host_rec.mp4', 'host_rec_resumed.mp4']);
    expect(cameraParts[0]!.offsetMs).toBe(0);
    // The second part starts where the crash cut the take: 90 s after the start.
    expect(cameraParts[1]!.offsetMs).toBeGreaterThanOrEqual(90_000);
    expect(cameraParts[1]!.offsetMs).toBeLessThan(91_000);
    await endHostRecording(handles);
  });

  describe('a take that is resumed again', () => {
    const cam = { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec.mp4', kind: 'camera' as const };
    const wav = { dir: 'openmeet-backup-host-audio-1-abc-defg-hij', file: 'host_rec.wav', kind: 'wav' as const };
    let spies: { mockRestore(): void }[] = [];

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor = class {
        readable = new ReadableStream({ start: (c) => c.close() });
      };
      spies = [
        vi.spyOn(BackupRecorder.prototype, 'whenOpen').mockResolvedValue(undefined),
        vi.spyOn(BackupRecorder.prototype, 'dirName', 'get').mockReturnValue('openmeet-backup-host-2-abc-defg-hij'),
      ];
      recovery.copy = async (...args) => ({ name: (args[2] as { file: string }).file, bytes: 500, source: 'backup' });
    });
    afterEach(() => {
      vi.useRealTimers();
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
      for (const s of spies) s.mockRestore();
    });

    const avStream = () => {
      const video = { getSettings: () => ({ width: 1920, height: 1080, frameRate: 30 }) };
      const audio = {};
      return {
        getTracks: () => [video, audio],
        getVideoTracks: () => [video],
        getAudioTracks: () => [audio],
      } as unknown as MediaStream;
    };
    const resume = async (journal: TakeJournal, dir: unknown, hostName?: string) => {
      const h = await resumeHostRecording({
        journal,
        dir: dir as never,
        localStream: avStream(),
        channels: [],
        ...(hostName ? { hostName } : {}),
      });
      await h.hostCopies;
      return h;
    };
    /** The page is gone: its recorders stop and nothing is saved. */
    const reload = async (h: RecordingHandles) => {
      await endHostRecording(h);
      vi.setSystemTime(Date.now() + 60_000);
    };

    it('opens files of its own, and lists every part with its own offset', async () => {
      const opened: string[] = [];
      const folder = trackingDir(opened, []);
      const { journal } = resumeJournal([cam, wav]);

      await reload(await resume(journal, folder));
      const second = await resume(journal, folder);

      expect(opened).toEqual([
        'host_rec_resumed.mp4',
        'host_rec_resumed.wav',
        'host_rec_resumed_2.mp4',
        'host_rec_resumed_2.wav',
      ]);
      expect(second.hostParts?.map((p) => [p.name, Math.round(p.offsetMs / 1000), p.kind])).toEqual([
        ['host_rec.mp4', 0, 'camera'],
        ['host_rec.wav', 0, 'wav'],
        ['host_rec_resumed.mp4', 90, 'camera'],
        ['host_rec_resumed.wav', 90, 'wav'],
        ['host_rec_resumed_2.mp4', 150, 'camera'],
        ['host_rec_resumed_2.wav', 150, 'wav'],
      ]);
      await endHostRecording(second);
    });

    it('does not record into the name of an earlier part when the host picks another folder', async () => {
      const { journal } = resumeJournal([cam, wav]);
      await reload(await resume(journal, trackingDir([], [])));
      const opened: string[] = [];
      const second = await resume(journal, trackingDir(opened, []));
      expect(opened).toEqual(['host_rec_resumed_2.mp4', 'host_rec_resumed_2.wav']);
      await endHostRecording(second);
    });

    it.each(['mp4', 'wav'])('gives both files the next number when the folder holds only the %s', async (ext) => {
      const opened: string[] = [];
      const { journal } = resumeJournal();
      const h = await resume(journal, trackingDir(opened, [], [`host_rec_resumed.${ext}`]));
      expect(opened).toEqual(['host_rec_resumed_2.mp4', 'host_rec_resumed_2.wav']);
      await endHostRecording(h);
    });

    it('says that a camera part is missing when only a later one could not be copied', async () => {
      const { journal } = resumeJournal([cam, wav]);
      await reload(await resume(journal, trackingDir([], [])));
      const copy = recovery.copy!;
      recovery.copy = async (...args) =>
        (args[2] as { file: string }).file === 'host_rec_resumed.mp4'
          ? { name: 'host_rec_resumed.mp4', bytes: 0, source: 'failed', reason: 'backup unavailable' }
          : copy(...args);
      const second = await resume(journal, trackingDir([], []));
      expect(second.hostCameraMissing).toBe(true);
      await endHostRecording(second);
    });

    it.each([
      ['the crash notes, whatever the page says', 'host-ana_rec.mp4', 'Zed', 'host-ana_rec_resumed'],
      ['the page when the notes have none', 'host_rec.mp4', 'Ana María', 'host-ana-maría_rec_resumed'],
      ['nobody when neither has one', 'host_rec.mp4', undefined, 'host_rec_resumed'],
    ])('takes the name in its files from %s', async (_from, file, hostName, base) => {
      const opened: string[] = [];
      const { journal } = resumeJournal([{ ...cam, file }]);
      const h = await resume(journal, trackingDir(opened, []), hostName);
      expect(opened).toEqual([`${base}.mp4`, `${base}.wav`]);

      // A screen the host shares after the resume is a file of the same person.
      opened.length = 0;
      const track = { readyState: 'live', getSettings: () => ({ width: 2560, height: 1440 }) };
      const screen = { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] };
      await startScreenRecording(h, screen as unknown as MediaStream, 'host', null);
      expect(opened).toEqual([`${base.replace('_rec_resumed', '_screen_rec')}.mp4`]);
      await endHostRecording(h);
    });
  });

  it('copies the pre-crash host part into the folder in the background', async () => {
    const entry = { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec.mp4', kind: 'camera' as const };
    const folder = trackingDir([], []);
    const { journal } = resumeJournal([entry]);
    recovery.calls.length = 0;
    recovery.copy = () => new Promise<never>(() => {});

    const handles = await resumeHostRecording({
      journal,
      dir: folder as never,
      localStream: fakeStream(),
      channels: [],
    });

    expect(handles.hostWriter?.fileName).toBe('host_rec_resumed.mp4');
    expect(recovery.calls).toEqual([[journal, folder, entry]]);
    await endHostRecording(handles);
  });

  it('a backup that cannot be copied does not fail the resume', async () => {
    const entry = { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec.mp4', kind: 'wav' as const };
    const { journal } = resumeJournal([entry]);
    recovery.calls.length = 0;
    // A rejection the resume does not swallow surfaces as an unhandled
    // rejection, which the listener below would catch.
    let rejectCopy: (reason: unknown) => void = () => {};
    recovery.copy = () =>
      new Promise<never>((_resolve, reject) => {
        rejectCopy = reject;
      });
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', onRejection);
    try {
      await expect(
        resumeHostRecording({
          journal,
          dir: trackingDir([], []) as never,
          localStream: fakeStream(),
          channels: [],
        })
      ).resolves.toBeDefined();
      rejectCopy(new Error('backup unavailable'));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it("records host camera and WAV into second files and copies only camera and wav backups", async () => {
    class FakeTrackProcessor {
      readable = new ReadableStream({
        start(c) {
          c.close();
        },
      });
    }
    (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor = FakeTrackProcessor;

    try {
      const cameraEntry = { dir: 'openmeet-backup-host-1-cam', file: 'host_rec.mp4', kind: 'camera' as const };
      const wavEntry = { dir: 'openmeet-backup-host-2-wav', file: 'host_rec.wav', kind: 'wav' as const };
      const screenEntry = { dir: 'openmeet-backup-host-3-screen', file: 'host_screen_rec.mp4', kind: 'screen' as const };
      const opened: string[] = [];
      const { journal } = resumeJournal([cameraEntry, wavEntry, screenEntry]);
      recovery.calls.length = 0;
      recovery.copy = async (...args) => ({
        name: (args[2] as { file: string }).file,
        bytes: 500,
        source: 'backup',
      });

      const videoTrack = { getSettings: () => ({ width: 1920, height: 1080, frameRate: 30 }) };
      const audioTrack = {};
      const stream = {
        getTracks: () => [videoTrack, audioTrack],
        getVideoTracks: () => [videoTrack],
        getAudioTracks: () => [audioTrack],
      } as unknown as MediaStream;

      const handles = await resumeHostRecording({
        journal,
        dir: trackingDir(opened, []) as never,
        localStream: stream,
        channels: [],
      });

      expect(opened).toEqual(['host_rec_resumed.mp4', 'host_rec_resumed.wav']);
      expect(handles.hostWriter?.fileName).toBe('host_rec_resumed.mp4');
      expect(handles.hostWavWriter?.fileName).toBe('host_rec_resumed.wav');
      expect(handles.hostPcm).toBeDefined();
      expect(handles.wavBackup).toBeDefined();

      // Screen backups must not be copied or in hostParts
      expect(recovery.calls).toEqual([
        [journal, expect.anything(), cameraEntry],
        [journal, expect.anything(), wavEntry],
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(handles.hostParts).toEqual([
        { name: 'host_rec.mp4', offsetMs: 0, kind: 'camera' },
        { name: 'host_rec.wav', offsetMs: 0, kind: 'wav' },
        { name: 'host_rec_resumed.mp4', offsetMs: expect.any(Number), kind: 'camera' },
        { name: 'host_rec_resumed.wav', offsetMs: expect.any(Number), kind: 'wav' },
      ]);
      await endHostRecording(handles);
    } finally {
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    }
  });

  describe('a resume in which one of the host recorders does not start', () => {
    const CAMERA_FAILED =
      'The host’s own camera and microphone could not be recorded after the resume; the guests’ files are unaffected.';
    const lost = (what: string) => `Your recording continues after the resume, but ${what} could not be started.`;
    let tracks = 0;
    /** The page's nth capture of the uncompressed audio throws; the WAV file asks first, its backup second. */
    let failsAt: number[] = [];
    let undone: { mockRestore(): void; mock: { calls: unknown[] } };

    beforeEach(() => {
      tracks = 0;
      failsAt = [];
      (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor = class {
        readable = new ReadableStream({ start: (c) => c.close() });
        constructor() {
          tracks += 1;
          if (failsAt.includes(tracks)) throw new Error('no capture');
        }
      };
      undone = vi.spyOn(BackupRecorder.prototype, 'markUndone');
    });
    afterEach(() => {
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
      FakeMediaRecorder.prototype.start = start;
      undone.mockRestore();
    });
    const start = FakeMediaRecorder.prototype.start;

    /** A folder with real bytes; `locked` is a name whose file cannot be opened for writing. */
    function folder(locked?: string) {
      const files = new Map<string, number>();
      const dir = {
        getFileHandle: async (name: string, opts?: { create?: boolean }) => {
          if (!files.has(name)) {
            if (!opts?.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
            files.set(name, 0);
          }
          return {
            name,
            getFile: async () => ({ size: files.get(name)! }),
            createWritable: async () => {
              if (name === locked) throw new Error('locked');
              return {
                write: async (w: { position: number; data: Blob | ArrayBuffer }) => {
                  const bytes = w.data instanceof Blob ? w.data.size : w.data.byteLength;
                  files.set(name, w.position + bytes);
                },
                close: async () => {},
                abort: async () => {},
              };
            },
          };
        },
        removeEntry: async (name: string) => void files.delete(name),
      };
      return { files, dir };
    }

    async function resume(dir: unknown, backups: TakeNotes['backups'] = [], journal = resumeJournal(backups).journal) {
      const warn = vi.fn();
      const video = { getSettings: () => ({ width: 1920, height: 1080, frameRate: 30 }) };
      const audio = {};
      const h = await resumeHostRecording({
        journal,
        dir: dir as never,
        localStream: {
          getTracks: () => [video, audio],
          getVideoTracks: () => [video],
          getAudioTracks: () => [audio],
        } as unknown as MediaStream,
        channels: [],
        onWarn: warn,
      });
      // There is no browser storage here, which the backups that do start say on their own.
      const own = warn.mock.calls.filter(([msg]) => !(msg as string).startsWith('Local storage'));
      return { h, warnings: own.map(([msg]) => msg as string), reasons: own.map(([, reason]) => reason as string) };
    }

    /** The camera's chunks reach the folder, and nothing is there or listed for the WAV. */
    async function cameraOnly(h: RecordingHandles, files: Map<string, number>) {
      FakeMediaRecorder.instances[0]!.emit(64);
      await vi.waitFor(() => expect([...files]).toEqual([['host_rec_resumed.mp4', 64]]));
      expect(h.hostParts?.map((p) => p.name)).toEqual(['host_rec_resumed.mp4']);
      expect(h.hostWavWriter).toBeUndefined();
      expect(h.hostPcm).toBeUndefined();
    }

    it('records the camera and warns of the backup copy and of the audio file, each on its own, when neither starts', async () => {
      failsAt = [1, 2];
      const { files, dir } = folder();
      const { h, warnings, reasons } = await resume(dir);
      expect(warnings).toEqual([lost('the backup copy'), lost('the uncompressed audio file')]);
      expect(reasons).toEqual(['no-crash-copy', 'no-wav']);
      await cameraOnly(h, files);
      expect(h.backup).toBeDefined();
      expect(h.wavBackup).toBeUndefined();
      // Its storage was opened for nothing, so the lobby must not offer it.
      await vi.waitFor(() => expect(undone.mock.calls).toHaveLength(1));
      await endHostRecording(h);
    });

    it('names only the audio file when its backup copy starts', async () => {
      failsAt = [1];
      const { files, dir } = folder();
      const { h, warnings, reasons } = await resume(dir);
      expect(warnings).toEqual([lost('the uncompressed audio file')]);
      expect(reasons).toEqual(['no-wav']);
      await cameraOnly(h, files);
      expect(h.wavBackup).toBeDefined();
      await endHostRecording(h);
    });

    it('still records the camera when the audio file cannot be opened', async () => {
      const { files, dir } = folder('host_rec_resumed.wav');
      const { h, warnings } = await resume(dir);
      expect(warnings).toEqual([lost('the uncompressed audio file')]);
      await cameraOnly(h, files);
      await endHostRecording(h);
    });

    it('names only the backup copy when both files are being recorded', async () => {
      failsAt = [2];
      const { dir } = folder();
      const { h, warnings, reasons } = await resume(dir);
      expect(warnings).toEqual([lost('the backup copy')]);
      expect(reasons).toEqual(['no-crash-copy']);
      // No file in the folder is missing, so the summary has nothing to say.
      expect(h.shareLost).toBeUndefined();
      expect(h.hostParts?.map((p) => p.name)).toEqual(['host_rec_resumed.mp4', 'host_rec_resumed.wav']);
      await endHostRecording(h);
    });

    it('says that the camera failed, and leaves no empty file, when its recorder does not start', async () => {
      FakeMediaRecorder.prototype.start = () => {
        throw new Error('no encoder');
      };
      const { files, dir } = folder();
      const { h, warnings, reasons } = await resume(dir);
      expect(warnings).toEqual([CAMERA_FAILED]);
      expect(reasons).toEqual(['own-tracks']);
      expect(files.size).toBe(0);
      expect(h.hostParts).toEqual([]);
      expect(h.hostWriter).toBeUndefined();
      expect(h.hostRecorder).toBeUndefined();
      await endHostRecording(h);
    });

    describe('what the summary says then', () => {
      const NO_CAMERA = 'The host’s own camera and microphone could not be recorded after the resume.';
      const NO_WAV = 'The host’s uncompressed audio could not be recorded after the resume.';

      /** The verdict over a resumed take whose earlier part is copied whole, built as End & save builds it. */
      async function verdict(dir: unknown) {
        recovery.copy = async () => ({ name: 'host_rec.mp4', bytes: 500, source: 'backup' });
        const { h } = await resume(dir, [
          { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec.mp4', kind: 'camera' },
        ]);
        await h.hostCopies;
        FakeMediaRecorder.instances[0]?.emit(64);
        await endHostRecording(h);
        return buildSyncReport({
          recordingId: 'rec',
          ...(h.hostWriter ? { hostFile: h.hostWriter.fileName } : {}),
          guests: [],
          shareLost: [...(h.shareLost ?? [])],
          checks: await collectFileChecks(h),
          hostStartMs: h.hostStartMs!,
          resumed: true,
          hostParts: h.hostParts,
        }).data.integrity;
      }

      it('names a camera whose recorder did not start', async () => {
        FakeMediaRecorder.prototype.start = () => {
          throw new Error('no encoder');
        };
        expect(await verdict(folder().dir)).toEqual({ ok: false, text: NO_CAMERA });
      });

      it('still names it after a second reload', async () => {
        const { journal } = resumeJournal();
        const { start } = FakeMediaRecorder.prototype;
        FakeMediaRecorder.prototype.start = () => {
          throw new Error('no encoder');
        };
        await endHostRecording((await resume(folder().dir, [], journal)).h);
        FakeMediaRecorder.prototype.start = start;
        const { h } = await resume(folder().dir, [], journal);
        expect([...h.shareLost!]).toEqual([NO_CAMERA]);
        await endHostRecording(h);
      });

      it('names a camera whose file the folder refused', async () => {
        expect(await verdict(folder('host_rec_resumed.mp4').dir)).toEqual({ ok: false, text: NO_CAMERA });
      });

      it('calls the part after the reload cut when the folder refused a piece of it', async () => {
        const { dir } = folder();
        const open = dir.getFileHandle;
        let refusals = 1;
        dir.getFileHandle = async (name, opts) => {
          const handle = await open(name, opts);
          return {
            ...handle,
            createWritable: async () => {
              const w = await handle.createWritable();
              return {
                ...w,
                write: async (d) => {
                  if (name === 'host_rec_resumed.mp4' && refusals-- > 0) throw new Error('refused');
                  await w.write(d);
                },
              };
            },
          };
        };
        const { h } = await resume(dir);
        FakeMediaRecorder.instances[0]!.emit(64);
        await vi.waitFor(() => expect(refusals).toBe(0));
        FakeMediaRecorder.instances[0]!.emit(64);
        await endHostRecording(h);
        const checks = await collectFileChecks(h);
        expect(checks.get('host_rec_resumed.mp4')).toMatchObject({ bytes: 128, refused: true });
        expect(checks.get('host_rec_resumed.wav')).not.toHaveProperty('refused');
      });

      it('names the uncompressed audio when only that did not start', async () => {
        failsAt = [1];
        expect(await verdict(folder().dir)).toEqual({ ok: false, text: NO_WAV });
      });
    });
  });

  it("a host setup that fails costs only the host's part of the resume", async () => {
    const warn = vi.fn();
    const { journal } = resumeJournal();
    FakeMediaRecorder.isTypeSupported = () => false;
    try {
      const handles = await resumeHostRecording({
        journal,
        dir: fakeDir() as never,
        localStream: fakeStream(),
        channels: [],
        onWarn: warn,
      });

      expect(handles.hostWriter).toBeUndefined();
      expect(handles.hostRecorder).toBeUndefined();
      expect(handles.backup).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(typeof warn.mock.calls[0]![0]).toBe('string');
    } finally {
      FakeMediaRecorder.isTypeSupported = () => true;
    }
  });

  it('asks for the folder once and opens no fresh-take name after a resume', async () => {
    const opened: string[] = [];
    const prompts: string[] = [];
    const folder = trackingDir(opened, []);
    const { journal } = resumeJournal();

    const handles = await resumeHostRecording({
      journal,
      directoryPicker: async () => {
        prompts.push('ask');
        return folder as never;
      },
      localStream: fakeStream(),
      channels: [],
    });

    expect(prompts).toHaveLength(1);
    expect(handles.dir).toBe(folder);
    // A fresh take's host_rec.mp4/guest_rec.mp4 must not be opened over the
    // files the crashed session left: only the resumed name is new here.
    expect(opened).toEqual(['host_rec_resumed.mp4']);
    await endHostRecording(handles);
  });

  it('starts no more recorders than a fresh take does for the same stream', async () => {
    const stream = fakeStream();
    FakeMediaRecorder.instances = [];
    const fresh = await startHostRecording({ recordingId: 'fresh', localStream: stream, dir: fakeDir() as never });
    const freshRecorders = FakeMediaRecorder.instances.length;
    await endHostRecording(fresh);

    const { journal } = resumeJournal();
    FakeMediaRecorder.instances = [];
    const resumed = await resumeHostRecording({
      journal,
      dir: fakeDir() as never,
      localStream: stream,
      channels: [],
    });
    expect(FakeMediaRecorder.instances).toHaveLength(freshRecorders);
    await endHostRecording(resumed);
  });

  it('endHostRecording closes the resumed host file and marks nothing', async () => {
    const opened: string[] = [];
    const closed: string[] = [];
    const markFinalized = vi.spyOn(BackupRecorder.prototype, 'markFinalized');
    const { journal, finish } = resumeJournal();
    try {
      const handles = await resumeHostRecording({
        journal,
        dir: trackingDir(opened, closed) as never,
        localStream: fakeStream(),
        channels: [],
      });
      for (const mr of FakeMediaRecorder.instances) {
        if (mr.state === 'recording') mr.emit(64);
      }

      const { backup } = await endHostRecording(handles);

      expect(backup).toBeInstanceOf(Blob);
      expect(backup?.size).toBeGreaterThan(0);
      expect(closed).toContain('host_rec_resumed.mp4');
      // Ending a take is the caller's to mark: closing the file is all this does.
      expect(finish).not.toHaveBeenCalled();
      expect(markFinalized).not.toHaveBeenCalled();
    } finally {
      markFinalized.mockRestore();
    }
  });

  it('a fresh take is still named from the id it is given', async () => {
    const opened: string[] = [];
    // A leftover name from an earlier resumed take must not divert a new one.
    const dir = trackingDir(opened, [], ['host_rec_resumed.mp4']);

    const handles = await startHostRecording({ recordingId: 'new-id', localStream: fakeStream(), dir: dir as never });

    expect(opened).toEqual(['host_new-id.mp4']);
    expect(handles.hostWriter?.fileName).toBe('host_new-id.mp4');
    expect(opened.some((name) => name.includes('_resumed'))).toBe(false);
    await endHostRecording(handles);
  });

  it('tells the host when the crash copy of the first guest file stops being kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const root = new FakeDirectoryHandle();
      const warn = vi.fn();
      const handles = await startHostRecording({
        recordingId: 'test-rec-dead',
        localStream: fakeStream(),
        dir: fakeDir() as never,
        room: 'abc-defg-hij',
        journalRoot: async () => root as never,
        onWarn: warn,
      });
      // Browser storage stops taking parts under the running take.
      const take = root.entries.get(`openmeet-take-${handles.hostStartMs}-abc-defg-hij`) as FakeDirectoryHandle;
      take.getDirectoryHandle = async () => {
        throw new Error('storage gone');
      };
      const sent: string[] = [];
      const ch = {
        label: '',
        binaryType: '',
        readyState: 'open',
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        send: (data: string) => {
          sent.push(data);
        },
      };
      await bindHostGuestChannel(ch as unknown as RTCDataChannel, handles, 'peer-a');

      ch.onmessage?.({ data: JSON.stringify({ idx: 0, offset: 0, size: 4, ts: 0 }) });
      ch.onmessage?.({ data: new ArrayBuffer(4) });
      await new Promise((r) => setTimeout(r, 0));
      vi.setSystemTime(Date.now() + CHUNK_TIMESLICE_MS);
      ch.onmessage?.({ data: JSON.stringify({ idx: 1, offset: 4, size: 4, ts: 0 }) });
      ch.onmessage?.({ data: new ArrayBuffer(4) });

      // The host's own backup may warn through the same callback; count this line only.
      const stopped = () =>
        warn.mock.calls.map((c) => c[0] as string).filter((m) => m.includes('Crash protection stopped'));
      await vi.waitFor(() => expect(stopped()).toHaveLength(1));
      // The guest is still acknowledged, from the folder write.
      const acks = sent.map((m) => JSON.parse(m)).filter((m) => m.type === 'ack');
      expect(acks.at(-1)).toMatchObject({ uptoIdx: 1, uptoOffset: 8 });

      ch.readyState = 'closed';
      await endHostRecording(handles);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the first guest's clock-sync numbers in the crash copy's notes", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const root = new FakeDirectoryHandle();
      const handles = await startHostRecording({
        recordingId: 'test-rec-meta',
        localStream: fakeStream(),
        dir: fakeDir() as never,
        room: 'abc-defg-hij',
        journalRoot: async () => root as never,
      });
      const start = Date.now() - 100;
      await bindFirstGuest(handles);
      const receiver = handles.receiver!;
      await receiver.handleMessage(
        JSON.stringify({ type: 'recording_meta', recordingId: 'g', guestStartHostMs: start, rttMs: 12 })
      );
      expect(handles.journal!.notes.files[0]).toMatchObject({ guestStartHostMs: start, rttMs: 12 });

      // The notes reach storage with the next commit, and a later session reads them back.
      await receiver.handleMessage(JSON.stringify({ idx: 0, offset: 0, size: 4, ts: 0 }));
      await receiver.handleMessage(new ArrayBuffer(4));
      vi.setSystemTime(Date.now() + CHUNK_TIMESLICE_MS);
      await receiver.handleMessage(JSON.stringify({ idx: 1, offset: 4, size: 4, ts: 0 }));
      await receiver.handleMessage(new ArrayBuffer(4));
      await vi.waitFor(async () => {
        const [found] = await findTakeJournals(async () => root as never);
        expect(found?.notes.files[0]).toMatchObject({
          file: 'guest_test-rec-meta.mp4',
          guestStartHostMs: start,
          rttMs: 12,
        });
      });

      await endHostRecording(handles);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists the part before the reload only once its copy is in the folder', async () => {
    const camera = { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec.mp4', kind: 'camera' as const };
    const wav = { dir: 'openmeet-backup-host-audio-1-abc-defg-hij', file: 'host_rec.wav', kind: 'wav' as const };
    const { journal } = resumeJournal([camera, wav]);
    let finishWav: (file: RecoveredFile) => void = () => {};
    recovery.copy = (...args) =>
      (args[2] as { file: string }).file === 'host_rec.mp4'
        ? Promise.resolve({ name: 'host_rec.mp4', bytes: 0, source: 'failed', reason: 'backup unavailable' })
        : new Promise<RecoveredFile>((resolve) => {
            finishWav = resolve;
          });

    const handles = await resumeHostRecording({
      journal,
      dir: trackingDir([], []) as never,
      localStream: fakeStream(),
      channels: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The camera copy failed and the WAV copy is still running: neither is a part yet.
    expect(handles.hostParts?.map((p) => p.name)).toEqual(['host_rec_resumed.mp4']);
    expect((await collectFileChecks(handles)).has('host_rec.mp4')).toBe(false);
    expect((await collectFileChecks(handles)).has('host_rec.wav')).toBe(false);

    finishWav({ name: 'host_rec.wav', bytes: 4400, source: 'backup' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // First parts first, and the copied file has a size the report can show.
    expect(handles.hostParts?.map((p) => [p.name, p.offsetMs > 0])).toEqual([
      ['host_rec.wav', false],
      ['host_rec_resumed.mp4', true],
    ]);
    expect((await collectFileChecks(handles)).get('host_rec.wav')).toEqual({ bytes: 4400 });
    expect((await collectFileChecks(handles)).has('host_rec.mp4')).toBe(false);
    expect(handles.hostCameraMissing).toBe(true);
    await endHostRecording(handles);
  });

  it('keeps hostCameraMissing when a pre-reload camera copy rejects', async () => {
    const camera = { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec.mp4', kind: 'camera' as const };
    const { journal } = resumeJournal([camera]);
    recovery.copy = () => Promise.reject(new Error('copy exploded'));

    const handles = await resumeHostRecording({
      journal,
      dir: trackingDir([], []) as never,
      localStream: fakeStream(),
      channels: [],
    });
    await handles.hostCopies;

    expect(handles.hostCameraMissing).toBe(true);
    expect(handles.hostParts?.map((p) => p.name)).toEqual(['host_rec_resumed.mp4']);
    expect((await collectFileChecks(handles)).has('host_rec.mp4')).toBe(false);
    await endHostRecording(handles);
  });

  it('clears hostCameraMissing and emits noPicture when the pre-reload camera copy has no picture', async () => {
    const camera = { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec.mp4', kind: 'camera' as const };
    const { journal } = resumeJournal([camera]);
    recovery.copy = async () => ({ name: 'host_rec.mp4', bytes: 1249, source: 'backup', noPicture: true });

    const handles = await resumeHostRecording({
      journal,
      dir: trackingDir([], []) as never,
      localStream: fakeStream(),
      channels: [],
    });
    await handles.hostCopies;

    expect(handles.hostCameraMissing).toBe(false);
    expect((await collectFileChecks(handles)).get('host_rec.mp4')).toEqual({ bytes: 1249, noPicture: true });
    await endHostRecording(handles);
  });

  it('leaves hostCameraMissing unset for audioOnly backup, and keeps it for a non-audioOnly backup on a mic-only resume', async () => {
    const micOnlyStream = {
      getTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
    } as unknown as MediaStream;

    const audioEntry = {
      dir: 'openmeet-backup-host-1-abc-defg-hij',
      file: 'host_rec.mp4',
      kind: 'camera' as const,
      audioOnly: true as const,
    };
    recovery.copy = async () => ({ name: 'host_rec.mp4', bytes: 0, source: 'failed', reason: 'backup unavailable' });
    const audioHandles = await resumeHostRecording({
      journal: resumeJournal([audioEntry]).journal,
      dir: trackingDir([], []) as never,
      localStream: micOnlyStream,
      channels: [],
    });
    await audioHandles.hostCopies;
    expect(audioHandles.hostCameraMissing).toBeUndefined();
    await endHostRecording(audioHandles);

    const camEntry = { dir: 'openmeet-backup-host-2-abc-defg-hij', file: 'host_rec.mp4', kind: 'camera' as const };
    const camHandles = await resumeHostRecording({
      journal: resumeJournal([camEntry]).journal,
      dir: trackingDir([], []) as never,
      localStream: micOnlyStream,
      channels: [],
    });
    await camHandles.hostCopies;
    expect(camHandles.audioOnly).toBe(true);
    expect(camHandles.hostCameraMissing).toBe(true);
    await endHostRecording(camHandles);
  });

  it('records audioOnly: true in notes.backups when startHostTracks runs mic-only', async () => {
    const whenOpen = vi.spyOn(BackupRecorder.prototype, 'whenOpen').mockResolvedValue(undefined);
    const dirName = vi
      .spyOn(BackupRecorder.prototype, 'dirName', 'get')
      .mockReturnValue('openmeet-backup-host-1-abc-defg-hij');
    try {
      const micOnlyStream = {
        getTracks: () => [{ kind: 'audio' }],
        getVideoTracks: () => [],
        getAudioTracks: () => [{ kind: 'audio' }],
      } as unknown as MediaStream;
      const handles = await startHostRecording({
        recordingId: 'test-rec-audio-only',
        localStream: micOnlyStream,
        dir: fakeDir() as never,
        room: 'abc-defg-hij',
        journalRoot: async () => new FakeDirectoryHandle() as never,
      });
      await Promise.resolve();

      expect(handles.audioOnly).toBe(true);
      expect(handles.journal?.notes.backups).toContainEqual({
        dir: 'openmeet-backup-host-1-abc-defg-hij',
        file: handles.hostWriter?.fileName,
        kind: 'camera',
        audioOnly: true,
      });
      await endHostRecording(handles);
    } finally {
      whenOpen.mockRestore();
      dirName.mockRestore();
    }
  });

  it('records the raw microphone, not the mixed stream, into the audio master after a resume', async () => {
    const tracks: unknown[] = [];
    class FakeTrackProcessor {
      readable = new ReadableStream({
        start(c) {
          c.close();
        },
      });
      constructor(o: { track: unknown }) {
        tracks.push(o.track);
      }
    }
    (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor = FakeTrackProcessor;
    try {
      const videoTrack = { getSettings: () => ({ width: 1920, height: 1080, frameRate: 30 }) };
      const mixTrack = { id: 'mix' };
      const micTrack = { id: 'mic' };
      const mixed = {
        getTracks: () => [videoTrack, mixTrack],
        getVideoTracks: () => [videoTrack],
        getAudioTracks: () => [mixTrack],
      } as unknown as MediaStream;
      const mic = {
        getTracks: () => [micTrack],
        getVideoTracks: () => [],
        getAudioTracks: () => [micTrack],
      } as unknown as MediaStream;
      const { journal } = resumeJournal();

      const handles = await resumeHostRecording({
        journal,
        dir: trackingDir([], []) as never,
        localStream: mixed,
        micStream: mic,
        channels: [],
      });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(handles.hostPcm).toBeDefined();
      expect(tracks.length).toBeGreaterThan(0);
      // The WAV master and its backup both read the microphone itself.
      expect(tracks.every((t) => t === micTrack)).toBe(true);
      await endHostRecording(handles);
    } finally {
      delete (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor;
    }
  });

  it('opens no guest file for a take no guest sent into, and leaves nothing of it in the report', async () => {
    const events: string[] = [];
    const dir = {
      getFileHandle: async (name: string) => ({
        name,
        createWritable: async () => ({
          write: async () => {},
          close: async () => {
            events.push(`close ${name}`);
          },
        }),
      }),
      removeEntry: async (name: string) => {
        events.push(`remove ${name}`);
      },
    };
    const handles = await startHostRecording({
      recordingId: 'test-rec-noguest',
      localStream: fakeStream(),
      dir: dir as never,
    });

    await endHostRecording(handles);

    expect(events).toEqual(['close host_test-rec-noguest.mp4']);
    expect(await collectGuestReports(handles)).toEqual([]);
    expect(allWriters(handles).map((w) => w.fileName)).toEqual(['host_test-rec-noguest.mp4']);
  });

  it('keeps the first guest file and reports it once a guest camera channel was bound', async () => {
    const removed: string[] = [];
    const dir = {
      ...fakeDir(),
      removeEntry: async (name: string) => {
        removed.push(name);
      },
    };
    const handles = await startHostRecording({
      recordingId: 'test-rec-user',
      localStream: fakeStream(),
      dir: dir as never,
    });

    await bindHostGuestChannel(
      { label: 'recording', readyState: 'closed' } as never,
      handles,
      'peer-a'
    );
    await endHostRecording(handles);

    expect(removed).toEqual([]);
    const reports = await collectGuestReports(handles);
    expect(reports.map((g) => g.file)).toEqual(['guest_test-rec-user.mp4']);
  });

  it('keeps the first guest file when only a WAV channel arrived', async () => {
    const removed: string[] = [];
    const dir = {
      ...fakeDir(),
      removeEntry: async (name: string) => {
        removed.push(name);
      },
    };
    const handles = await startHostRecording({
      recordingId: 'test-rec-wavonly',
      localStream: fakeStream(),
      dir: dir as never,
    });

    await bindHostAudioChannel(
      { label: 'recording-audio', readyState: 'closed' } as never,
      handles,
      'peer-a'
    );
    await endHostRecording(handles);

    expect(removed).toEqual([]);
    const reports = await collectGuestReports(handles);
    expect(reports.map((g) => g.file)).toEqual(['guest_test-rec-wavonly.mp4']);
  });

  /** A resumed take whose first guest file was reopened from its note and never fed. */
  async function resumedWithEmptyFirstGuest(dir: unknown) {
    const { journal } = resumeJournal();
    journal.notes.files.push({ file: 'guest_rec.mp4', kind: 'camera', key: 'k1', slot: 0 });
    Object.assign(journal, {
      file: () => ({ append() {}, commit: async () => {}, position: async () => null, dead: false }),
      replay: async () => 0,
    });
    return resumeHostRecording({
      journal,
      dir: dir as never,
      channels: [],
      localStream: { getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream,
    });
  }

  it('closes the reopened first guest file before deleting it when no guest came back, and leaves it out of the report', async () => {
    const events: string[] = [];
    const dir = {
      getFileHandle: async (name: string) => ({
        name,
        createWritable: async () => ({
          write: async () => {},
          close: async () => {
            events.push(`close ${name}`);
          },
        }),
      }),
      removeEntry: async (name: string) => {
        events.push(`remove ${name}`);
      },
    };
    const handles = await resumedWithEmptyFirstGuest(dir);

    await endHostRecording(handles);

    // The file is committed before it is removed: an open writer would not
    // reach the disk, and removing first would leave it unclosed.
    expect(events).toEqual(['close guest_rec.mp4', 'remove guest_rec.mp4']);
    expect(await collectGuestReports(handles)).toEqual([]);
    expect(allWriters(handles).map((w) => w.fileName)).toEqual([]);
  });

  it('a failing removeEntry does not fail the take and still leaves the file out of the report', async () => {
    const dir = {
      ...fakeDir(),
      removeEntry: async () => {
        throw new Error('folder is read-only');
      },
    };
    const handles = await resumedWithEmptyFirstGuest(dir);

    await expect(endHostRecording(handles)).resolves.toBeDefined();

    // The empty file is still in the folder, so its writer is still open to walks.
    expect(allWriters(handles).map((w) => w.fileName)).toContain('guest_rec.mp4');
    expect(await collectGuestReports(handles)).toEqual([]);
  });
});

describe('camera bitrate level', () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder;
  });

  afterEach(() => {
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    chooseBitrate(DEFAULT_BITRATE_ID);
  });

  const bitrates = () =>
    FakeMediaRecorder.instances.map((m) => (m.opts as MediaRecorderOptions).videoBitsPerSecond);

  it('records the host camera and its backup at the level joined with', async () => {
    chooseBitrate('high');
    const handles = await startHostRecording({
      recordingId: 'test-rec-level-host',
      localStream: fakeStream(),
      dir: fakeDir() as never,
    });
    expect(bitrates()).toEqual([7_500_000, 7_500_000]);
    await endHostRecording(handles);
  });

  it('records a 60 fps camera and its backup at 1.5 times the bitrate', async () => {
    const track = { getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 }) };
    const localStream = {
      getTracks: () => [track],
      getVideoTracks: () => [track],
      getAudioTracks: () => [],
    } as unknown as MediaStream;

    const handles = await startHostRecording({
      recordingId: 'test-rec-60fps',
      localStream,
      dir: fakeDir() as never,
    });

    const x = presetById('1080p').videoBps * 1.5;
    expect(bitrates()).toEqual([x, x]);
    await endHostRecording(handles);
  });

  it('records a guest camera and its backup at the level joined with', () => {
    chooseBitrate('max');
    const channel = { readyState: 'open', addEventListener: vi.fn(), send: vi.fn() } as unknown as RTCDataChannel;
    startGuestRecording({ recordingId: 'test-rec-level-guest', localStream: fakeStream(), channel });
    expect(bitrates()).toEqual([10_000_000, 10_000_000]);
  });

  it('records a resumed host camera and its backup at the level joined with', async () => {
    chooseBitrate('high');
    const { journal } = resumeJournal();
    const handles = await resumeHostRecording({
      journal,
      dir: fakeDir() as never,
      localStream: fakeStream(),
      channels: [],
    });
    expect(bitrates()).toEqual([7_500_000, 7_500_000]);
    await endHostRecording(handles);
  });

  it('leaves a screen segment at the preset for its resolution', async () => {
    chooseBitrate('max');
    const h = { recordingId: 'test-rec-level-screen', dir: fakeDir() as never };
    await startScreenRecording(h, fakeStream(), 'host', null);
    expect(bitrates()).toEqual([5_000_000]);
    await stopScreenRecording(h);
  });
});

describe("the crash copy keeps when a guest's clock estimate arrived", () => {
  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeMediaRecorder;
  });

  afterEach(() => {
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
  });

  it('stamps the note once, and a later session reads the stamp back', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const root = new FakeDirectoryHandle();
      const handles = await startHostRecording({
        recordingId: 'test-rec-clock-at',
        localStream: fakeStream(),
        dir: fakeDir() as never,
        room: 'abc-defg-hij',
        journalRoot: async () => root as never,
      });
      await bindFirstGuest(handles);
      const receiver = handles.receiver!;
      const at = Date.now();
      await receiver.handleMessage(
        JSON.stringify({ type: 'recording_meta', recordingId: 'g', guestStartHostMs: at - 100 })
      );
      expect(handles.journal!.notes.files[0]).toMatchObject({
        guestStartHostMs: at - 100,
        rttMs: null,
        clockAtMs: at,
      });

      // A minute later a round trip arrives alone, for a start held with none:
      // it is noted, and the estimate's time does not move.
      vi.setSystemTime(at + 60_000);
      await receiver.handleMessage(JSON.stringify({ type: 'recording_meta', recordingId: 'g', rttMs: 15 }));
      expect(handles.journal!.notes.files[0]).toMatchObject({
        guestStartHostMs: at - 100,
        rttMs: 15,
        clockAtMs: at,
      });

      // Held, it stays: a report whose start is refused leaves the note as it is.
      await receiver.handleMessage(
        JSON.stringify({ type: 'recording_meta', recordingId: 'g', guestStartHostMs: at + 3_600_000, rttMs: 7 })
      );
      expect(handles.journal!.notes.files[0]).toMatchObject({
        guestStartHostMs: at - 100,
        rttMs: 15,
        clockAtMs: at,
      });

      // The notes reach storage with the next commit, and a later session reads them back.
      await receiver.handleMessage(JSON.stringify({ idx: 0, offset: 0, size: 4, ts: 0 }));
      await receiver.handleMessage(new ArrayBuffer(4));
      vi.setSystemTime(Date.now() + CHUNK_TIMESLICE_MS);
      await receiver.handleMessage(JSON.stringify({ idx: 1, offset: 4, size: 4, ts: 0 }));
      await receiver.handleMessage(new ArrayBuffer(4));
      await vi.waitFor(async () => {
        const [found] = await findTakeJournals(async () => root as never);
        expect(found?.notes.files[0]).toMatchObject({
          file: 'guest_test-rec-clock-at.mp4',
          clockAtMs: at,
        });
      });

      await endHostRecording(handles);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dates the estimate at the report that carried its start, and reads back no time that is not a number', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const root = new FakeDirectoryHandle();
      const handles = await startHostRecording({
        recordingId: 'test-rec-clock-late',
        localStream: fakeStream(),
        dir: fakeDir() as never,
        room: 'abc-defg-hij',
        journalRoot: async () => root as never,
      });
      await bindFirstGuest(handles);
      const receiver = handles.receiver!;
      const at = Date.now();
      await receiver.handleMessage(JSON.stringify({ type: 'recording_meta', recordingId: 'g', rttMs: 15 }));
      expect(handles.journal!.notes.files[0]!.clockAtMs).toBeUndefined();

      vi.setSystemTime(at + 60_000);
      await receiver.handleMessage(
        JSON.stringify({ type: 'recording_meta', recordingId: 'g', guestStartHostMs: at - 100, rttMs: 12 })
      );
      expect(handles.journal!.notes.files[0]).toMatchObject({ guestStartHostMs: at - 100, clockAtMs: at + 60_000 });

      await receiver.handleMessage(JSON.stringify({ idx: 0, offset: 0, size: 4, ts: 0 }));
      await receiver.handleMessage(new ArrayBuffer(4));
      vi.setSystemTime(Date.now() + CHUNK_TIMESLICE_MS);
      await receiver.handleMessage(JSON.stringify({ idx: 1, offset: 4, size: 4, ts: 0 }));
      await receiver.handleMessage(new ArrayBuffer(4));
      await vi.waitFor(async () => {
        const [found] = await findTakeJournals(async () => root as never);
        expect(found?.notes.files[0]).toMatchObject({ clockAtMs: at + 60_000 });
      });

      // Storage is read back as data: a time that is not a number is no time.
      const take = [...root.entries.values()][0] as FakeDirectoryHandle;
      const notesFile = take.entries.get('take.json') as FakeFileHandle;
      const stored = JSON.parse(new TextDecoder().decode(notesFile.content));
      stored.files[0].clockAtMs = String(at);
      notesFile.content = new TextEncoder().encode(JSON.stringify(stored));
      const [found] = await findTakeJournals(async () => root as never);
      expect(found?.notes.files[0]).toMatchObject({ guestStartHostMs: at - 100 });
      expect(found?.notes.files[0]?.clockAtMs).toBeUndefined();

      await endHostRecording(handles);
    } finally {
      vi.useRealTimers();
    }
  });
});
