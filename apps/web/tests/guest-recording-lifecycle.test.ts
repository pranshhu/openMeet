import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, renderHook, act, cleanup, screen } from '@testing-library/react';
import { useRoom, MAX_RELAYED_MARKERS } from '@/hooks/useRoom';
import { MediaManager } from '@/lib/media';
import { PeerConnection } from '@/lib/peer';
import { BackupRecorder } from '@/lib/backup-recorder';
import { startGuestRecording, endGuestRecording, startHostRecording, endHostRecording, startScreenRecording, collectFileChecks, syncCallCopies, resumeHostRecording, bindHostGuestChannel, bindHostAudioChannel, bindHostScreenChannel, type RecordingHandles } from '@/hooks/recording-controller';
import { findTakeJournals, type TakeJournal } from '@/lib/take-journal';
import { isTakeLockHeld } from '@/lib/take-lock';
import { saveRecoveredTake } from '@/lib/take-recovery';
import { pickRecordingDirectory } from '@/lib/fs-writer';
import { pickRecordingMime } from '@/lib/recorder';
import { SignalClient } from '@/lib/signal';
import * as screenLib from '@/lib/screen';
import { patchRecording } from '@/lib/api';
import type { ProblemReason } from '@/lib/problem';
import { buildSyncReport, unrecordedShareText } from '@/lib/sync-report';
import { takeCheck } from '@/lib/take-words';
import { bytesPerHour, presetById } from '@/lib/quality';
import { JOURNAL_FLOOR_MINUTES } from '@/lib/preflight';
import { encodeChunkHeader, type ServerMessage } from '@openmeet/protocol';
import { ChunkReceiver } from '@/lib/chunk-receiver';
import { ChunkRecorder } from '@/lib/recorder';
import { PcmRecorder } from '@/lib/pcm-recorder';
import { CallStage } from '@/components/CallStage';
import { baseProps } from './helpers/call-stage';

let signalHandlers: Record<string, ((m: any) => void)[]> = {};
let signalSent: any[] = [];
let endGuestRecordingCalled = false;

vi.mock('@/lib/api', () => ({
  getTurnCred: vi.fn().mockResolvedValue({ iceServers: [] }),
  getRoom: vi.fn().mockResolvedValue({ slug: 'test-room', expires_at: Date.now() + 10000 }),
  patchRecording: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/lib/host-token', () => ({
  getHostToken: vi.fn().mockReturnValue(null),
}));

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
    start: vi.fn().mockResolvedValue({ getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] }),
    stop: vi.fn(),
    setAudioEnabled: vi.fn(),
    setVideoEnabled: vi.fn(),
    stream: { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] },
  })),
}));

vi.mock('@/lib/peer', () => ({
  PeerConnection: vi.fn().mockImplementation(() => ({
    start: vi.fn(),
    close: vi.fn(),
    setLocalStream: vi.fn(),
    setLocalStreamAfterFirstOffer: vi.fn(),
    createControlChannel: vi.fn(),
    addTransceiver: vi.fn(),
    restartIce: vi.fn(),
    addTrack: vi.fn(),
    removeTrack: vi.fn(),
    replaceAudioTrack: vi.fn(),
    connectionState: 'connected',
    rawConnection: null,
    setPeerCount: vi.fn(),
    whenConnected: vi.fn().mockResolvedValue(undefined),
    sendChat: vi.fn().mockReturnValue(true),
    createRecordingChannel: vi.fn().mockReturnValue({
      readyState: 'open',
      addEventListener: vi.fn(),
      send: vi.fn(),
      close: vi.fn(),
    }),
    createRecordingAudioChannel: vi.fn().mockReturnValue({
      readyState: 'open',
      addEventListener: vi.fn(),
      send: vi.fn(),
      close: vi.fn(),
    }),
  })),
}));

let mediaOptions: any;
vi.mock('@/lib/switchable-media', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/switchable-media')>();
  return {
    ...real,
    SwitchableMedia: class extends real.SwitchableMedia {
      constructor(stream: MediaStream, options: any) {
        super(stream, options);
        mediaOptions = options;
      }
    },
  };
});

// jsdom has no MediaRecorder: pretend the codec probe succeeds and stub the
// backup recorder the guest now starts before waiting for the connection.
vi.mock('@/lib/recorder', async () => {
  const actual = await vi.importActual<typeof import('@/lib/recorder')>('@/lib/recorder');
  return { ...actual, pickRecordingMime: vi.fn().mockReturnValue('video/mp4') };
});

vi.mock('@/lib/backup-recorder', async () => {
  const actual = await vi.importActual<typeof import('@/lib/backup-recorder')>('@/lib/backup-recorder');
  return {
    ...actual,
    BackupRecorder: vi.fn().mockImplementation(() => ({
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(null),
      markFinalized: vi.fn().mockResolvedValue(undefined),
    })),
  };
});

vi.mock('@/hooks/recording-controller', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/recording-controller')>(
    '@/hooks/recording-controller'
  );
  return {
    ...actual,
    startGuestRecording: vi.fn().mockReturnValue({
      recordingId: 'rec-test-1',
      guestRecorder: { totalBytes: 100, stopAndFlush: vi.fn() },
      sender: { lastAckedIdx: 5, drain: vi.fn().mockResolvedValue(true), rebind: vi.fn(), hold: vi.fn(), defer: vi.fn() },
    }),
    endGuestRecording: vi.fn().mockImplementation(async () => {
      endGuestRecordingCalled = true;
      return {
        drained: true,
        backup: new Blob(['backup-bytes']),
        wavBackup: new Blob(['wav-backup-bytes']),
      };
    }),
    startHostRecording: vi.fn().mockImplementation(async () => ({
      recordingId: 'rec-host-1',
      hostStartMs: 1_000_000,
      hostWriter: { fileName: 'host_rec-host-1.mp4', size: 1 },
      guestWriter: { fileName: 'guest_rec-host-1.mp4', size: 1 },
      // Slot 0 was bound from Bob's socket; his name is only known from peer-joined.
      slotPeerIds: new Map([[0, 'p-bob']]),
      receiver: {
        fileName: 'guest_rec-host-1.mp4',
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        receivedFinalized: true,
        isAbandoned: false,
        guestStartHostMs: 1_000_500,
        syncRttMs: 10,
        bytesWritten: 1,
      },
    })),
    endHostRecording: vi.fn().mockResolvedValue({ backup: null }),
    startScreenRecording: vi.fn().mockResolvedValue(undefined),
    resumeHostRecording: vi.fn(),
    collectFileChecks: vi.fn(actual.collectFileChecks),
    syncCallCopies: vi.fn(actual.syncCallCopies),
    bindHostGuestChannel: vi.fn(actual.bindHostGuestChannel),
    bindHostAudioChannel: vi.fn(actual.bindHostAudioChannel),
    bindHostScreenChannel: vi.fn(actual.bindHostScreenChannel),
  };
});

vi.mock('@/lib/take-journal', async () => {
  const actual = await vi.importActual<typeof import('@/lib/take-journal')>('@/lib/take-journal');
  return { ...actual, findTakeJournals: vi.fn().mockResolvedValue([]) };
});

vi.mock('@/lib/take-lock', () => ({
  isTakeLockHeld: vi.fn().mockResolvedValue(false),
}));

vi.mock('@/lib/take-recovery', () => ({
  saveRecoveredTake: vi.fn(),
}));

vi.mock('@/lib/fs-writer', async () => {
  const actual = await vi.importActual<typeof import('@/lib/fs-writer')>('@/lib/fs-writer');
  return { ...actual, pickRecordingDirectory: vi.fn() };
});

vi.mock('@/lib/sync-report', async () => {
  const actual = await vi.importActual<typeof import('@/lib/sync-report')>('@/lib/sync-report');
  return {
    ...actual,
    buildSyncReport: vi.fn(actual.buildSyncReport),
  };
});

vi.mock('@/lib/take-words', async () => {
  const actual = await vi.importActual<typeof import('@/lib/take-words')>('@/lib/take-words');
  return { ...actual, takeCheck: vi.fn(actual.takeCheck) };
});

function fakeDirectory() {
  const writtenFiles = new Map<string, { data: Uint8Array; closed: boolean }>();
  const dir = {
    getFileHandle: vi.fn().mockImplementation((name: string) => {
      let writtenData = new Uint8Array(0);
      let closed = false;
      const writable = {
        write: vi.fn().mockImplementation(({ data }: { data: any }) => {
          writtenData = new Uint8Array(data);
          return Promise.resolve();
        }),
        close: vi.fn().mockImplementation(() => {
          closed = true;
          writtenFiles.set(name, { data: writtenData, closed });
          return Promise.resolve();
        }),
      };
      return Promise.resolve({ name, createWritable: vi.fn().mockResolvedValue(writable) });
    }),
  };
  return { dir, writtenFiles };
}

function emitSignal(type: string, payload: any) {
  for (const handler of signalHandlers[type] ?? []) {
    handler(payload);
  }
}

/** A joined guest whose capture the host has just started. */
async function recordingGuest() {
  const { result } = renderHook(() => useRoom('xyz-test-room'));
  const fakeStream = {
    getTracks: () => [],
    getAudioTracks: () => [{ kind: 'audio' }],
    getVideoTracks: () => [{ kind: 'video' }],
  } as unknown as MediaStream;
  await act(async () => {
    await result.current.join(fakeStream, 'Guest Alice');
  });
  act(() => {
    emitSignal('role-assigned', {
      type: 'role-assigned',
      role: 'guest',
      peerId: 'p-guest',
      ordinal: 2,
      peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
      recording: false,
    });
  });
  await act(async () => {
    emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 'rec-x', kind: 'camera', filename: 'host_rec-x.mp4' });
  });
  return result;
}

const stopTake = () =>
  act(async () => {
    emitSignal('recording-stop', { type: 'recording-stop', from: 'host', recordingId: 'rec-x' });
  });

/** The real handles carry the pre-started backup; the default mock drops it. */
function handlesWithBackup(sender: Record<string, unknown> = {}) {
  vi.mocked(startGuestRecording).mockImplementationOnce(
    (args) =>
      ({
        recordingId: 'rec-x',
        guestRecorder: { totalBytes: 100, stopAndFlush: vi.fn() },
        sender: { lastAckedIdx: 5, drain: vi.fn().mockResolvedValue(true), rebind: vi.fn(), hold: vi.fn(), defer: vi.fn(), ...sender },
        backup: args.backup,
      }) as never
  );
}

const lastBackup = () =>
  vi.mocked(BackupRecorder).mock.results.at(-1)!.value as { markFinalized: ReturnType<typeof vi.fn> };

describe('guest recording lifecycle in useRoom', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    endGuestRecordingCalled = false;
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('endRecording is a no-op for a guest outside recording-stop/leave', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));

    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Guest Alice');
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-guest',
        ordinal: 2,
        peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
        recording: false,
      });
    });

    await act(async () => {
      emitSignal('recording-started', {
        type: 'recording-started',
        from: 'host',
        recordingId: 'rec-test-1',
        kind: 'camera',
        filename: 'guest_rec-test-1.mp4',
      });
    });

    expect(result.current.state.role).toBe('guest');
    expect(result.current.state.peerRecording).toBe(true);

    // Call endRecording directly (as a guest outside recording-stop / leave)
    await act(async () => {
      await result.current.endRecording();
    });

    // It should be a no-op for the guest
    expect(endGuestRecordingCalled).toBe(false);
    expect(result.current.state.phase).not.toBe('finalizing');
    expect(result.current.state.phase).not.toBe('done');

    // When the host sends recording-stop, endGuestRecording should be executed
    await act(async () => {
      emitSignal('recording-stop', {
        type: 'recording-stop',
        from: 'host',
        recordingId: 'rec-test-1',
      });
    });

    expect(endGuestRecordingCalled).toBe(true);
    expect(result.current.state.phase).toBe('done');
  });

  it('a guest take driven to its end sends neither recording-started nor recording-completed', async () => {
    const result = await recordingGuest();
    vi.mocked(endGuestRecording).mockResolvedValueOnce({
      drained: false,
      backup: new Blob(['backup-bytes']),
      wavBackup: new Blob(['wav-backup-bytes']),
    });
    await stopTake();
    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.drained).toBe(false);
    expect(result.current.state.backupBlobUrl).toBe('blob:mock-url');
    expect(result.current.state.wavBackupBlobUrl).toBe('blob:mock-url');
    expect(signalSent).not.toContainEqual(
      expect.objectContaining({ type: 'recording-started' })
    );
    expect(signalSent).not.toContainEqual(
      expect.objectContaining({ type: 'recording-completed' })
    );
  });

  it('a guest take gathers no file checks: the checks belong to the host report', async () => {
    const result = await recordingGuest();
    await stopTake();
    expect(result.current.state.phase).toBe('done');
    expect(vi.mocked(collectFileChecks)).not.toHaveBeenCalled();
  });

  it('clears disconnect banner when peer rejoins', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));

    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Guest Alice');
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-guest',
        ordinal: 2,
        peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
        recording: false,
      });
    });

    // Start recording from host
    await act(async () => {
      emitSignal('recording-started', {
        type: 'recording-started',
        from: 'host',
        recordingId: 'rec-test-2',
        kind: 'camera',
        filename: 'guest_rec-test-2.mp4',
      });
    });

    expect(result.current.state.phase).toBe('recording');

    // Host drops
    act(() => {
      emitSignal('peer-left', {
        type: 'peer-left',
        peerId: 'p-host',
      });
    });

    expect(result.current.state.recordingError).toBe(
      'The host is no longer connected. This browser is still recording you, and the host can get this part if they come back. To stop recording, press Leave.'
    );
    expect(result.current.state.recordingError).not.toContain('End & save');

    // Host rejoins
    act(() => {
      emitSignal('peer-joined', {
        type: 'peer-joined',
        peerId: 'p-host',
        displayName: 'Host',
        ordinal: 1,
        role: 'host',
      });
    });

    expect(result.current.state.recordingError).toBeNull();
  });

  it('keeps done phase and backup link when host leaves after a take', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));

    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Guest Alice');
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-guest',
        ordinal: 2,
        peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
        recording: false,
      });
    });

    await act(async () => {
      emitSignal('recording-started', {
        type: 'recording-started',
        from: 'host',
        recordingId: 'rec-test-3',
        kind: 'camera',
        filename: 'guest_rec-test-3.mp4',
      });
    });

    // Recording stops normally
    await act(async () => {
      emitSignal('recording-stop', {
        type: 'recording-stop',
        from: 'host',
        recordingId: 'rec-test-3',
      });
    });

    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.backupBlobUrl).toBe('blob:mock-url');
    expect(result.current.state.wavBackupBlobUrl).toBe('blob:mock-url');
    expect(result.current.state.backupBytes).toBe('backup-bytes'.length);
    expect(result.current.state.wavBackupBytes).toBeGreaterThan(0);

    // Host leaves after the take
    act(() => {
      emitSignal('peer-left', {
        type: 'peer-left',
        peerId: 'p-host',
      });
    });

    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.backupBlobUrl).toBe('blob:mock-url');
    expect(result.current.state.wavBackupBlobUrl).toBe('blob:mock-url');
  });
  it('a recording guest that gets a new host take ends its current take first', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;
    await act(async () => {
      await result.current.join(fakeStream, 'Guest Alice');
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-guest',
        ordinal: 2,
        peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
        recording: false,
      });
    });
    const started = (id: string) => ({ type: 'recording-started', from: 'host', recordingId: id, kind: 'camera', filename: `host_${id}.mp4` });
    await act(async () => {
      emitSignal('recording-started', started('take-1'));
    });
    expect(endGuestRecordingCalled).toBe(false);
    // A second host take (e.g. a host tab that took over) must end the first one.
    await act(async () => {
      emitSignal('recording-started', started('take-2'));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(endGuestRecordingCalled).toBe(true);
    // A resumed host announces the SAME take again. The guest is already in it,
    // so the id it remembered suppresses a restart that would split its file.
    await act(async () => {
      emitSignal('recording-started', started('take-2'));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(vi.mocked(endGuestRecording)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(2);
  });

  it('ignores a repeat of the host take it is already following', async () => {
    const result = await recordingGuest();
    expect(result.current.state.phase).toBe('recording');

    await act(async () => {
      emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 'rec-x', kind: 'camera', filename: 'host_rec-x.mp4' });
      await new Promise((r) => setTimeout(r, 0));
    });

    // Still the same take: no end-of-take (which would put the guest on 'done')
    // and no second start.
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.backupBlobUrl).toBeNull();
    expect(vi.mocked(endGuestRecording)).not.toHaveBeenCalled();
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(1);
  });

  it('a guest that joined mid-take learns the host id from the acks and ignores its repeat', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;
    await act(async () => {
      await result.current.join(fakeStream, 'Guest Alice');
    });

    let onHostTakeId: ((id: string) => void) | undefined;
    vi.mocked(startGuestRecording).mockImplementationOnce((args) => {
      onHostTakeId = args.onHostTakeId;
      return {
        recordingId: 'rec-x',
        guestRecorder: { totalBytes: 100, stopAndFlush: vi.fn() },
        sender: { lastAckedIdx: 5, drain: vi.fn().mockResolvedValue(true), rebind: vi.fn(), hold: vi.fn(), defer: vi.fn() },
      } as never;
    });

    // Joined mid-take: no recording-started ever reached this socket, so the
    // catch-up path begins the take and the host's id has to come from an ack.
    await act(async () => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-guest',
        ordinal: 2,
        peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
        recording: true,
      });
    });
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(1);
    expect(onHostTakeId).toBeTypeOf('function');

    onHostTakeId!('host-take-9');
    await act(async () => {
      emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 'host-take-9', kind: 'camera', filename: 'host_host-take-9.mp4' });
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(result.current.state.phase).toBe('recording');
    expect(vi.mocked(endGuestRecording)).not.toHaveBeenCalled();
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(1);
  });

  it('learns the host take id from role-assigned before any ack, ignores its repeat, and splits on a new id', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;
    await act(async () => {
      await result.current.join(fakeStream, 'Guest Alice');
    });

    await act(async () => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-guest',
        ordinal: 2,
        peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
        recording: true,
        take: { id: 'take-1', ended: false },
      });
    });
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(1);

    await act(async () => {
      emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 'take-1', kind: 'camera', filename: 'host_take-1.mp4' });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(vi.mocked(endGuestRecording)).not.toHaveBeenCalled();
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(1);

    const seqBefore = result.current.state.peerRecordingSeq;
    await act(async () => {
      emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 'take-2', kind: 'camera', filename: 'host_take-2.mp4' });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(vi.mocked(endGuestRecording)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(2);
    expect(result.current.state.peerRecordingSeq).toBe(seqBefore + 1);
  });

  it('follows the take when the host id is not a short string, so its repeat still follows', async () => {
    await recordingGuest();
    // Neither a non-string nor an over-long id is remembered, so a repeat of it
    // restarts the guest exactly as the take did the first time.
    for (const recordingId of [7, 'x'.repeat(65)]) {
      for (let i = 0; i < 2; i++) {
        await act(async () => {
          emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId, kind: 'camera', filename: 'host_x.mp4' });
          await new Promise((r) => setTimeout(r, 0));
        });
      }
    }
    expect(vi.mocked(endGuestRecording)).toHaveBeenCalledTimes(4);
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(5);
  });

  it('ignores a repeat of a host take whose id is exactly 64 characters', async () => {
    await recordingGuest();
    const id64 = 'r'.repeat(64);
    await act(async () => {
      emitSignal('recording-started', {
        type: 'recording-started',
        from: 'host',
        recordingId: id64,
        kind: 'camera',
        filename: 'host_64.mp4',
      });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(2);

    // Repeat of the 64-character id: suppressed while in the take
    await act(async () => {
      emitSignal('recording-started', {
        type: 'recording-started',
        from: 'host',
        recordingId: id64,
        kind: 'camera',
        filename: 'host_64.mp4',
      });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(2);
  });

  it('handles hostile recordingId inputs from recording-started without throwing or corrupting state', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;
    await act(async () => {
      await result.current.join(fakeStream, 'Guest Alice');
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-guest',
        ordinal: 2,
        peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
        recording: false,
      });
    });

    const hostileValues = [
      true,
      ['bad-array'],
      null,
      undefined,
      1e308,
      NaN,
      -999,
      '',
      { obj: 1 },
      'bad\nid\n"quotes"\'more\'',
    ];

    for (const val of hostileValues) {
      await act(async () => {
        emitSignal('recording-started', {
          type: 'recording-started',
          from: 'host',
          recordingId: val,
          kind: 'camera',
          filename: 'host.mp4',
        });
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(result.current.state.phase).toBe('recording');
    }
  });

  it('a malformed host id does not suppress a take when no id is remembered yet', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;
    await act(async () => {
      await result.current.join(fakeStream, 'Guest Alice');
    });
    await act(async () => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-guest',
        ordinal: 2,
        peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
        recording: true,
      });
    });
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(1);

    // Nothing is remembered yet, so a malformed id must not match the empty
    // memory and pass itself off as the take already in progress.
    await act(async () => {
      emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 7, kind: 'camera', filename: 'host_x.mp4' });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(2);
    expect(result.current.state.phase).toBe('recording');
  });

  it('a recording guest ignores a recording-started that is not stamped from the host', async () => {
    await recordingGuest();

    // A different id, so the repeat guard cannot answer for the sender gate.
    await act(async () => {
      emitSignal('recording-started', { type: 'recording-started', from: 'guest', recordingId: 'rec-injected', kind: 'camera', filename: 'host_rec-injected.mp4' });
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(vi.mocked(endGuestRecording)).not.toHaveBeenCalled();
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(1);
  });

  it('starts a new take for a repeated id once the guest is no longer in that take', async () => {
    const result = await recordingGuest();
    await stopTake();
    expect(result.current.state.phase).toBe('done');

    // The guest stopped, so the remembered id protects nothing: a host that
    // announces the same take again is starting capture, and the guest follows.
    await act(async () => {
      emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 'rec-x', kind: 'camera', filename: 'host_rec-x.mp4' });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(2);
    expect(result.current.state.phase).toBe('recording');
  });

  it('a recording host whose guest leaves has the guest in leftInTake, no alert, and a take that goes on', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;
    await act(async () => {
      await result.current.join(fakeStream, 'Host Hana');
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [],
        recording: false,
      });
    });
    act(() => {
      emitSignal('peer-joined', { type: 'peer-joined', peerId: 'p-bob', displayName: 'Bob', ordinal: 2, role: 'guest' });
    });
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');

    // A host never follows its own broadcast; recording-started is for guests.
    await act(async () => {
      emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 'rec-host-1', kind: 'camera', filename: 'host_rec-host-1.mp4' });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(vi.mocked(startGuestRecording)).not.toHaveBeenCalled();

    act(() => {
      emitSignal('peer-left', { type: 'peer-left', peerId: 'p-bob', role: 'guest' });
    });

    expect(result.current.state.leftInTake).toEqual([{ peerId: 'p-bob', name: 'Bob', recorded: true, lost: false }]);
    expect(result.current.state.recordingError).toBeNull();
    expect(result.current.state.phase).toBe('recording');

    // End the take so unmounting does not close the mocked writers.
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('counts a guest’s own markers, so pressing M visibly lands', async () => {
    const result = await recordingGuest();
    act(() => result.current.addMarker(''));
    expect(signalSent).toContainEqual({ type: 'marker', label: '' });
    expect(result.current.state.markers).toHaveLength(1);

    // Each take counts from zero, as the host's does.
    await stopTake();
    await act(async () => {
      emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 'rec-y', kind: 'camera', filename: 'host_rec-y.mp4' });
    });
    expect(result.current.state.markers).toHaveLength(0);
  });

  it('asks the Room to set whether one guest is recorded', async () => {
    const result = await recordingGuest();
    act(() => result.current.setPeerRecorded('p-guest', false));
    expect(signalSent).toContainEqual({ type: 'peer-recorded', peerId: 'p-guest', recorded: false });
  });

  it('never marks a guest backup finalized: the host copy is not known to be saved', async () => {
    handlesWithBackup();
    await recordingGuest();
    await stopTake();
    expect(lastBackup().markFinalized).not.toHaveBeenCalled();
  });

  describe('a guest whose crash copy is lost', () => {
    const warnOfTake = () => vi.mocked(BackupRecorder).mock.calls.at(-1)![0].onWarn!;
    const startNext = () =>
      act(async () => {
        emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 'rec-y', kind: 'camera', filename: 'host_rec-y.mp4' });
      });

    it('is told until the next take starts', async () => {
      const result = await recordingGuest();
      expect(result.current.state.unprotectedRecording).toBe(false);
      act(() => warnOfTake()('Backup lives in memory only.', 'no-crash-copy'));
      expect(result.current.state).toMatchObject({ unprotectedRecording: true, recordingReason: 'no-crash-copy' });
      await stopTake();
      await startNext();
      expect(result.current.state).toMatchObject({ phase: 'recording', unprotectedRecording: false });
    });

    it('is not told it of the next take when the last one’s storage answers late', async () => {
      const result = await recordingGuest();
      const late = warnOfTake();
      await stopTake();
      await startNext();
      act(() => late('Backup lives in memory only.', 'no-crash-copy'));
      expect(result.current.state).toMatchObject({ recordingError: null, unprotectedRecording: false });
    });

    it('is no longer unprotected once the take is over: the next one can leave this guest out', async () => {
      const result = await recordingGuest();
      act(() => warnOfTake()('Backup lives in memory only.', 'no-crash-copy'));
      await stopTake();
      expect(result.current.state).toMatchObject({ phase: 'done', unprotectedRecording: false });
    });

    it.each(['disk-full', 'not-reaching-host', 'own-screen'] as const)('goes on being told of %s as well', async (red) => {
      const result = await recordingGuest();
      act(() => warnOfTake()('Something red.', red));
      act(() => warnOfTake()('Backup lives in memory only.', 'no-crash-copy'));
      expect(result.current.state).toMatchObject({ recordingError: 'Something red.', recordingReason: red, unprotectedRecording: true });
    });

    it('is told nothing of it by a warning of another kind', async () => {
      const result = await recordingGuest();
      act(() => warnOfTake()('Something.', 'guest-part'));
      expect(result.current.state.unprotectedRecording).toBe(false);
    });
  });

  // endRecording is memoised once per room, so reading state inside it saw the
  // mount-time peer list — empty — and every guest came out unnamed.
  it('names guests in the host report by who is in the room now, not at mount', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;
    await act(async () => {
      await result.current.join(fakeStream, 'Host Hana');
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [],
        recording: false,
      });
    });
    act(() => {
      emitSignal('peer-joined', { type: 'peer-joined', peerId: 'p-bob', displayName: 'Bob', ordinal: 2, role: 'guest' });
    });
    await act(async () => {
      await result.current.startRecording();
    });
    await act(async () => {
      await result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.summary?.fileList).toContainEqual(
      expect.objectContaining({
        name: 'guest_rec-host-1.mp4',
        kind: 'video',
        participant: 'Bob',
      })
    );
    expect(result.current.state.summary?.integrity).toEqual({ ok: true, text: 'Every file is complete.' });
  });
});

describe('host backup after a take in useRoom', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.clearAllMocks());

  /**
   * Starts one host take and stops before End & save, so a test can watch the
   * take while it is still recording. `extra` is spread into the handles
   * startHostRecording returns.
   */
  async function startHostTake(
    extra: Record<string, unknown> = {},
    peers: { peerId: string; ordinal: number; role: string; displayName: string | null }[] = [
      { peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Guest' },
    ]
  ) {
    const backup = { stop: vi.fn().mockResolvedValue(new Blob(['b'])), markFinalized: vi.fn().mockResolvedValue(undefined) };
    const wavBackup = { stop: vi.fn().mockResolvedValue(null), markFinalized: vi.fn().mockResolvedValue(undefined) };
    const screenBackup = { markFinalized: vi.fn().mockResolvedValue(undefined) };
    const hostWriter = { close: vi.fn().mockResolvedValue(undefined) };
    const hostWavWriter = { close: vi.fn().mockResolvedValue(undefined) };
    let onError: (e: unknown) => void = () => {};
    let recordingId = '';
    vi.mocked(startHostRecording).mockImplementationOnce(async (args) => {
      recordingId = args.recordingId;
      onError = args.onError ?? onError;
      return {
        recordingId: args.recordingId,
        backup,
        wavBackup,
        screenBackups: [screenBackup],
        hostWriter,
        hostWavWriter,
        hostStartMs: Date.now(),
        ...extra,
      } as never;
    });
    const { result, unmount } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;
    await act(async () => {
      await result.current.join(fakeStream, 'Host Hana');
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers,
        recording: false,
      });
    });
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    return { backup, wavBackup, screenBackup, hostWriter, unmount, result, recordingId, onError };
  }

  /**
   * Runs one host take. `during` gets the recorder's onError and the hook's
   * result; `after` runs in its own act while the take is still recording, so
   * it sees the state an earlier act queued.
   */
  async function hostTake(
    during?: (
      onError: (e: unknown) => void,
      hook: { current: ReturnType<typeof useRoom> }
    ) => void | Promise<void>,
    extra: Record<string, unknown> = {},
    peers: { peerId: string; ordinal: number; role: string; displayName: string | null }[] = [
      { peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Guest' },
    ],
    after?: () => void
  ) {
    const started = await startHostTake(extra, peers);
    if (during) await act(async () => { await during(started.onError, started.result); });
    if (after) await act(async () => after());
    await act(async () => {
      await started.result.current.endRecording();
    });
    expect(started.result.current.state.phase).toBe('done');
    return started;
  }

  it("hands the host's display name to the recording so the host's files can carry it", async () => {
    await hostTake();
    expect(vi.mocked(startHostRecording).mock.calls.at(-1)?.[0].hostName).toBe('Host Hana');
  });

  it('leaves the first guest file out of the summary when no guest channel was bound', async () => {
    const { result } = await hostTake(undefined, {
      hostStartMs: 1_000_000,
      hostWriter: { fileName: 'host_rec-host-1.mp4' },
      guestWriter: { fileName: 'guest_rec-host-1.mp4' },
      channelRef: { current: null },
      receiver: { digestHex: async () => '', bytesWritten: 0 },
    });

    expect(result.current.state.summary?.fileList.map((f) => f.name)).toEqual(['host_rec-host-1.mp4']);
    expect(result.current.state.summary?.guests).toBeUndefined();
    const warnings = result.current.state.summary?.warnings ?? [];
    expect(warnings.filter((w) => /WAV master|Clock sync|Integrity not verified/.test(w))).toEqual([]);
  });

  it("leaves the host's audio master out of the summary, with no command for it, when it got no samples", async () => {
    const { result } = await hostTake(undefined, {
      hostStartMs: 1_000_000,
      hostWriter: { fileName: 'host_rec-host-1.mp4' },
      hostWavWriter: { fileName: 'host_rec-host-1.wav' },
      hostPcm: { totalBytes: 0 },
      guestWriter: { fileName: 'guest_rec-host-1.mp4' },
      channelRef: { current: null },
      receiver: { digestHex: async () => '', bytesWritten: 0 },
    });

    const summary = result.current.state.summary;
    expect(summary?.fileList.map((f) => f.name)).toEqual(['host_rec-host-1.mp4']);
    expect(summary?.commands.filter((c) => c.cmd.includes('.wav'))).toEqual([]);
  });

  it.each(['NotAllowedError', 'SecurityError'])(
    'asks for a folder again after the browser refused to write to the one it had (%s)',
    async (name) => {
      const folder = fakeDirectory().dir;
      const { result } = await startHostTake({ dir: folder });
      expect(result.current.state.folderName).toBe('your folder');
      await act(async () => {
        await result.current.endRecording();
      });
      act(() => {
        result.current.newTake();
      });

      vi.mocked(startHostRecording).mockRejectedValueOnce(Object.assign(new Error('denied'), { name }));
      await act(async () => {
        await result.current.startRecording();
      });
      expect(vi.mocked(startHostRecording).mock.calls.at(-1)![0].dir).toBe(folder);
      expect(result.current.state.recordingError).toBe(
        'Permission to write to that folder was denied. Press Record again and choose a folder you own.'
      );

      await act(async () => {
        await result.current.startRecording();
      });
      expect(vi.mocked(startHostRecording).mock.calls.at(-1)![0].dir).toBeUndefined();

      await act(async () => {
        await result.current.endRecording();
      });
    }
  );

  it('stays silent when the folder prompt is dismissed before a take', async () => {
    const { result } = await startHostTake();
    await act(async () => {
      await result.current.endRecording();
    });
    act(() => {
      result.current.newTake();
    });

    vi.mocked(startHostRecording).mockRejectedValueOnce(
      Object.assign(new Error('cancelled'), { name: 'AbortError' })
    );
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.recordingError).toBeNull();
    expect(result.current.state.phase).not.toBe('recording');
  });

  it('keeps the folder when a take fails for a reason other than refused access', async () => {
    const folder = fakeDirectory().dir;
    const { result } = await startHostTake({ dir: folder });
    await act(async () => {
      await result.current.endRecording();
    });
    act(() => {
      result.current.newTake();
    });

    vi.mocked(startHostRecording).mockRejectedValueOnce(
      Object.assign(new Error('full'), { name: 'DiskFullError' })
    );
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.recordingError).toBe(
      'Disk full — recording stopped. Free up space, then press End & save to keep what was recorded.'
    );

    await act(async () => {
      await result.current.startRecording();
    });
    expect(vi.mocked(startHostRecording).mock.calls.at(-1)![0].dir).toBe(folder);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  /** The take notes a fake journal owns, in the shape take.json holds. */
  function fakeNotes() {
    return {
      room: 'xyz-test-room',
      recordingId: 'rec-host-1',
      take: 1,
      hostStartMs: 1_000_000,
      files: [] as { file: string; kind: 'camera' | 'wav' | 'screen'; slot?: number; key?: string; who?: string }[],
      backups: [],
      markers: [] as { atMs: number; label: string; from: 'host' | 'guest' | 'producer'; name?: string }[],
    };
  }

  /** Stands in for the browser-storage journal: note() edits the notes in place. */
  const fakeJournal = (notes: ReturnType<typeof fakeNotes>) => ({
    notes,
    note: (change: (n: typeof notes) => void) => change(notes),
    finish: vi.fn().mockResolvedValue(undefined),
    file: () => ({
      append: vi.fn(),
      commit: vi.fn().mockResolvedValue(undefined),
      position: vi.fn().mockResolvedValue(null),
      parts: vi.fn().mockResolvedValue([]),
      dead: false,
    }),
  });

  /** The slot-0 receiver the mocked startHostRecording hands a host take. */
  const guestReceiver = (fileName: string) => ({
    fileName,
    digestHex: async () => 'abc',
    senderSha256: 'abc',
    receivedFinalized: true,
    isAbandoned: false,
    bytesWritten: 1,
    answerResume: vi.fn(),
  });

  // The handles say whether this browser could keep a crash copy; the call has
  // to show it, and the take after it must start from a clean slate.
  it('starts with unprotectedRecording false before a take', () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    expect(result.current.state.unprotectedRecording).toBe(false);
  });

  it('mirrors the handles when a take has no crash copy', async () => {
    const { result } = await hostTake(undefined, { unprotected: true });
    expect(result.current.state.unprotectedRecording).toBe(true);
  });

  it('is not marked unprotected when the take has a journal', async () => {
    const { result } = await hostTake(undefined, { journal: { note: vi.fn(), finish: vi.fn(), notes: { files: [] } } });
    expect(result.current.state.unprotectedRecording).toBe(false);
  });

  it('says in the take’s own line when one file’s crash copy stops part-way', async () => {
    const journal = { note: vi.fn(), finish: vi.fn(), notes: { files: [] }, dead: false };
    const { result } = await startHostTake({ journal });
    const warn = vi.mocked(startHostRecording).mock.calls[0]![0].onWarn!;

    // A warning of another kind, with the crash copy alive, is only a banner.
    act(() => warn('Some files were late.', 'guest-part'));
    expect(result.current.state.recordingError).toBe('Some files were late.');
    expect(result.current.state.unprotectedRecording).toBe(false);

    // The receiver's words when a commit never answers: the journal lives on.
    act(() => warn('Crash protection stopped for this take — browser storage would not take it.', 'no-crash-copy'));
    expect(journal.dead).toBe(false);
    expect(result.current.state.unprotectedRecording).toBe(true);

    // The banner is shared; the status line outlives the next message.
    act(() => warn('Local storage is unavailable — backup lives in memory only.'));
    expect(result.current.state.unprotectedRecording).toBe(true);
    await act(async () => {
      await result.current.endRecording();
    });
  });

  // Nothing else holds the host's own track after a crash.
  it('says it too when the host’s own Backup falls back to memory', async () => {
    const { result } = await startHostTake({ journal: { note: vi.fn(), finish: vi.fn(), notes: { files: [] }, dead: false } });
    const warn = vi.mocked(startHostRecording).mock.calls[0]![0].onWarn!;
    act(() => warn('Storage write failed — backup is continuing in memory only.', 'no-crash-copy'));
    expect(result.current.state).toMatchObject({ unprotectedRecording: true, recordingReason: 'no-crash-copy' });
    await act(async () => {
      await result.current.endRecording();
    });
  });

  describe.each(['disk-full', 'not-reaching-host', 'own-screen'] as const)('a take with a red problem, %s', (red) => {
    it.each(['no-crash-copy', 'no-wav', 'send-later-refused'] as const)('keeps it when %s comes second, and has both', async (quiet) => {
      const { result } = await startHostTake({ journal: { note: vi.fn(), finish: vi.fn(), notes: { files: [] }, dead: false } });
      const warn = vi.mocked(startHostRecording).mock.calls[0]![0].onWarn!;
      const second = quiet === 'no-crash-copy' ? { unprotectedRecording: true } : { quietProblems: { [quiet]: 'Something quiet.' } };
      act(() => warn('Something red.', red));
      act(() => warn('Something quiet.', quiet));
      expect(result.current.state).toMatchObject({ recordingError: 'Something red.', recordingReason: red, ...second });
      // The next red one takes its place, and not that of the quiet one.
      act(() => warn('Something else.', 'guest-part'));
      expect(result.current.state).toMatchObject({ recordingError: 'Something else.', recordingReason: 'guest-part', ...second });
      await act(async () => {
        await result.current.endRecording();
      });
    });
  });

  it('starts the next take without what was said quietly of the last one', async () => {
    const { result } = await hostTake(() => vi.mocked(startHostRecording).mock.calls.at(-1)![0].onWarn!('No audio file.', 'no-wav'));
    expect(result.current.state).toMatchObject({ recordingReason: 'no-wav', quietProblems: { 'no-wav': 'No audio file.' } });
    act(() => result.current.newTake());
    await act(async () => void (await result.current.startRecording()));
    expect(result.current.state.recordingReason).toBeNull();
    expect(result.current.state.quietProblems).toEqual({});
    await act(async () => {
      await result.current.endRecording();
    });
  });

  /** One whole take in which this one warning came. */
  const doneAfter = async (text: string, reason?: ProblemReason, who?: string) =>
    (
      await hostTake(() => vi.mocked(startHostRecording).mock.calls.at(-1)![0].onWarn!(text, reason, who))
    ).result.current.state;

  it.each(['disconnected', 'removed', 'host-gone'] as const)('drops an alert that asked to keep the take once it is saved: %s', async (reason) => {
    expect(await doneAfter('Press End & save.', reason)).toMatchObject({
      recordingError: null,
      recordingReason: null,
      recordingWho: null,
    });
  });

  it.each([
    ['guest-part', 'The connection to the room ended. Press'],
    ['disk-full', undefined],
    ['no-crash-copy', undefined],
    [undefined, undefined],
  ] as const)('keeps every other alert after the save: %s, about %s', async (reason, who) => {
    const text = `${who ?? 'The connection to the room ended.'} Press End & save to keep this recording.`;
    expect(await doneAfter(text, reason, who)).toMatchObject({
      recordingError: text,
      recordingReason: reason ?? 'failed',
      recordingWho: who ?? null,
    });
  });

  it('puts back the whole problem that a folder alert replaced', async () => {
    const { result } = await hostTake(() =>
      vi.mocked(startHostRecording).mock.calls.at(-1)![0].onWarn!('A file is missing.', 'guest-part', 'Gita')
    );
    const missing = { recordingError: 'A file is missing.', recordingReason: 'guest-part', recordingWho: 'Gita' };
    expect(result.current.state).toMatchObject(missing);

    for (const name of ['NotAllowedError', 'NotFoundError']) {
      vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(Object.assign(new Error('no'), { name }));
      await act(async () => result.current.chooseFolder());
      expect(result.current.state).toMatchObject({ recordingReason: 'folder', recordingWho: null });
    }
    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce(fakeDirectory().dir as never);
    await act(async () => result.current.chooseFolder());
    expect(result.current.state).toMatchObject(missing);
  });

  it('reads a dead crash copy from the journal whatever the warning says', async () => {
    const journal = { note: vi.fn(), finish: vi.fn(), notes: { files: [] }, dead: false };
    const { result } = await startHostTake({ journal });
    const warn = vi.mocked(startHostRecording).mock.calls[0]![0].onWarn!;
    journal.dead = true;
    act(() => warn('Local storage is unavailable — backup lives in memory only.'));
    expect(result.current.state.unprotectedRecording).toBe(true);
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('ignores a crash-copy warning that arrives after its take has ended', async () => {
    const journal = { note: vi.fn(), finish: vi.fn(), notes: { files: [] }, dead: false };
    const { result } = await hostTake(undefined, { journal });
    const warn = vi.mocked(startHostRecording).mock.calls[0]![0].onWarn!;
    const before = result.current.state.recordingError;
    act(() => warn('Crash protection stopped for this take — browser storage would not take it.', 'no-crash-copy'));
    expect(result.current.state.recordingError).toBe(before);
    expect(result.current.state.unprotectedRecording).toBe(false);
  });

  it('clears the unprotected flag when the next take starts', async () => {
    const { result } = await hostTake(undefined, { unprotected: true });
    expect(result.current.state.unprotectedRecording).toBe(true);
    act(() => {
      result.current.newTake();
    });
    expect(result.current.state.unprotectedRecording).toBe(false);
  });

  // The harness's video track has no getSettings, so the take is measured at
  // the 1080p default: the host's own backup plus three guests, for ten minutes.
  const floor = (bytesPerHour(presetById('1080p'), 2) * 4 * JOURNAL_FLOOR_MINUTES) / 60;

  /** jsdom has no navigator.storage; these tests give it one for a single take. */
  function stubStorage(estimate: () => Promise<StorageEstimate>) {
    Object.defineProperty(navigator, 'storage', { value: { estimate }, configurable: true });
    return () => {
      delete (navigator as { storage?: unknown }).storage;
    };
  }

  // No storage API at all (jsdom's state, and older builds): an answer that
  // does not exist is no promise of a crash copy, and the take still records.
  it('starts the take without a journal when the browser has no storage API', async () => {
    await hostTake();
    expect(vi.mocked(startHostRecording).mock.calls[0]?.[0]?.journal).toBe(false);
  });

  it('starts the take without a journal when browser storage is short', async () => {
    const restore = stubStorage(vi.fn().mockResolvedValue({ quota: floor - 1, usage: 0 }));
    try {
      await hostTake();
      expect(vi.mocked(startHostRecording).mock.calls[0]?.[0]?.journal).toBe(false);
    } finally {
      restore();
    }
  });

  it('keeps the journal when the free quota holds the floor', async () => {
    const restore = stubStorage(vi.fn().mockResolvedValue({ quota: floor, usage: 0 }));
    try {
      await hostTake();
      expect(vi.mocked(startHostRecording).mock.calls[0]?.[0]?.journal).toBe(true);
    } finally {
      restore();
    }
  });

  it('records without a journal when the storage question never answers', async () => {
    const restore = stubStorage(vi.fn().mockReturnValue(new Promise<StorageEstimate>(() => {})));
    try {
      await hostTake();
      expect(vi.mocked(startHostRecording).mock.calls[0]?.[0]?.journal).toBe(false);
    } finally {
      restore();
    }
  });

  it('records without a journal when the storage estimate rejects', async () => {
    const restore = stubStorage(vi.fn().mockRejectedValue(new Error('no storage')));
    try {
      await hostTake();
      expect(vi.mocked(startHostRecording).mock.calls[0]?.[0]?.journal).toBe(false);
    } finally {
      restore();
    }
  });

  // A full disk makes the errored writer reject its close, so the finalize
  // throws. That used to hold 'finalizing' for good: Leave off, and a toast
  // still promising a save.
  it('leaves finalizing with the error and the backup when saving throws', async () => {
    vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
    const { backup, hostWriter, result } = await hostTake();
    expect(result.current.state.recordingError).toMatch(/^Saving didn’t finish \(disk full\)/);
    expect(result.current.state.finalizingGuests).toEqual([]);
    expect(result.current.state.summary).toBeNull();
    expect(result.current.state.backupBlobUrl).toBe('blob:mock-url');
    expect(backup.markFinalized).not.toHaveBeenCalled();
    expect(hostWriter.close).toHaveBeenCalled();
    // Leave now leaves, without running the failed finalize a second time.
    await act(async () => {
      await result.current.leave();
    });
    expect(endHostRecording).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe('left');
  });

  it('says what a take came to in its entry, and names the side files the folder took', async () => {
    const { dir } = fakeDirectory();
    const { result, recordingId } = await hostTake((_e, hook) => void hook.current.addMarker('intro'), { dir, take: 2 });
    expect(result.current.state.sidecarFiles).toEqual({
      sync: `sync_${recordingId}_take2.json`,
      chapters: `chapters_${recordingId}_take2.txt`,
    });
    const { summary, takes } = result.current.state;
    expect(takes).toEqual([
      {
        take: 2,
        startedAt: expect.any(Number),
        durationMs: expect.any(Number),
        discarded: false,
        folder: 'your folder',
        ...takeCheck(summary!, false),
      },
    ]);
  });

  it('never reads a check of the files that throws as a failed save', async () => {
    vi.mocked(takeCheck).mockImplementationOnce(() => {
      throw new Error('check blew up');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { dir, writtenFiles } = fakeDirectory();
    const { result, recordingId } = await hostTake(undefined, { dir, hostWriter: { fileName: 'host.mp4', size: 1 } });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    expect(result.current.state).toMatchObject({ phase: 'done', recordingError: null });
    expect(result.current.state.summary?.fileList).toHaveLength(1);
    expect(writtenFiles.has(`sync_${recordingId}.json`)).toBe(true);
    expect(result.current.state.takes).toMatchObject([{ take: 1, files: 1, verdict: 'saved', trouble: [] }]);
  });

  it('adds an entry for a take whose save threw, beside the good one before it', async () => {
    const { result } = await hostTake(undefined, { dir: fakeDirectory().dir });
    act(() => result.current.newTake());
    const second = { recordingId: 'rec-2', take: 2, hostStartMs: Date.now(), dir: { name: 'Podcast' } };
    vi.mocked(startHostRecording).mockResolvedValueOnce(second as never);
    vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
    await act(async () => void (await result.current.startRecording()));
    await act(async () => void (await result.current.endRecording()));
    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.summary).toBeNull();
    expect(result.current.state.takes).toEqual([
      expect.objectContaining({ take: 1 }),
      {
        take: 2,
        startedAt: second.hostStartMs,
        durationMs: expect.any(Number),
        discarded: false,
        folder: 'Podcast',
        files: 0,
        verdict: 'failed',
        trouble: [],
        // The guest of this take has no file.
        stillMissing: [{ who: null, own: false, kind: null, endedEarly: false }],
      },
    ]);
  });

  it('adds no entry for a take that never started', async () => {
    vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
    const { result } = await hostTake(undefined, { hostStartMs: undefined });
    expect(result.current.state.takes).toEqual([]);
  });

  // Every file is closed, so the crash copy has nothing left to prove. Its
  // removal must not hold the take in 'finalizing'.
  it('finishes the crash journal on a clean take without waiting for the removal', async () => {
    let settle!: () => void;
    let settled = false;
    const finish = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = () => {
            settled = true;
            resolve();
          };
        })
    );
    const { result } = await hostTake(undefined, { journal: { finish, notes: { files: [] } } });
    expect(finish).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    expect(result.current.state.phase).toBe('done');
    settle();
  });

  // The call sits before the report work on purpose: a throw later in the try
  // must not leave a journal behind for a take whose files all closed.
  it('finishes the crash journal before a later step throws', async () => {
    const finish = vi.fn().mockResolvedValue(undefined);
    const receiver = {
      fileName: 'guest_x.mp4',
      digestHex: async () => 'abc',
      senderSha256: 'abc',
      receivedFinalized: true,
      isAbandoned: false,
      bytesWritten: 1,
      answerResume: vi.fn(),
      get guestStartHostMs(): null {
        throw new Error('report blew up');
      },
    };
    const { result } = await hostTake(undefined, { journal: { finish, notes: { files: [] } }, receiver });
    expect(finish).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.recordingError).toMatch(/^Saving didn’t finish \(report blew up\)/);
  });

  it('offers a take again whose crash copy stayed for a short guest file, when a later step throws', async () => {
    const markEnded = vi.fn().mockResolvedValue(undefined);
    const receiver = {
      fileName: 'guest_x.mp4',
      digestHex: async () => 'abc',
      bytesWritten: 1,
      answerResume: vi.fn(),
      get guestStartHostMs(): null {
        throw new Error('report blew up');
      },
    };
    const { result } = await hostTake(undefined, { journal: { markEnded, flushNotes: vi.fn(), notes: { files: [{ short: true }], backups: [] } }, receiver });
    expect(markEnded).toHaveBeenCalledTimes(1);
    expect(result.current.state.resumeOffer).toMatchObject({ canResume: false, failed: 'Error: report blew up' });
  });

  // A file that did not close is the one case the crash copy is still worth
  // something, so the lobby can offer what did get committed.
  it('keeps the crash journal when a file could not be closed', async () => {
    vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
    const finish = vi.fn().mockResolvedValue(undefined);
    const { result } = await hostTake(undefined, { journal: { finish, flushNotes: vi.fn(), notes: { files: [], backups: [] } } });
    expect(finish).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.recordingError).toMatch(/^Saving didn’t finish \(disk full\)/);
  });

  // A reload is the crash the journal exists for: the take is still open, so
  // the copy must stay exactly as best-effort closes find it.
  it('leaves the crash journal alone when the page hides mid-take', async () => {
    const finish = vi.fn().mockResolvedValue(undefined);
    await startHostTake({ journal: { finish } });
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(finish).not.toHaveBeenCalled();
  });

  it('leaves the crash journal alone when the tab unmounts mid-take', async () => {
    const finish = vi.fn().mockResolvedValue(undefined);
    const { unmount } = await startHostTake({ journal: { finish } });
    unmount();
    expect(finish).not.toHaveBeenCalled();
  });

  it('keeps the crash journal and warns when a resumed guest file stayed short', async () => {
    const DECISION_11 =
      "Part of a guest's recording is missing in your folder. This browser still has a copy. In this room's lobby, press Save to folder and choose the same folder.";
    for (const extra of [
      { shortFiles: new Set(['guest_rec.mp4']) },
      { resumedScreens: [{ file: 'guest_screen_rec.mp4', bytes: 100, short: true }] },
      { journal: undefined },
    ]) {
      const finish = vi.fn().mockResolvedValue(undefined);
      const markEnded = vi.fn().mockResolvedValue(undefined);
      const written = new Map<string, string>();
      const dir = {
        getFileHandle: async (name: string) => ({
          name,
          createWritable: async () => {
            let text = '';
            return {
              write: async (d: { data: string | Blob | ArrayBuffer | ArrayBufferView }) => {
                text = typeof d.data === 'string' ? d.data : text;
              },
              close: async () => {
                written.set(name, text);
              },
            };
          },
        }),
      };
      const hasJournal = !('journal' in extra);
      const { result } = await hostTake(undefined, {
        dir,
        ...(hasJournal ? { journal: { finish, markEnded, notes: { files: [] } } } : { journal: undefined, shortFiles: new Set(['guest_rec.mp4']) }),
        ...(hasJournal ? extra : {}),
      });
      if (hasJournal) {
        expect(finish).not.toHaveBeenCalled();
        expect(markEnded).toHaveBeenCalledTimes(1);
        expect(result.current.state.summary?.warnings).toContain(DECISION_11);
        // Every file that is there can be complete: only this line says that the take is not whole.
        expect(result.current.state.summary?.lost).toContain(DECISION_11);
        expect(result.current.state.takes[0]).toMatchObject({ verdict: 'attention' });
        const syncJson = [...written.entries()].find(([n]) => n.startsWith('sync_'))?.[1] ?? '';
        expect(syncJson).not.toContain(DECISION_11);
      } else {
        expect(result.current.state.summary?.warnings).not.toContain(DECISION_11);
      }
    }
  });

  it('keeps the crash journal on a second crash when only the file note holds short: true', async () => {
    const finish = vi.fn().mockResolvedValue(undefined);
    const markEnded = vi.fn().mockResolvedValue(undefined);
    await hostTake(undefined, {
      journal: {
        finish,
        markEnded,
        notes: { files: [{ file: 'guest_rec.mp4', kind: 'camera', short: true }] },
      },
    });
    expect(finish).not.toHaveBeenCalled();
    expect(markEnded).toHaveBeenCalledTimes(1);
  });

  it('finishes the crash journal and does not markEnded on a clean take', async () => {
    const finish = vi.fn().mockResolvedValue(undefined);
    const markEnded = vi.fn().mockResolvedValue(undefined);
    await hostTake(undefined, {
      shortFiles: new Set(),
      resumedScreens: [],
      journal: { finish, markEnded, notes: { files: [] } },
    });
    expect(finish).toHaveBeenCalledTimes(1);
    expect(markEnded).not.toHaveBeenCalled();
  });

  it('reaches done without waiting for a markEnded that never settles', async () => {
    // Removal that must fail this test: awaiting h.journal.markEnded() in useRoom.ts.
    const finish = vi.fn().mockResolvedValue(undefined);
    const markEnded = vi.fn(() => new Promise<void>(() => {}));
    const { result } = await hostTake(undefined, {
      shortFiles: new Set(['guest_rec.mp4']),
      journal: { finish, markEnded, notes: { files: [] } },
    });
    expect(markEnded).toHaveBeenCalledTimes(1);
    expect(finish).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe('done');
  });

  it('marks the host’s camera, WAV, and screen backups when its take finalized normally', async () => {
    const { backup, wavBackup, screenBackup } = await hostTake();
    expect(backup.markFinalized).toHaveBeenCalled();
    expect(wavBackup.markFinalized).toHaveBeenCalled();
    expect(screenBackup.markFinalized).toHaveBeenCalled();
  });

  it('keeps the host’s camera, WAV, and screen backups when a write failed during the take', async () => {
    const { backup, wavBackup, screenBackup } = await hostTake((onError) => onError(new Error('disk went away')));
    expect(backup.markFinalized).not.toHaveBeenCalled();
    expect(wavBackup.markFinalized).not.toHaveBeenCalled();
    expect(screenBackup.markFinalized).not.toHaveBeenCalled();
  });

  // What each of them says on the screen is not what keeps the copy.
  it.each<ProblemReason>(['disconnected', 'own-tracks', 'own-screen', 'guest-part', 'guest-screen-name', 'guest-failed', 'failed', 'no-crash-copy', 'no-wav', 'send-later-refused'])(
    'keeps the host’s backups after a take with a problem of any kind: %s',
    async (reason) => {
      const { backup, wavBackup, screenBackup } = await hostTake(() =>
        vi.mocked(startHostRecording).mock.calls.at(-1)![0].onWarn!('Something.', reason)
      );
      for (const b of [backup, wavBackup, screenBackup]) expect(b.markFinalized).not.toHaveBeenCalled();
    }
  );

  // Nothing warned, so nothing was drawn: the flag alone says that these Backups are the only other copy.
  it('keeps the host’s backups, and asks before the tab closes, after a take that was never protected', async () => {
    vi.mocked(endHostRecording).mockResolvedValueOnce({ backup: new Blob(['b']) });
    const { backup, wavBackup, screenBackup, result } = await hostTake(undefined, {
      dir: fakeDirectory().dir,
      unprotected: true,
    });
    expect(result.current.state.recordingError).toBeNull();
    for (const b of [backup, wavBackup, screenBackup]) expect(b.markFinalized).not.toHaveBeenCalled();
    expect(result.current.state.heldInTab).toBe(true);
  });

  it('marks the backups of a protected take that follows one that was not', async () => {
    const { result } = await hostTake(undefined, { unprotected: true });
    const next = { stop: vi.fn().mockResolvedValue(new Blob(['b'])), markFinalized: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(startHostRecording).mockImplementationOnce(
      async (args) => ({ recordingId: args.recordingId, backup: next, hostStartMs: Date.now() }) as never
    );
    // Straight from the saved take, without going back to the call first.
    await act(async () => result.current.startRecording());
    expect(result.current.state).toMatchObject({ phase: 'recording', unprotectedRecording: false });
    await act(async () => result.current.endRecording());
    expect(next.markFinalized).toHaveBeenCalled();
  });

  it('keeps the warning about a crash copy that was lost while the take started', async () => {
    const { result } = await startHostTake({
      get resumed() {
        vi.mocked(startHostRecording).mock.calls.at(-1)![0].onWarn!('Backup lives in memory only.', 'no-crash-copy');
        return undefined;
      },
    });
    expect(result.current.state).toMatchObject({ phase: 'recording', unprotectedRecording: true });
    await act(async () => result.current.endRecording());
  });

  it('keeps the host’s backups, and asks before the tab closes, after trouble the call screen reported during the take', async () => {
    vi.mocked(endHostRecording).mockResolvedValueOnce({ backup: new Blob(['b']) });
    const { backup, wavBackup, screenBackup, result } = await hostTake((_onError, hook) => hook.current.markTakeTrouble(), {
      dir: fakeDirectory().dir,
    });
    for (const b of [backup, wavBackup, screenBackup]) expect(b.markFinalized).not.toHaveBeenCalled();
    expect(result.current.state.sidecarFiles).not.toBeNull();
    expect(result.current.state.heldInTab).toBe(true);
  });

  it('keeps the host’s backups when a guest’s connection dropped and came back during the take', async () => {
    const guest = () => vi.mocked(PeerConnection).mock.calls.at(-1)![0];
    const { backup, wavBackup, screenBackup, result } = await hostTake(
      () => guest().onConnectionStateChange?.('disconnected'),
      {},
      undefined,
      () => guest().onConnectionStateChange?.('connected')
    );
    expect(result.current.state.connectionWarning).toBeNull();
    for (const b of [backup, wavBackup, screenBackup]) expect(b.markFinalized).not.toHaveBeenCalled();
  });

  const leaves = (peerId: string, reason = 'disconnect') =>
    emitSignal('peer-left', { type: 'peer-left', peerId, role: 'guest', reason });
  const joins = (peerId: string, displayName: string, extra: Record<string, unknown> = {}) =>
    emitSignal('peer-joined', { type: 'peer-joined', peerId, displayName, ordinal: 9, role: 'guest', ...extra });
  const person = (peerId: string, displayName: string | null, extra: Record<string, unknown> = {}) => ({
    peerId, ordinal: 2, role: 'guest', displayName, ...extra,
  });

  it.each([
    ['the only guest leaves', [person('p-sam', 'Sam')], ['p-sam']],
    ['a Present-only device is the last to leave', [person('p-tv', 'Sam’s laptop', { companion: true })], ['p-tv']],
    // Both in one tick: no render comes between them.
    ['two guests leave together', [person('p-sam', 'Sam'), person('p-ana', 'Ana')], ['p-sam', 'p-ana']],
  ])('keeps the host’s backups when %s during the take', async (_, people, ids) => {
    const { backup, wavBackup, screenBackup } = await hostTake(() => ids.forEach((id) => leaves(id)), {}, people);
    for (const b of [backup, wavBackup, screenBackup]) expect(b.markFinalized).not.toHaveBeenCalled();
  });

  it('keeps the host’s backup when the last guest leaves while the take is being saved', async () => {
    let saved!: (v: { backup: Blob }) => void;
    vi.mocked(endHostRecording).mockReturnValueOnce(new Promise((resolve) => (saved = resolve)));
    const { result, backup } = await startHostTake();
    let ended!: Promise<void>;
    act(() => {
      ended = result.current.endRecording();
    });
    act(() => leaves('p-guest'));
    expect(result.current.state.phase).toBe('finalizing');
    expect(result.current.state.leftInTake).toEqual([]);
    await act(async () => {
      saved({ backup: new Blob(['b']) });
      await ended;
    });
    expect(result.current.state.phase).toBe('done');
    expect(backup.markFinalized).not.toHaveBeenCalled();
  });

  it.each([
    ['one of two guests leaves', () => leaves('p-sam')],
    ['somebody this page never knew leaves', () => leaves('p-stranger')],
  ])('marks the host’s backup as before when %s', async (_, during) => {
    const { backup } = await hostTake(during, {}, [person('p-sam', 'Sam'), person('p-ana', 'Ana')]);
    expect(backup.markFinalized).toHaveBeenCalled();
  });

  it('lists who left the take in order: who was recorded, who only lost connection, and no Present-only device', async () => {
    const { result } = await startHostTake({}, [
      person('p-sam', 'Sam'),
      person('p-ana', 'Ana'),
      person('p-out', 'Lee', { notRecorded: true }),
      person('p-pat', 'Pat', { role: 'producer' }),
      person('p-none', null),
      person('p-tv', 'Sam’s laptop', { companion: true }),
    ]);
    act(() => emitSignal('recording-capability', { type: 'recording-capability', from: 'guest', fromPeerId: 'p-ana', mp4: false, wav: true }));
    act(() => {
      leaves('p-sam');
      leaves('p-ana', 'leave');
      leaves('p-out', 'removed');
      leaves('p-pat');
      leaves('p-none');
      leaves('p-tv');
      leaves('p-stranger');
    });
    expect(result.current.state.leftInTake).toEqual([
      { peerId: 'p-sam', name: 'Sam', recorded: true, lost: true },
      { peerId: 'p-ana', name: 'Ana', recorded: false, lost: false },
      { peerId: 'p-out', name: 'Lee', recorded: false, lost: false },
      { peerId: 'p-pat', name: 'Pat', recorded: false, lost: true },
      { peerId: 'p-none', name: '', recorded: true, lost: true },
    ]);
    expect(result.current.state.phase).toBe('recording');
    await act(async () => { await result.current.endRecording(); });
  });

  it('takes a person who is back off the list by name, and lists them once when they leave again', async () => {
    const { result } = await startHostTake({}, [person('p-sam', 'Sam'), person('p-ana', 'Ana')]);
    const names = () => result.current.state.leftInTake.map((p) => p.name);
    act(() => { leaves('p-sam'); leaves('p-ana'); });
    expect(names()).toEqual(['Sam', 'Ana']);
    act(() => joins('p-sam2', 'Sam'));
    expect(names()).toEqual(['Ana']);
    act(() => leaves('p-sam2'));
    expect(names()).toEqual(['Ana', 'Sam']);
    // The host's own reconnect lists who is here now.
    act(() => emitSignal('role-assigned', {
      type: 'role-assigned', role: 'host', peerId: 'p-host2', ordinal: 5, peers: [person('p-ana2', 'Ana')], recording: true,
    }));
    expect(names()).toEqual(['Sam']);
    await act(async () => { await result.current.endRecording(); });
  });

  it('does not list a person whose new connection came before their old one closed', async () => {
    const { result } = await startHostTake({}, [person('p-sam', 'Sam')]);
    act(() => joins('p-sam2', 'Sam'));
    act(() => leaves('p-sam'));
    expect(result.current.state.leftInTake).toEqual([]);
    await act(async () => { await result.current.endRecording(); });
  });

  it('lists a person who left although their own Present-only device, under the same name, stayed or joined', async () => {
    const { result } = await startHostTake({}, [person('p-sam', 'Sam'), person('p-tv', 'Sam', { companion: true })]);
    act(() => leaves('p-sam'));
    act(() => joins('p-tv2', 'Sam', { companion: true }));
    expect(result.current.state.leftInTake.map((p) => p.peerId)).toEqual(['p-sam']);
    await act(async () => { await result.current.endRecording(); });
  });

  it('starts the next take with nobody in leftInTake', async () => {
    const { result } = await startHostTake();
    act(() => leaves('p-guest'));
    expect(result.current.state.leftInTake).toHaveLength(1);
    await act(async () => { await result.current.endRecording(); });
    expect(result.current.state.leftInTake).toEqual([]);
    act(() => result.current.newTake());
    await act(async () => { await result.current.startRecording(); });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.leftInTake).toEqual([]);
    await act(async () => { await result.current.endRecording(); });
  });

  it('promises nobody is picked up once the room closed the host’s tab, and still keeps the backup', async () => {
    const { result, backup } = await startHostTake();
    act(() => leaves('p-guest'));
    const { onFatalClose } = vi.mocked(SignalClient).mock.calls.at(-1)![0];
    act(() => onFatalClose?.(4006, 'replaced'));
    const { phase, remotePeers, leftInTake, recordingError } = result.current.state;
    render(createElement(CallStage, { ...baseProps, phase: 'recording' as const, remotePeers, leftInTake, recordingError }));
    expect(phase).toBe('recording');
    expect(screen.queryByText(/picked up automatically/)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Everyone else left' })).toBeNull();
    expect(screen.getByText('The connection to the room ended. Press End & save to keep this recording.')).toBeInTheDocument();
    await act(async () => { await result.current.endRecording(); });
    expect(backup.markFinalized).not.toHaveBeenCalled();
  });

  it.each([4001, 4006, 4007])('knows no connection any more once the room closed the tab (%i), whatever one says later', async (code) => {
    const { result } = await startHostTake();
    const guest = vi.mocked(PeerConnection).mock.calls.at(-1)![0];
    act(() => guest.onConnectionStateChange?.('connected'));
    expect(result.current.state.links).toEqual({ 'p-guest': { up: true, lostAt: null } });
    const { onFatalClose } = vi.mocked(SignalClient).mock.calls.at(-1)![0];
    act(() => onFatalClose?.(code, ''));
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.links).toEqual({});
    act(() => guest.onConnectionStateChange?.('disconnected'));
    act(() => guest.onConnectionStateChange?.('failed'));
    expect(result.current.state.links).toEqual({});
    await act(async () => { await result.current.endRecording(); });
  });

  it('does not count trouble reported while the take is being saved', async () => {
    let saved!: (v: { backup: Blob }) => void;
    vi.mocked(endHostRecording).mockReturnValueOnce(new Promise((resolve) => (saved = resolve)));
    const { result, backup } = await startHostTake();
    let ended!: Promise<void>;
    act(() => {
      ended = result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('finalizing');
    result.current.markTakeTrouble();
    await act(async () => {
      saved({ backup: new Blob(['b']) });
      await ended;
    });
    expect(result.current.state.phase).toBe('done');
    expect(backup.markFinalized).toHaveBeenCalled();
  });

  it('marks backups when a silent-mic warning was shown during the take', async () => {
    const { backup, wavBackup, screenBackup, result } = await hostTake(() => mediaOptions.onMicWarning('silent'));
    expect(result.current.state.micWarning).toBe('silent');
    expect(backup.markFinalized).toHaveBeenCalled();
    expect(wavBackup.markFinalized).toHaveBeenCalled();
    expect(screenBackup.markFinalized).toHaveBeenCalled();
  });

  it('sets the links to the host’s Backups with their sizes when a take finishes, until the next take', async () => {
    vi.mocked(endHostRecording).mockResolvedValueOnce({
      backup: new Blob(['bbb']),
      wavBackup: new Blob(['ww']),
    });
    const { result } = await hostTake();
    const links = { backupBlobUrl: 'blob:mock-url', wavBackupBlobUrl: 'blob:mock-url' };
    expect(result.current.state).toMatchObject({ ...links, backupBytes: 3, wavBackupBytes: 2 });
    act(() => result.current.newTake());
    const none = { backupBlobUrl: null, wavBackupBlobUrl: null, backupBytes: null, wavBackupBytes: null };
    expect(result.current.state).toMatchObject(none);
  });

  it('gives the size of the one Backup that is left after a save that failed', async () => {
    vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
    const { result } = await hostTake(undefined, {
      backup: { markFinalized: vi.fn(), stop: vi.fn().mockResolvedValue(new Blob(['bbbb'])) },
      wavBackup: { markFinalized: vi.fn(), stop: vi.fn().mockResolvedValue(null) },
    });
    expect(result.current.state).toMatchObject({ backupBlobUrl: 'blob:mock-url', backupBytes: 4, wavBackupBlobUrl: null, wavBackupBytes: null });
  });

  it.each([
    ['saved', false],
    ['failed to save', true],
  ])('links the host’s own shared screens after a take that %s, and lets go of what is safe with the next take', async (_how, fails) => {
    vi.mocked(URL.createObjectURL).mockImplementation((b) => `blob:${(b as Blob).size}`);
    if (fails) vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
    const whole = { markFinalized: vi.fn(), wholeOnDisk: true };
    const partly = { markFinalized: vi.fn(), wholeOnDisk: false };
    const { result } = await hostTake(undefined, {
      backup: { stop: vi.fn().mockResolvedValue(new Blob(['c'.repeat(33)])), markFinalized: vi.fn(), wholeOnDisk: true },
      wavBackup: { stop: vi.fn().mockResolvedValue(new Blob(['w'.repeat(44)])), markFinalized: vi.fn(), wholeOnDisk: false },
      screenBackups: [whole, partly],
      screenStops: new Map<unknown, unknown>([
        [whole, Promise.resolve(new Blob(['s'.repeat(11)]))],
        [partly, Promise.resolve(new Blob(['s'.repeat(22)]))],
      ]),
    });
    // No crash copy here: after a save that failed, this tab alone holds what is not whole on the disk.
    expect(result.current.state.lastTakeBackups).toMatchObject([
      ...(fails ? [{ url: 'blob:44', kind: 'wav', tabOnly: true }] : []),
      { url: 'blob:11', kind: 'screen', tabOnly: false },
      { url: 'blob:22', kind: 'screen', tabOnly: true },
    ]);
    act(() => result.current.newTake());
    expect(result.current.state).toMatchObject({ lastTakeBackups: [], backupBlobUrl: null, wavBackupBlobUrl: null });
    expect(result.current.state.earlierTakeBackups.map((f) => f.url)).toEqual(fails ? ['blob:44', 'blob:22'] : []);
    const revoked = vi.mocked(URL.revokeObjectURL).mock.calls.map(([url]) => url);
    expect(new Set(revoked)).toEqual(new Set(fails ? ['blob:11', 'blob:33'] : ['blob:11', 'blob:22']));
  });

  it('the row gets the host file’s size and no digest', async () => {
    const { backup, wavBackup, screenBackup } = await hostTake(undefined, { hostWriter: { size: 2048 } });
    expect(patchRecording).toHaveBeenCalledWith(
      expect.any(String),
      { total_bytes: 2048, status: 'finalized' },
      undefined
    );
    expect(backup.markFinalized).toHaveBeenCalled();
    expect(wavBackup.markFinalized).toHaveBeenCalled();
    expect(screenBackup.markFinalized).toHaveBeenCalled();
  });

  it('a host with no camera file sends no size', async () => {
    await hostTake(undefined, { hostWriter: undefined });
    expect(patchRecording).toHaveBeenCalledWith(
      expect.any(String),
      { status: 'finalized' },
      undefined
    );
  });

  const guestSlot0 = {
    guestWriter: { fileName: 'guest_x.mp4' },
    receiver: { digestHex: async () => 'guest-digest', senderSha256: 'guest-digest', guestStartHostMs: null, syncRttMs: null, bytesWritten: 7 },
  };

  it('a recorded guest’s byte count and digest stay out of the row', async () => {
    await hostTake(undefined, { hostWriter: { size: 2048 }, ...guestSlot0 });
    expect(vi.mocked(patchRecording).mock.calls).toEqual([
      [expect.any(String), { total_bytes: 2048, status: 'finalized' }, undefined],
    ]);
    expect(vi.mocked(patchRecording).mock.calls[0]?.[1]).not.toHaveProperty('sha256');
  });

  it('a host with no camera file sends no size even when a guest was recorded', async () => {
    await hostTake(undefined, { hostWriter: undefined, ...guestSlot0 });
    expect(vi.mocked(patchRecording).mock.calls[0]?.[1]).toStrictEqual({ status: 'finalized' });
  });

  it('the host file sizes are read after the files are flushed and closed', async () => {
    const hostWriter = { size: 0 };
    vi.mocked(endHostRecording).mockImplementationOnce(async () => {
      hostWriter.size = 2048;
      return { backup: null };
    });
    const { backup, wavBackup, screenBackup } = await hostTake(undefined, { hostWriter });
    expect(backup.markFinalized).toHaveBeenCalled();
    expect(wavBackup.markFinalized).toHaveBeenCalled();
    expect(screenBackup.markFinalized).toHaveBeenCalled();
    expect(patchRecording).toHaveBeenCalledWith(
      expect.any(String),
      { total_bytes: 2048, status: 'finalized' },
      undefined
    );
  });

  it('an empty host camera file keeps every host backup', async () => {
    const { backup, wavBackup, screenBackup, result } = await hostTake(undefined, { hostWriter: { size: 0 } });
    expect(backup.markFinalized).not.toHaveBeenCalled();
    expect(wavBackup.markFinalized).not.toHaveBeenCalled();
    expect(screenBackup.markFinalized).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.recordingError).toBeNull();
  });

  it('an empty host WAV keeps every host backup', async () => {
    const { backup, wavBackup, screenBackup } = await hostTake(undefined, { hostWavWriter: { size: 0 } });
    expect(backup.markFinalized).not.toHaveBeenCalled();
    expect(wavBackup.markFinalized).not.toHaveBeenCalled();
    expect(screenBackup.markFinalized).not.toHaveBeenCalled();
  });

  it('an empty host camera file sends total_bytes 0 in metadata PATCH', async () => {
    const { recordingId } = await hostTake(undefined, { hostWriter: { size: 0 } });
    expect(patchRecording).toHaveBeenCalledWith(
      recordingId,
      { total_bytes: 0, status: 'finalized' },
      undefined
    );
  });

  it('an empty screen file does not keep the host backups', async () => {
    const { backup, wavBackup, screenBackup } = await hostTake(undefined, {
      hostWriter: { size: 2048 },
      screenWriters: [{ size: 0, fileName: 'host_screen_x.mp4' }],
    });
    expect(backup.markFinalized).toHaveBeenCalled();
    expect(wavBackup.markFinalized).toHaveBeenCalled();
    expect(screenBackup.markFinalized).toHaveBeenCalled();
  });

  it('a failed metadata PATCH still ends the take with its summary and no error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(patchRecording).mockRejectedValueOnce(new Error('offline'));
    const { result } = await hostTake();
    expect(result.current.state.recordingError).toBeNull();
    expect(result.current.state.summary).not.toBeNull();
    expect(warn).toHaveBeenCalledWith('openMeet: recording metadata save failed', expect.any(Error));
    warn.mockRestore();
  });

  it('a host with no camera file marks backups when WAV master holds bytes', async () => {
    const { backup, wavBackup, screenBackup, recordingId } = await hostTake(undefined, {
      hostWriter: undefined,
      hostWavWriter: { size: 1024 },
    });
    expect(patchRecording).toHaveBeenCalledWith(
      recordingId,
      { status: 'finalized' },
      undefined
    );
    expect(backup.markFinalized).toHaveBeenCalled();
    expect(wavBackup.markFinalized).toHaveBeenCalled();
    expect(screenBackup.markFinalized).toHaveBeenCalled();
  });

  it('keeps the WAV backup of a take that has no WAV file', async () => {
    const { backup, wavBackup } = await hostTake(undefined, { hostWavWriter: undefined });
    expect(backup.markFinalized).toHaveBeenCalled();
    expect(wavBackup.markFinalized).not.toHaveBeenCalled();
  });

  it('an empty WAV master keeps backups even when camera file has bytes', async () => {
    const { backup, wavBackup, screenBackup, recordingId } = await hostTake(undefined, {
      hostWriter: { size: 2048 },
      hostWavWriter: { size: 0 },
    });
    expect(patchRecording).toHaveBeenCalledWith(
      recordingId,
      { total_bytes: 2048, status: 'finalized' },
      undefined
    );
    expect(backup.markFinalized).not.toHaveBeenCalled();
    expect(wavBackup.markFinalized).not.toHaveBeenCalled();
    expect(screenBackup.markFinalized).not.toHaveBeenCalled();
  });

  it('wires getPeerName callback into endHostRecording', async () => {
    await hostTake();
    expect(endHostRecording).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        getPeerName: expect.any(Function),
      })
    );
    const options = vi.mocked(endHostRecording).mock.calls[0]?.[1];
    expect(options?.getPeerName?.('p-guest')).toBe('Guest');
  });

  it('a guest companion starts screen recording on recording-started without camera recording', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeScreenTrack = { kind: 'video', stop: vi.fn(), addEventListener: vi.fn() };
    const fakeScreen = {
      getTracks: () => [fakeScreenTrack],
      getVideoTracks: () => [fakeScreenTrack],
      getAudioTracks: () => [],
    } as unknown as MediaStream;

    const fakeEmptyStream = {
      getTracks: () => [],
      getAudioTracks: () => [],
      getVideoTracks: () => [],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeEmptyStream, 'Companion Alice', false, true, fakeScreen);
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-companion',
        ordinal: 2,
        peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
        recording: false,
      });
    });

    await act(async () => {
      emitSignal('recording-started', {
        type: 'recording-started',
        from: 'host',
        recordingId: 'rec-companion',
        kind: 'camera',
        filename: 'host_rec-companion.mp4',
      });
    });

    expect(startGuestRecording).not.toHaveBeenCalled();
    expect(startScreenRecording).toHaveBeenCalled();
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.takeStartedAt).toEqual(expect.any(Number));

    // The screen backup of a presenter-only device warns on the page, as a camera backup does.
    const handles = vi.mocked(startScreenRecording).mock.calls[0]![0];
    act(() => handles.onWarn!('Local storage is unavailable — backup lives in memory only.'));
    expect(result.current.state.recordingError).toBe('Local storage is unavailable — backup lives in memory only.');
  });

  it('drives a host take to its end with a fake directory, writing sync and chat sidecars and naming both in sidecarFiles', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();

    vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
      recordingId: 'rec-host-sidecars',
      take: 1,
      dir: fakeDir as never,
      hostStartMs: 10_000,
      videoFps: 25,
      hostWriter: { fileName: 'host_rec-host-sidecars.mp4' },
      guestWriter: { fileName: 'guest_rec-host-sidecars.mp4' },
      slotPeerIds: new Map([[0, 'p-guest']]),
      receiver: {
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        senderFrameRate: 24,
        guestStartHostMs: 10_500,
        syncRttMs: 10,
        bytesWritten: 1,
      },
    } as never));

    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Host Ana');
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });

    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');

    act(() => {
      result.current.sendChat('hello from host during take');
    });

    await act(async () => {
      await result.current.endRecording();
    });

    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.sidecarFiles).toEqual({ sync: 'sync_rec-host-sidecars.json', chapters: null });
    expect(result.current.state.recordingError).toBeNull();

    expect(writtenFiles.has('sync_rec-host-sidecars.json')).toBe(true);
    const syncJson = new TextDecoder().decode(writtenFiles.get('sync_rec-host-sidecars.json')?.data);
    const parsedSync = JSON.parse(syncJson);
    expect(parsedSync).toMatchObject({ generatedBy: 'openMeet' });
    expect(parsedSync.frameRate.files.map((f: { file: string }) => f.file)).toEqual([
      'host_rec-host-sidecars.mp4',
      'guest_rec-host-sidecars.mp4',
    ]);
    expect(parsedSync.frameRate.files[0]).toMatchObject({
      file: 'host_rec-host-sidecars.mp4',
      trackFps: 25,
    });
    expect(parsedSync.frameRate.files[0].conform).toContain('host_rec-host-sidecars_cfr.mp4');
    expect(parsedSync.frameRate.files[0].conform).toContain('-vf fps=25 ');
    expect(parsedSync.frameRate.files[1]).toMatchObject({
      file: 'guest_rec-host-sidecars.mp4',
      trackFps: 24,
    });
    expect(parsedSync.frameRate.files[1].conform).toContain('-vf fps=24 ');

    expect(parsedSync.aligned.files).toContainEqual({
      file: 'guest_rec-host-sidecars.mp4',
      padMs: 500,
      cmd: expect.stringContaining('-itsoffset 0.500 '),
    });
    expect(result.current.state.summary?.commands.map((c) => c.label)).toContain(
      'Bob: aligned copy of the video (starts 0.500 s in)'
    );

    expect(writtenFiles.has('chat_rec-host-sidecars.txt')).toBe(true);
    const chatContent = new TextDecoder().decode(writtenFiles.get('chat_rec-host-sidecars.txt')?.data);
    expect(chatContent).toContain('hello from host during take');
    expect(chatContent).toContain('Host Ana');
  });

  it('puts the writers sizes into summary.fileList and sync.json', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();

    const hostWriter = { fileName: 'host_rec-size.mp4', size: 0 };
    const guestWriter = { fileName: 'guest_rec-size.mp4', size: 0 };
    const hostWavWriter = { fileName: 'host_rec-size.wav', size: 0 };
    const screenWriter = { fileName: 'host_screen_rec-size.mp4', size: 0 };

    // The tail lands while the host waits for its guests: sizes are only final once this returns.
    vi.mocked(endHostRecording).mockImplementationOnce(async () => {
      hostWriter.size = 2048;
      guestWriter.size = 512;
      hostWavWriter.size = 44;
      screenWriter.size = 7;
      return { sha256: 'abc', totalBytes: 1, backup: null };
    });

    vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
      recordingId: 'rec-size',
      take: 1,
      dir: fakeDir as never,
      hostStartMs: 10_000,
      videoFps: 25,
      hostWriter,
      guestWriter,
      hostWavWriter,
      screenWriters: [screenWriter],
      slotPeerIds: new Map([[0, 'p-guest']]),
      receiver: {
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        guestStartHostMs: 10_500,
        syncRttMs: 10,
        bytesWritten: 1,
      },
    } as never));

    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Host Ana');
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });

    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');

    await act(async () => {
      await result.current.endRecording();
    });

    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.recordingError).toBeNull();

    expect(result.current.state.summary?.fileList).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'host_rec-size.mp4', bytes: 2048 }),
        expect.objectContaining({ name: 'guest_rec-size.mp4', bytes: 512 }),
        expect.objectContaining({ name: 'host_rec-size.wav', bytes: 44 }),
        expect.objectContaining({ name: 'host_screen_rec-size.mp4', bytes: 7 }),
      ])
    );

    expect(writtenFiles.has('sync_rec-size.json')).toBe(true);
    const syncJson = new TextDecoder().decode(writtenFiles.get('sync_rec-size.json')?.data);
    const parsedSync = JSON.parse(syncJson);
    expect(parsedSync.verification).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: 'host_rec-size.mp4', bytes: 2048 }),
        expect.objectContaining({ file: 'guest_rec-size.mp4', bytes: 512 }),
        expect.objectContaining({ file: 'host_rec-size.wav', bytes: 44 }),
        expect.objectContaining({ file: 'host_screen_rec-size.mp4', bytes: 7 }),
      ])
    );
  });

  it('names both files of a resumed take in the summary and sync.json', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();

    const { result } = await hostTake(undefined, {
      recordingId: 'rec-resume',
      dir: fakeDir as never,
      hostStartMs: 1_000_000,
      resumed: true,
      hostParts: [
        { name: 'host_r.mp4', offsetMs: 0, kind: 'camera' },
        { name: 'host_r_resumed.mp4', offsetMs: 90_000, kind: 'camera' },
      ],
      hostWriter: { fileName: 'host_r_resumed.mp4', size: 2048 },
    });

    expect(result.current.state.summary?.fileList.map((f) => f.name)).toEqual(
      expect.arrayContaining(['host_r_resumed.mp4', 'host_r.mp4'])
    );

    const syncJson = JSON.parse(
      new TextDecoder().decode(writtenFiles.get('sync_rec-resume.json')?.data)
    ) as {
      hostParts: { file: string; offsetMs: number; kind: string }[];
      verification: { file: string }[];
    };
    expect(syncJson.hostParts).toEqual([
      { file: 'host_r.mp4', offsetMs: 0, kind: 'camera' },
      { file: 'host_r_resumed.mp4', offsetMs: 90_000, kind: 'camera' },
    ]);
    expect(syncJson.verification.map((v) => v.file)).toEqual(
      expect.arrayContaining(['host_r_resumed.mp4', 'host_r.mp4'])
    );
  });

  it('marks a guest file that continued after a reload as not verifiable', async () => {
    const { result } = await hostTake(undefined, {
      guestWriter: { fileName: 'guest_rec-r.mp4', size: 512 },
      receiver: {
        fileName: 'guest_rec-r.mp4',
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        receivedFinalized: true,
        isAbandoned: false,
        guestStartHostMs: 1_000_500,
        syncRttMs: 10,
        bytesWritten: 1,
        resumed: true,
      },
    });

    const why =
      'Not verified — this file continued after a browser reload, so no single digest covers it.';
    expect(result.current.state.summary?.guests?.[0]?.integrity).toEqual({ ok: false, text: why });
    expect(result.current.state.summary?.warnings).toContain(why);
    // Only the guest's file was resumed, so the take-level reload line, which
    // is about the host's own track, is not there.
    expect(result.current.state.summary?.warnings.join(' ')).not.toContain(
      "the host's own track is in"
    );
  });

  it('marks an extra guest slot that continued after a reload as not verifiable', async () => {
    const { result } = await hostTake(
      undefined,
      {
        guestWriter: { fileName: 'guest1_rec.mp4', size: 512 },
        receiver: {
          fileName: 'guest1_rec.mp4',
          digestHex: async () => 'abc',
          senderSha256: 'abc',
          receivedFinalized: true,
          isAbandoned: false,
          guestStartHostMs: 1_000_500,
          syncRttMs: 10,
          bytesWritten: 1,
        },
        guestSlots: new Map([['peer-2', 1]]),
        guestReceivers: new Map([
          [
            'peer-2:mp4',
            {
              writer: { fileName: 'guest2_rec-r.mp4', size: 512 },
              receiver: {
                fileName: 'guest2_rec-r.mp4',
                digestHex: async () => 'abc',
                senderSha256: 'abc',
                receivedFinalized: true,
                isAbandoned: false,
                guestStartHostMs: 1_000_500,
                syncRttMs: 10,
                bytesWritten: 1,
                resumed: true,
              },
            },
          ],
        ]),
      },
      [
        { peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Guest 1' },
        { peerId: 'peer-2', ordinal: 3, role: 'guest', displayName: 'Guest 2' },
      ]
    );

    const why =
      'Not verified — this file continued after a browser reload, so no single digest covers it.';
    expect(result.current.state.summary?.guests?.find((g) => g.slot === 1)?.integrity).toEqual({
      ok: false,
      text: why,
    });
    expect(result.current.state.summary?.warnings).toContain(`Guest 2: ${why}`);
  });

  it('finalizes cleanly when reading file sizes fails', async () => {
    vi.mocked(collectFileChecks).mockImplementationOnce(() => {
      throw new Error('size read failed');
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { result } = await hostTake();
      expect(result.current.state.summary).not.toBeNull();
      expect(result.current.state.recordingError).toBeNull();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('finalizes cleanly when collectFileChecks rejects', async () => {
    vi.mocked(collectFileChecks).mockRejectedValueOnce(new Error('checks failed'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { result } = await hostTake();
      expect(result.current.state.summary).not.toBeNull();
      expect(result.current.state.recordingError).toBeNull();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('leaves sidecarFiles: null, phase: "done" and no recordingError when sidecar write fails', async () => {
    const rejectingDir = {
      getFileHandle: vi.fn().mockResolvedValue({
        name: 'sync_rec-host-fail.json',
        createWritable: vi.fn().mockRejectedValue(new Error('disk write failed')),
      }),
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
      recordingId: 'rec-host-fail',
      take: 1,
      dir: rejectingDir as never,
      hostStartMs: 10_000,
      hostWriter: { fileName: 'host_rec-host-fail.mp4' },
      guestWriter: { fileName: 'guest_rec-host-fail.mp4' },
      slotPeerIds: new Map([[0, 'p-guest']]),
      receiver: {
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        guestStartHostMs: 10_500,
        syncRttMs: 10,
        bytesWritten: 1,
      },
    } as never));

    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Host Ana');
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });

    await act(async () => {
      await result.current.startRecording();
    });

    await act(async () => {
      await result.current.endRecording();
    });

    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.sidecarFiles).toBeNull();
    expect(result.current.state.recordingError).toBeNull();
    warnSpy.mockRestore();
  });

  // heldInTab: a file of the last take lives only in this tab, so closing it
  // loses it. A false negative is a silent loss, so each writer has its own case.
  describe('heldInTab after a host take', () => {
    const folder = () => fakeDirectory().dir;
    // A folder that takes no new file, as one the browser went read-only on.
    const refusingFolder = () => ({
      getFileHandle: vi.fn().mockResolvedValue({
        name: 'sync.json',
        createWritable: vi.fn().mockRejectedValue(new Error('disk write failed')),
      }),
    });
    const withBackup = () => vi.mocked(endHostRecording).mockResolvedValueOnce({ backup: new Blob(['b']) });
    // The handles of the take that follows `newTake`: no Backup, unless `extra` gives one.
    const nextTake = (extra: Record<string, unknown> = {}) =>
      vi.mocked(startHostRecording).mockImplementationOnce(
        async (args) =>
          ({
            recordingId: args.recordingId,
            hostStartMs: Date.now(),
            hostWriter: { close: vi.fn().mockResolvedValue(undefined) },
            ...extra,
          }) as never
      );
    const diskWentAway = (onError: (e: unknown) => void) => onError(new Error('disk went away'));
    // A refused sidecar write warns on the console, as it should.
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => vi.mocked(console.warn).mockRestore());

    async function secondTake(result: { current: ReturnType<typeof useRoom> }, extra: Record<string, unknown> = {}) {
      act(() => result.current.newTake());
      nextTake(extra);
      await act(async () => {
        await result.current.startRecording();
      });
      await act(async () => {
        await result.current.endRecording();
      });
    }

    it('is held when the sidecars could not be written to the folder', async () => {
      const { result } = await hostTake(undefined, { dir: refusingFolder() });
      expect(result.current.state.sidecarFiles).toBeNull();
      expect(result.current.state.heldInTab).toBe(true);
    });

    it('is held when the take had trouble and a Backup is the only complete copy', async () => {
      withBackup();
      const { result } = await hostTake(diskWentAway, { dir: folder() });
      expect(result.current.state.sidecarFiles).not.toBeNull();
      expect(result.current.state.heldInTab).toBe(true);
    });

    it('is held when a host file is empty and a Backup is the only complete copy', async () => {
      withBackup();
      const { result } = await hostTake(undefined, { dir: folder(), hostWriter: { size: 0 } });
      expect(result.current.state.sidecarFiles).not.toBeNull();
      expect(result.current.state.heldInTab).toBe(true);
    });

    it('is held when the take had trouble and the shared screen’s Backup is the only one', async () => {
      const sb = { markFinalized: vi.fn(), wholeOnDisk: true };
      const { result } = await hostTake(diskWentAway, {
        dir: folder(),
        screenBackups: [sb],
        screenStops: new Map([[sb, Promise.resolve(new Blob(['s']))]]),
      });
      expect(result.current.state.backupBlobUrl).toBeNull();
      expect(result.current.state.heldInTab).toBe(true);
    });

    it('is not held when the take had trouble but no Backup was made', async () => {
      const { result } = await hostTake(diskWentAway, { dir: folder() });
      expect(result.current.state.backupBlobUrl).toBeNull();
      expect(result.current.state.heldInTab).toBe(false);
    });

    describe('when the take had trouble and its files are in the folder', () => {
      const ALONE: [] = [];
      /** A take with a camera and a WAV file, and a Backup of each. */
      const files = (over: Record<string, unknown> = {}) => {
        const [camera, wav] = [0, 1].map(() => ({ stop: vi.fn().mockResolvedValue(new Blob(['b'])), markFinalized: vi.fn() }));
        vi.mocked(endHostRecording).mockResolvedValueOnce({ backup: new Blob(['b']), wavBackup: new Blob(['w']) });
        return {
          camera,
          wav,
          handles: {
            dir: folder(),
            backup: camera,
            wavBackup: wav,
            screenBackups: [],
            backupFiles: new Map([[camera, 'host.mp4'], [wav, 'host.wav']]),
            hostWriter: { fileName: 'host.mp4', size: 9, close: async () => {} },
            hostWavWriter: { fileName: 'host.wav', size: 9, close: async () => {} },
            ...over,
          },
        };
      };
      const struggled = (_onError: unknown, hook: { current: ReturnType<typeof useRoom> }) => hook.current.markTakeTrouble();

      it('is not held, and the copies stay in the browser all the same', async () => {
        const { camera, wav, handles } = files();
        const { result } = await hostTake(struggled, handles, ALONE);
        expect(result.current.state.takes).toMatchObject([{ verdict: 'checked' }]);
        expect(result.current.state.heldInTab).toBe(false);
        for (const b of [camera, wav]) expect(b!.markFinalized).not.toHaveBeenCalled();
      });

      /** A recorder whose encoder dies in the take: its file holds bytes and ends there. */
      const dying = (onError: (e: unknown) => void) => {
        const mr = { start: () => {} } as unknown as MediaRecorder;
        const recorder = new ChunkRecorder({ stream: {} as MediaStream, mimeType: 'video/mp4', onChunk: () => {}, onError, mrFactory: () => mr });
        recorder.start();
        return { recorder, die: () => mr.onerror!({ error: new Error('encoder') } as never) };
      };

      it.each([
        ['camera', (r: ChunkRecorder) => ({ hostRecorder: r })],
        ['shared screen, which had stopped since,', (r: ChunkRecorder) => ({ screenRecorders: [r] })],
      ])('is held when the recorder of the %s failed in the take, because its Backup holds the rest', async (_what, as) => {
        let say: (e: unknown) => void = () => {};
        const { recorder, die } = dying((e) => say(e));
        const { handles } = files(as(recorder));
        const { result } = await hostTake((onError) => { say = onError; die(); }, handles, ALONE);
        // The file holds bytes, so the report has nothing to say of it.
        expect(result.current.state.takes).toMatchObject([{ verdict: 'checked' }]);
        expect(result.current.state.heldInTab).toBe(true);
      });

      it('is held when the WAV lost a part, and the copies stay, also when nothing else told of trouble', async () => {
        const hostPcm = new PcmRecorder({ stream: {} as MediaStream, onChunk: () => {} });
        hostPcm.failed = true;
        const { camera, wav, handles } = files({ hostPcm });
        const { result } = await hostTake(undefined, handles, ALONE);
        expect(result.current.state.heldInTab).toBe(true);
        for (const b of [camera, wav]) expect(b!.markFinalized).not.toHaveBeenCalled();
      });

      it.each<[string, Record<string, unknown>, Parameters<typeof hostTake>[2]]>([
        ['the WAV has no file there', { hostWavWriter: undefined, backupFiles: new Map() }, ALONE],
        ['the folder refused a part of the camera', { hostWriter: { fileName: 'host.mp4', size: 9, failed: true, close: async () => {} } }, ALONE],
        ['a guest has no file', {}, undefined],
        ['the sync file could not be written', { dir: refusingFolder() }, ALONE],
      ])('is held when %s', async (_why, over, peers) => {
        const { result } = await hostTake(struggled, files(over).handles, peers);
        expect(result.current.state.heldInTab).toBe(true);
      });
    });

    it('is not held after a clean save, though a Backup exists', async () => {
      withBackup();
      const { result } = await hostTake(undefined, { dir: folder() });
      expect(result.current.state.backupBlobUrl).toBe('blob:mock-url');
      expect(result.current.state.heldInTab).toBe(false);
    });

    it('is held when saving threw and a Backup is the only complete copy, also after Leave', async () => {
      vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
      const { result } = await hostTake(undefined, { dir: folder() });
      expect(result.current.state.recordingError).toMatch(/^Saving didn’t finish \(disk full\)/);
      expect(result.current.state.heldInTab).toBe(true);

      await act(async () => {
        await result.current.leave();
      });
      expect(result.current.state.phase).toBe('left');
      expect(result.current.state.heldInTab).toBe(true);
    });

    it('is not held when saving threw before any Backup was made and nothing was held before', async () => {
      vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
      const { result } = await hostTake(undefined, { dir: folder(), backup: { stop: vi.fn().mockResolvedValue(null) } });
      expect(result.current.state.recordingError).toMatch(/^Saving didn’t finish/);
      expect(result.current.state.heldInTab).toBe(false);
    });

    it('stays held when a later save threw and made no Backup, take 1’s sync.json being only in this tab', async () => {
      const { result } = await hostTake(undefined, { dir: refusingFolder() });
      expect(result.current.state.heldInTab).toBe(true);

      vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
      await secondTake(result);
      expect(result.current.state.recordingError).toMatch(/^Saving didn’t finish \(disk full\)/);
      expect(result.current.state.backupBlobUrl).toBeNull();
      expect(result.current.state.heldInTab).toBe(true);
      await act(async () => {
        await result.current.leave();
      });
      expect(result.current.state.heldInTab).toBe(true);
    });

    it('is cleared by the next take once it saves clean', async () => {
      const { result } = await hostTake(undefined, { dir: refusingFolder() });
      expect(result.current.state.heldInTab).toBe(true);

      await secondTake(result, { dir: folder() });
      expect(result.current.state.sidecarFiles).not.toBeNull();
      expect(result.current.state.heldInTab).toBe(false);
    });

    it('is cleared by newTake when take 1’s sidecars were saved on disk', async () => {
      withBackup();
      const { result } = await hostTake(diskWentAway, { dir: folder() });
      expect(result.current.state.heldInTab).toBe(true);

      act(() => result.current.newTake());
      expect(result.current.state.backupBlobUrl).toBeNull();
      expect(result.current.state.heldInTab).toBe(false);
    });

    it('is kept by newTake while take 1’s sync.json lives only in this tab', async () => {
      const { result } = await hostTake(undefined, { dir: refusingFolder() });

      act(() => result.current.newTake());
      expect(result.current.state.heldInTab).toBe(true);
    });
  });

  it('completes take and writes sync sidecar when a malformed chat message is received during the take', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();

    vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
      recordingId: 'rec-host-malformed',
      take: 1,
      dir: fakeDir as never,
      hostStartMs: 10_000,
      hostWriter: { fileName: 'host_rec-host-malformed.mp4', close: vi.fn().mockResolvedValue(undefined) },
      guestWriter: { fileName: 'guest_rec-host-malformed.mp4', close: vi.fn().mockResolvedValue(undefined) },
      slotPeerIds: new Map([[0, 'p-guest']]),
      receiver: {
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        guestStartHostMs: 10_500,
        syncRttMs: 10,
        bytesWritten: 1,
      },
    } as never));

    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Host Ana');
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });

    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');

    act(() => {
      emitSignal('chat', {
        type: 'chat',
        from: 'guest',
        fromName: 'Bob',
        text: 123 as any,
        ts: 11_000,
      });
    });

    await act(async () => {
      await result.current.endRecording();
    });

    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.recordingError).toBeNull();
    expect(result.current.state.messages).toEqual([]);
    expect(writtenFiles.has('sync_rec-host-malformed.json')).toBe(true);
    expect(writtenFiles.has('chat_rec-host-malformed.txt')).toBe(false);
  });

  it('stamps received chat messages with local clock so sender clock cannot skew or omit lines', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    try {
      vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
        recordingId: 'rec-host-clock',
        take: 1,
        dir: fakeDir as never,
        hostStartMs: 10_000,
        hostWriter: { fileName: 'host_rec-host-clock.mp4', close: vi.fn().mockResolvedValue(undefined) },
        guestWriter: { fileName: 'guest_rec-host-clock.mp4', close: vi.fn().mockResolvedValue(undefined) },
        slotPeerIds: new Map([[0, 'p-guest']]),
        receiver: {
          digestHex: async () => 'abc',
          senderSha256: 'abc',
          guestStartHostMs: 10_500,
          syncRttMs: 10,
          bytesWritten: 1,
        },
      } as never));

      const { result } = renderHook(() => useRoom('xyz-test-room'));
      const fakeStream = {
        getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
        getAudioTracks: () => [{ kind: 'audio' }],
        getVideoTracks: () => [{ kind: 'video' }],
      } as unknown as MediaStream;

      await act(async () => {
        await result.current.join(fakeStream, 'Host Ana');
      });

      act(() => {
        emitSignal('role-assigned', {
          type: 'role-assigned',
          role: 'host',
          peerId: 'p-host',
          ordinal: 1,
          peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
          recording: false,
        });
      });

      await act(async () => {
        await result.current.startRecording();
      });
      expect(result.current.state.phase).toBe('recording');

      // Message arriving at 12_000 local time (offset 0:02) with ts far in the past
      nowSpy.mockReturnValue(12_000);
      act(() => {
        emitSignal('chat', {
          type: 'chat',
          from: 'guest',
          fromName: 'Bob',
          text: 'past message',
          ts: 0,
        });
      });

      // Message arriving at 15_000 local time (offset 0:05) with ts far in the future
      nowSpy.mockReturnValue(15_000);
      act(() => {
        emitSignal('chat', {
          type: 'chat',
          from: 'guest',
          fromName: 'Bob',
          text: 'future message',
          ts: 9_999_999_999,
        });
      });

      nowSpy.mockReturnValue(20_000);
      await act(async () => {
        await result.current.endRecording();
      });

      expect(result.current.state.phase).toBe('done');
      expect(writtenFiles.has('chat_rec-host-clock.txt')).toBe(true);
      const chatContent = new TextDecoder().decode(writtenFiles.get('chat_rec-host-clock.txt')?.data);
      expect(chatContent).toBe(
        '[0:02] guest Bob: past message\n' +
        '[0:05] guest Bob: future message\n'
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('drops messages longer than 4000 characters and keeps messages of up to 4000 characters', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [],
      getAudioTracks: () => [],
      getVideoTracks: () => [],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'User');
    });

    act(() => {
      emitSignal('chat', {
        type: 'chat',
        from: 'guest',
        text: 'a'.repeat(4001),
        ts: 1000,
      });
    });
    expect(result.current.state.messages).toHaveLength(0);

    act(() => {
      emitSignal('chat', {
        type: 'chat',
        from: 'guest',
        text: 'b'.repeat(4000),
        ts: 2000,
      });
    });
    expect(result.current.state.messages).toHaveLength(1);
    expect(result.current.state.messages[0]?.text).toHaveLength(4000);
  });

  it('completes take and writes sync sidecar when chat building encounters non-string fromName', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
        recordingId: 'rec-host-chat-err',
        take: 1,
        dir: fakeDir as never,
        hostStartMs: 10_000,
        hostWriter: { fileName: 'host_rec-host-chat-err.mp4', close: vi.fn().mockResolvedValue(undefined) },
        guestWriter: { fileName: 'guest_rec-host-chat-err.mp4', close: vi.fn().mockResolvedValue(undefined) },
        slotPeerIds: new Map([[0, 'p-guest']]),
        receiver: {
          digestHex: async () => 'abc',
          senderSha256: 'abc',
          guestStartHostMs: 10_500,
          syncRttMs: 10,
          bytesWritten: 1,
        },
      } as never));

      const { result } = renderHook(() => useRoom('xyz-test-room'));
      const fakeStream = {
        getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
        getAudioTracks: () => [{ kind: 'audio' }],
        getVideoTracks: () => [{ kind: 'video' }],
      } as unknown as MediaStream;

      await act(async () => {
        await result.current.join(fakeStream, 'Host Ana');
      });

      act(() => {
        emitSignal('role-assigned', {
          type: 'role-assigned',
          role: 'host',
          peerId: 'p-host',
          ordinal: 1,
          peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
          recording: false,
        });
      });

      await act(async () => {
        await result.current.startRecording();
      });
      expect(result.current.state.phase).toBe('recording');

      act(() => {
        emitSignal('chat', {
          type: 'chat',
          from: 'guest',
          fromName: 123 as any,
          text: 'ok',
          ts: 11_000,
        });
      });

      await act(async () => {
        await result.current.endRecording();
      });

      expect(result.current.state.phase).toBe('done');
      expect(result.current.state.recordingError).toBeNull();
      expect(writtenFiles.has('sync_rec-host-chat-err.json')).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('completes take and writes sync sidecar when malformed marker labels are received', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();

    vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
      recordingId: 'rec-host-bad-marker',
      take: 1,
      dir: fakeDir as never,
      hostStartMs: 10_000,
      hostWriter: { fileName: 'host_rec-host-bad-marker.mp4', close: vi.fn().mockResolvedValue(undefined) },
      guestWriter: { fileName: 'guest_rec-host-bad-marker.mp4', close: vi.fn().mockResolvedValue(undefined) },
      slotPeerIds: new Map([[0, 'p-guest']]),
      receiver: {
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        guestStartHostMs: 10_500,
        syncRttMs: 10,
        bytesWritten: 1,
      },
    } as never));

    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Host Ana');
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });

    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');

    act(() => {
      emitSignal('marker', {
        type: 'marker',
        label: { toString: 0 } as any,
        from: 'guest',
      });
      emitSignal('marker', {
        type: 'marker',
        label: { a: 1 } as any,
        from: 'guest',
      });
      emitSignal('marker', {
        type: 'marker',
        label: 'x'.repeat(201),
        from: 'guest',
      });
      emitSignal('marker', {
        type: 'marker',
        label: 'y'.repeat(200),
        from: 'guest',
      });
    });

    await act(async () => {
      await result.current.endRecording();
    });

    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.recordingError).toBeNull();
    expect(result.current.state.markers.map((m) => m.label)).toEqual(['', '', '', 'y'.repeat(200)]);
    expect(writtenFiles.has('sync_rec-host-bad-marker.json')).toBe(true);
  });

  it('allows host own markers after 1000 relayed markers while dropping the 1001st relayed marker', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();

    vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
      recordingId: 'rec-host-1000-markers',
      take: 1,
      dir: fakeDir as never,
      hostStartMs: 10_000,
      hostWriter: { fileName: 'host_rec-host-1000-markers.mp4', close: vi.fn().mockResolvedValue(undefined) },
      guestWriter: { fileName: 'guest_rec-host-1000-markers.mp4', close: vi.fn().mockResolvedValue(undefined) },
      slotPeerIds: new Map([[0, 'p-guest']]),
      receiver: {
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        guestStartHostMs: 10_500,
        syncRttMs: 10,
        bytesWritten: 1,
      },
    } as never));

    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Host Ana');
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });

    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');

    act(() => {
      for (let i = 1; i <= 1001; i++) {
        emitSignal('marker', {
          type: 'marker',
          label: `m-${i}`,
          from: 'guest',
        });
      }
      result.current.addMarker('Host own marker');
    });

    await act(async () => {
      await result.current.endRecording();
    });

    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.markers).toHaveLength(1001);
    expect(result.current.state.markers.some((m) => m.label === 'm-1001')).toBe(false);
    expect(result.current.state.markers.some((m) => m.label === 'Host own marker')).toBe(true);

    const chapters = new TextDecoder().decode(writtenFiles.get('chapters_rec-host-1000-markers.txt')?.data);
    expect(chapters).toContain('Host own marker');
    expect(chapters).not.toContain('m-1001');
  });

  it('keeps a mark that a guest pressed before the stop reached them', async () => {
    const { dir, writtenFiles } = fakeDirectory();
    vi.mocked(endHostRecording).mockImplementationOnce(async () => {
      emitSignal('marker', { type: 'marker', label: 'on its way', from: 'guest' });
      return { backup: null };
    });
    const { recordingId } = await hostTake(undefined, { dir });

    const chapters = new TextDecoder().decode(writtenFiles.get(`chapters_${recordingId}.txt`)?.data);
    expect(chapters).toContain('on its way');
  });

  // The take's own marker list is lost with the tab, so the notes are the only
  // record a recovered take has of what was marked and by whom.
  it('copies a relayed marker into the crash journal notes', async () => {
    const notes = fakeNotes();
    await hostTake(
      () =>
        emitSignal('marker', {
          type: 'marker',
          label: 'one',
          from: 'guest',
          fromName: 'Bob',
        }),
      { journal: fakeJournal(notes) }
    );

    expect(notes.markers).toEqual([
      { atMs: expect.any(Number), label: 'one', from: 'guest', name: 'Bob' },
    ]);
  });

  it('bounds the notes markers without dropping the take’s own', async () => {
    const notes = fakeNotes();
    notes.markers = Array.from({ length: MAX_RELAYED_MARKERS - 1 }, (_, i) => ({
      atMs: i,
      label: `m-${i}`,
      from: 'guest' as const,
    }));
    const { result } = await hostTake(
      () => {
        emitSignal('marker', { type: 'marker', label: 'last', from: 'guest' });
        emitSignal('marker', { type: 'marker', label: 'overflow', from: 'guest' });
      },
      { journal: fakeJournal(notes) }
    );

    expect(notes.markers.map((m) => m.label)).toEqual([
      ...Array.from({ length: MAX_RELAYED_MARKERS - 1 }, (_, i) => `m-${i}`),
      'last',
    ]);
    expect(result.current.state.markers.map((m) => m.label)).toEqual(['last', 'overflow']);
  });

  it('names the guest on the note its camera file opened', async () => {
    const notes = fakeNotes();
    const { dir } = fakeDirectory();
    const channel = { label: 'recording', readyState: 'open', send: vi.fn() } as unknown as RTCDataChannel;

    const { recordingId } = await hostTake(
      () => vi.mocked(PeerConnection).mock.calls.at(-1)![0].onDataChannel?.(channel),
      { dir, journal: fakeJournal(notes) }
    );

    await vi.waitFor(() =>
      expect(notes.files).toEqual([
        {
          file: `guest-guest_${recordingId}.mp4`,
          kind: 'camera',
          slot: 0,
          key: 'p-guest',
          who: 'Guest',
        },
      ])
    );
  });

  it('leaves who off the note while the guest has no name', async () => {
    const notes = fakeNotes();
    const { dir } = fakeDirectory();
    const channel = { label: 'recording', readyState: 'open', send: vi.fn() } as unknown as RTCDataChannel;

    const { recordingId } = await hostTake(
      () => vi.mocked(PeerConnection).mock.calls.at(-1)![0].onDataChannel?.(channel),
      { dir, journal: fakeJournal(notes) },
      [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: null }]
    );

    await vi.waitFor(() =>
      expect(notes.files).toEqual([
        {
          file: `guest_${recordingId}.mp4`,
          kind: 'camera',
          slot: 0,
          key: 'p-guest',
        },
      ])
    );
  });

  it('names the guest on the note its WAV file opened', async () => {
    const notes = fakeNotes();
    const { dir } = fakeDirectory();
    const channel = {
      label: 'recording-audio',
      readyState: 'open',
      send: vi.fn(),
    } as unknown as RTCDataChannel;

    const { recordingId, result } = await hostTake(
      () => vi.mocked(PeerConnection).mock.calls.at(-1)![0].onDataChannel?.(channel),
      { dir, journal: fakeJournal(notes) }
    );

    await vi.waitFor(() =>
      expect(notes.files).toEqual([
        {
          file: `guest-guest_${recordingId}.wav`,
          kind: 'wav',
          key: 'p-guest',
          slot: 0,
          who: 'Guest',
        },
      ])
    );
    expect(result.current.state.recordingError).toBeNull();
  });

  it('names the sharer in the screen note by display name, never by socket id', async () => {
    const notes = fakeNotes();
    const { dir } = fakeDirectory();
    const channel = {
      label: 'recording-screen-1',
      readyState: 'open',
      send: vi.fn(),
      addEventListener: vi.fn(),
    } as unknown as RTCDataChannel;

    const { recordingId, result } = await hostTake(
      () => vi.mocked(PeerConnection).mock.calls.at(-1)![0].onDataChannel?.(channel),
      { dir, journal: fakeJournal(notes) }
    );

    await vi.waitFor(() =>
      expect(notes.files).toEqual([
        {
          file: `guest-guest_screen_${recordingId}.mp4`,
          kind: 'screen',
          segment: 1,
          startedAtMs: expect.any(Number),
          who: 'Guest',
        },
      ])
    );
    expect(result.current.state.recordingError).toBeNull();
  });

  // The host's own marker comes from the button, not a relay, and the notes are
  // the only record a recovered take has of it.
  it('copies the host own marker into the crash journal notes', async () => {
    const notes = fakeNotes();

    await hostTake(
      (_onError, hook) => void hook.current.addMarker('host mark'),
      { journal: fakeJournal(notes) }
    );

    expect(notes.markers).toEqual([
      { atMs: expect.any(Number), label: 'host mark', from: 'host', name: 'Host Hana' },
    ]);
  });

  // A channel can arrive from a peer the room no longer lists. The name is
  // simply unknown then, and the bind still has to run with `who` absent.
  it('leaves who off the note when the socket peer is no longer listed', async () => {
    const notes = fakeNotes();
    const { dir } = fakeDirectory();
    const channel = { label: 'recording', readyState: 'open', send: vi.fn() } as unknown as RTCDataChannel;

    const { recordingId } = await hostTake(
      () => emitSignal('peer-left', { type: 'peer-left', peerId: 'p-guest' }),
      { dir, journal: fakeJournal(notes) },
      undefined,
      () => vi.mocked(PeerConnection).mock.calls.at(-1)![0].onDataChannel?.(channel)
    );

    await vi.waitFor(() =>
      expect(notes.files).toEqual([
        { file: `guest_${recordingId}.mp4`, kind: 'camera', slot: 0, key: 'p-guest' },
      ])
    );
  });

  it('retries buildSyncReport without markers if the first call throws', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
        recordingId: 'rec-host-retry-markers',
        take: 1,
        dir: fakeDir as never,
        hostStartMs: 10_000,
        hostWriter: { fileName: 'host_rec-host-retry-markers.mp4', close: vi.fn().mockResolvedValue(undefined) },
        guestWriter: { fileName: 'guest_rec-host-retry-markers.mp4', close: vi.fn().mockResolvedValue(undefined) },
        slotPeerIds: new Map([[0, 'p-guest']]),
        receiver: {
          digestHex: async () => 'abc',
          senderSha256: 'abc',
          guestStartHostMs: 10_500,
          syncRttMs: 10,
          bytesWritten: 1,
        },
      } as never));

      const { result } = renderHook(() => useRoom('xyz-test-room'));
      const fakeStream = {
        getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
        getAudioTracks: () => [{ kind: 'audio' }],
        getVideoTracks: () => [{ kind: 'video' }],
      } as unknown as MediaStream;

      await act(async () => {
        await result.current.join(fakeStream, 'Host Ana');
      });

      act(() => {
        emitSignal('role-assigned', {
          type: 'role-assigned',
          role: 'host',
          peerId: 'p-host',
          ordinal: 1,
          peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
          recording: false,
        });
      });

      await act(async () => {
        await result.current.startRecording();
      });
      expect(result.current.state.phase).toBe('recording');

      act(() => {
        emitSignal('marker', {
          type: 'marker',
          label: 'marker-to-fail',
          from: 'guest',
        });
      });

      vi.mocked(buildSyncReport).mockImplementationOnce(() => {
        throw new Error('first call with markers threw');
      });

      await act(async () => {
        await result.current.endRecording();
      });

      expect(result.current.state.phase).toBe('done');
      expect(result.current.state.recordingError).toBeNull();
      expect(vi.mocked(buildSyncReport)).toHaveBeenLastCalledWith(
        expect.objectContaining({ markers: [] })
      );
      expect(writtenFiles.has('sync_rec-host-retry-markers.json')).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('carries file sizes into the summary when buildSyncReport retries without markers', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const hostWriter = { fileName: 'host_rec-retry-size.mp4', size: 1024, close: vi.fn().mockResolvedValue(undefined) };
      const guestWriter = { fileName: 'guest_rec-retry-size.mp4', size: 512, close: vi.fn().mockResolvedValue(undefined) };
      vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
        recordingId: 'rec-retry-size',
        take: 1,
        dir: fakeDir as never,
        hostStartMs: 10_000,
        hostWriter,
        guestWriter,
        slotPeerIds: new Map([[0, 'p-guest']]),
        receiver: {
          digestHex: async () => 'abc',
          senderSha256: 'abc',
          guestStartHostMs: 10_500,
          syncRttMs: 10,
          bytesWritten: 1,
        },
      } as never));

      const { result } = renderHook(() => useRoom('xyz-test-room'));
      const fakeStream = {
        getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
        getAudioTracks: () => [{ kind: 'audio' }],
        getVideoTracks: () => [{ kind: 'video' }],
      } as unknown as MediaStream;

      await act(async () => {
        await result.current.join(fakeStream, 'Host Ana');
      });

      act(() => {
        emitSignal('role-assigned', {
          type: 'role-assigned',
          role: 'host',
          peerId: 'p-host',
          ordinal: 1,
          peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
          recording: false,
        });
      });

      await act(async () => {
        await result.current.startRecording();
      });
      expect(result.current.state.phase).toBe('recording');

      act(() => {
        emitSignal('marker', {
          type: 'marker',
          label: 'marker-to-fail',
          from: 'guest',
        });
      });

      vi.mocked(buildSyncReport).mockImplementationOnce(() => {
        throw new Error('first call with markers threw');
      });

      await act(async () => {
        await result.current.endRecording();
      });

      expect(result.current.state.phase).toBe('done');
      expect(result.current.state.recordingError).toBeNull();
      expect(result.current.state.summary?.fileList).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'host_rec-retry-size.mp4', bytes: 1024 }),
          expect.objectContaining({ name: 'guest_rec-retry-size.mp4', bytes: 512 }),
        ])
      );
      expect(writtenFiles.has('sync_rec-retry-size.json')).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('two screen channels arriving together through the call each open their own file', async () => {
    const opened: string[] = [];
    const dir = {
      getFileHandle: async (name: string) => {
        opened.push(name);
        return { name, createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
      },
      removeEntry: async () => {},
    };
    const screenChannel = () =>
      Object.assign(new EventTarget(), { label: 'recording-screen-1', readyState: 'open' }) as unknown as RTCDataChannel;
    const { recordingId } = await hostTake(() => {
      const opts = vi.mocked(PeerConnection).mock.calls.at(-1)![0];
      opts.onDataChannel?.(screenChannel());
      opts.onDataChannel?.(screenChannel());
    }, { dir });
    await vi.waitFor(() =>
      expect(opened.filter((n) => n.includes('_screen_'))).toEqual([
        `guest-guest_screen_${recordingId}.mp4`,
        `guest-guest_screen_${recordingId}_2.mp4`,
      ])
    );
  });

  /** One host take whose writers and receiver let the checks run for real. */
  async function hostTakeWithChecks() {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();
    vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
      recordingId: 'rec-v',
      take: 1,
      dir: fakeDir as never,
      hostStartMs: 10_000,
      hostWriter: { fileName: 'host_rec-v.mp4', size: 100 },
      guestWriter: { fileName: 'guest_rec-v.mp4', size: 50 },
      slotPeerIds: new Map([[0, 'p-guest']]),
      receiver: {
        fileName: 'guest_rec-v.mp4',
        digestHex: async () => 'aaa',
        senderSha256: 'bbb',
        receivedFinalized: true,
        isAbandoned: false,
        isTimedOut: false,
        guestStartHostMs: 10_500,
        syncRttMs: 10,
        bytesWritten: 50,
      },
    } as never));

    const { result } = renderHook(() => useRoom('xyz-test-room'));
    const fakeStream = {
      getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Host Ana');
    });

    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });

    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');

    await act(async () => {
      await result.current.endRecording();
    });
    return { result, writtenFiles };
  }

  it('gives every file of the take its verdict in the summary and in the sync file', async () => {
    const { result, writtenFiles } = await hostTakeWithChecks();

    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.recordingError).toBeNull();
    const guest = result.current.state.summary?.fileList.find((f) => f.name === 'guest_rec-v.mp4');
    expect(guest?.verdict?.status).toBe('incomplete');
    const host = result.current.state.summary?.fileList.find((f) => f.name === 'host_rec-v.mp4');
    expect(host?.verdict?.status).toBe('complete');

    const parsedSync = JSON.parse(new TextDecoder().decode(writtenFiles.get('sync_rec-v.json')?.data));
    expect(parsedSync.verification).toContainEqual(
      expect.objectContaining({ file: 'guest_rec-v.mp4', status: 'incomplete' })
    );
    expect(
      parsedSync.verification.find((v: { file: string }) => v.file === 'guest_rec-v.mp4').detail
    ).toContain('Bob');

    expect(result.current.state.summary?.warnings).toContain(
      "Not every file is complete and verified (1 of 2). Each file's verdict says why."
    );
    expect(result.current.state.summary?.integrity.ok).toBe(false);
  });

  it('still finalizes and says so per file when the checks cannot be gathered', async () => {
    vi.mocked(collectFileChecks).mockRejectedValueOnce(new Error('checks failed'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { result, writtenFiles } = await hostTakeWithChecks();

      expect(result.current.state.phase).toBe('done');
      expect(result.current.state.recordingError).toBeNull();
      const files = result.current.state.summary?.fileList ?? [];
      expect(files).toHaveLength(2);
      for (const f of files) {
        expect(f.verdict?.text).toBe('Not verified. This file was not checked.');
      }
      expect(writtenFiles.has('sync_rec-v.json')).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  describe('the first person’s stream', () => {
    const remoteStreamFrom = (peerId: string) =>
      vi.mocked(PeerConnection).mock.calls.map(([o]) => o).reverse().find((o) => o.remotePeerId === peerId)!
        .onRemoteStream;
    const noTracks = { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream;
    const camera = (id: string) => ({ id }) as unknown as MediaStream;
    const pia = { peerId: 'p-pia', ordinal: 2, role: 'producer', displayName: 'Pia' };
    const bobInfo = { peerId: 'p-bob', ordinal: 3, role: 'guest', displayName: 'Bob' };
    const deck = { peerId: 'p-deck', ordinal: 4, role: 'guest', displayName: 'Deck', companion: true };
    const carolInfo = { peerId: 'p-carol', ordinal: 5, role: 'guest', displayName: 'Carol' };
    const roomOf = (peers: unknown[]) => ({
      type: 'role-assigned',
      role: 'host',
      peerCount: peers.length + 1,
      peerId: 'p-host',
      ordinal: 1,
      peers,
      recording: false,
    });

    /** A host in a call with the people the room lists. */
    async function hostIn(peers: unknown[]) {
      const { result } = renderHook(() => useRoom('xyz-test-room'));
      await act(async () => {
        await result.current.join(noTracks, 'Host Hana');
      });
      act(() => {
        emitSignal('role-assigned', roomOf(peers));
      });
      return result;
    }

    it('is kept when someone else leaves and a present-only device is listed first', async () => {
      const { result } = renderHook(() => useRoom('xyz-test-room'));
      await act(async () => {
        await result.current.join(
          { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
          'Host Hana'
        );
      });
      act(() => {
        emitSignal('role-assigned', {
          type: 'role-assigned',
          role: 'host',
          peerId: 'p-host',
          ordinal: 1,
          peers: [
            { peerId: 'p-deck', ordinal: 2, role: 'guest', displayName: 'Deck', companion: true },
            { peerId: 'p-guest', ordinal: 3, role: 'guest', displayName: 'Bob' },
            { peerId: 'p-carol', ordinal: 4, role: 'guest', displayName: 'Carol' },
          ],
          recording: false,
        });
      });
      const bob = { id: 'bob' } as unknown as MediaStream;
      act(() => {
        remoteStreamFrom('p-guest')?.(bob);
      });
      expect(result.current.state.remoteStream).toBe(bob);

      act(() => {
        emitSignal('peer-left', { type: 'peer-left', peerId: 'p-carol', role: 'guest' });
      });

      // A present-only device has no camera stream; taking it for the first
      // person left that person's tile empty: not seen and not heard.
      expect(result.current.state.remoteStream).toBe(bob);
    });

    it('is the first person’s own, whichever camera arrives first, and never a producer’s or a present-only device’s', async () => {
      const result = await hostIn([pia, bobInfo, deck, carolInfo]);
      act(() => {
        remoteStreamFrom('p-pia')?.(camera('pia'));
      });
      act(() => {
        remoteStreamFrom('p-deck')?.(camera('deck'));
      });
      expect(result.current.state.remoteStream).toBeNull();

      const carol = camera('carol');
      act(() => {
        remoteStreamFrom('p-carol')?.(carol);
      });
      expect(result.current.state.remoteStream).toBeNull();
      expect(result.current.state.remotePeers.find((p) => p.peerId === 'p-carol')?.stream).toBe(carol);

      const bob = camera('bob');
      act(() => {
        remoteStreamFrom('p-bob')?.(bob);
      });
      expect(result.current.state.remoteStream).toBe(bob);
    });

    it('is dropped when this tab reconnects, until a camera arrives on a rebuilt connection', async () => {
      const result = await hostIn([bobInfo, carolInfo]);
      const bob = camera('bob');
      act(() => {
        remoteStreamFrom('p-bob')?.(bob);
      });
      expect(result.current.state.remoteStream).toBe(bob);

      act(() => {
        emitSignal('role-assigned', roomOf([carolInfo]));
      });
      expect(result.current.state.remoteStream).toBeNull();
      expect(result.current.state.remotePeers.map((p) => p.stream)).toEqual([null]);

      const carol = camera('carol');
      act(() => {
        remoteStreamFrom('p-carol')?.(carol);
      });
      expect(result.current.state.remoteStream).toBe(carol);
    });

    it('passes to the next person when the first leaves and a present-only device is listed between them', async () => {
      const result = await hostIn([bobInfo, deck, carolInfo]);
      const bob = camera('bob');
      const carol = camera('carol');
      act(() => {
        remoteStreamFrom('p-bob')?.(bob);
      });
      act(() => {
        remoteStreamFrom('p-carol')?.(carol);
      });
      expect(result.current.state.remoteStream).toBe(bob);

      act(() => {
        emitSignal('peer-left', { type: 'peer-left', peerId: 'p-bob', role: 'guest', reason: 'disconnect' });
      });
      expect(result.current.state.remoteStream).toBe(carol);
    });

    it('a new take stays in the call while a person who can be on camera is listed', async () => {
      const result = await hostIn([bobInfo, carolInfo]);
      act(() => {
        remoteStreamFrom('p-carol')?.(camera('carol'));
      });
      act(() => {
        result.current.newTake();
      });
      expect(result.current.state.phase).toBe('in-call');
    });

    it('a new take waits when only a producer and a present-only device are listed', async () => {
      const result = await hostIn([pia, deck]);
      act(() => {
        result.current.newTake();
      });
      expect(result.current.state.phase).toBe('waiting');
    });
  });

  describe('call-audio copies', () => {
    const stream = () => ({ id: 'remote' }) as unknown as MediaStream;
    const remoteStreamFrom = (peerId: string) =>
      vi.mocked(PeerConnection).mock.calls.map(([o]) => o).reverse().find((o) => o.remotePeerId === peerId)!
        .onRemoteStream;
    const recordingChannelFrom = (peerId: string) =>
      vi.mocked(PeerConnection).mock.calls.map(([o]) => o).reverse().find((o) => o.remotePeerId === peerId)!
        .onDataChannel;
    const channel = (label: string) =>
      Object.assign(new EventTarget(), { label, readyState: 'open' }) as unknown as RTCDataChannel;
    const lastPeers = () => vi.mocked(syncCallCopies).mock.calls.at(-1)![1];

    /** A host in a room with a guest, a second guest, a producer and a companion. */
    async function hostInRoom() {
      const { result } = renderHook(() => useRoom('xyz-test-room'));
      await act(async () => {
        await result.current.join(
          { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
          'Host Hana'
        );
      });
      act(() => {
        emitSignal('role-assigned', {
          type: 'role-assigned',
          role: 'host',
          peerId: 'p-host',
          ordinal: 1,
          peers: [
            { peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' },
            { peerId: 'p-firefox', ordinal: 3, role: 'guest', displayName: 'Fay' },
            { peerId: 'p-prod', ordinal: 4, role: 'producer', displayName: 'Pat' },
            { peerId: 'p-comp', ordinal: 5, role: 'guest', displayName: 'Cam', companion: true },
          ],
          recording: false,
        });
      });
      return result;
    }

    it('hands a guest to the copies only once its camera recording channel arrives', async () => {
      const result = await hostInRoom();
      const bob = stream();
      act(() => {
        remoteStreamFrom('p-guest')?.(bob);
      });
      await act(async () => {
        await result.current.startRecording();
      });

      expect(result.current.state.phase).toBe('recording');
      expect(lastPeers()).toEqual([]);
      expect(syncCallCopies).toHaveBeenCalledTimes(1);

      act(() => {
        recordingChannelFrom('p-guest')?.(channel('recording'));
      });

      expect(vi.mocked(syncCallCopies).mock.calls.at(-1)![0]).toMatchObject({ recordingId: 'rec-host-1' });
      expect(lastPeers().map((p) => p.peerId)).toEqual(['p-guest']);
      expect(lastPeers()[0]).toMatchObject({ name: 'Bob', stream: bob });

      let finish: (v: Awaited<ReturnType<typeof endHostRecording>>) => void = () => {};
      vi.mocked(endHostRecording).mockReturnValueOnce(new Promise((r) => { finish = r; }));
      let ending: Promise<void> = Promise.resolve();
      act(() => {
        ending = result.current.endRecording();
      });
      expect(result.current.state.phase).toBe('finalizing');
      const callsBefore = vi.mocked(syncCallCopies).mock.calls.length;
      act(() => {
        recordingChannelFrom('p-firefox')?.(channel('recording'));
      });
      expect(vi.mocked(syncCallCopies).mock.calls.length).toBe(callsBefore);
      await act(async () => {
        finish({ backup: null });
        await ending;
      });
      expect(result.current.state.phase).toBe('done');
    });

    it('an audio-master or screen channel alone does not hand a guest over', async () => {
      const result = await hostInRoom();
      await act(async () => {
        await result.current.startRecording();
      });

      act(() => {
        recordingChannelFrom('p-guest')?.(channel('recording-audio'));
        recordingChannelFrom('p-guest')?.(channel('recording-screen-1'));
      });

      expect(lastPeers()).toEqual([]);
      await act(async () => {
        await result.current.endRecording();
      });
    });

    it('a second take starts with nobody handed over until that take’s channel arrives', async () => {
      const result = await hostInRoom();
      await act(async () => {
        await result.current.startRecording();
      });
      act(() => {
        recordingChannelFrom('p-guest')?.(channel('recording'));
      });
      expect(lastPeers().map((p) => p.peerId)).toEqual(['p-guest']);
      await act(async () => {
        await result.current.endRecording();
      });

      const callsBeforeNewTake = vi.mocked(syncCallCopies).mock.calls.length;
      act(() => {
        result.current.newTake();
      });
      expect(vi.mocked(syncCallCopies).mock.calls.length).toBe(callsBeforeNewTake);

      vi.mocked(startHostRecording).mockResolvedValueOnce({
        recordingId: 'rec-host-2',
        extraWriters: [],
      } as never);
      await act(async () => {
        await result.current.startRecording();
      });
      expect(lastPeers()).toEqual([]);

      act(() => {
        recordingChannelFrom('p-guest')?.(channel('recording'));
      });
      expect(vi.mocked(syncCallCopies).mock.calls.at(-1)![0]).toMatchObject({ recordingId: 'rec-host-2' });
      expect(lastPeers().map((p) => p.peerId)).toEqual(['p-guest']);
      await act(async () => {
        await result.current.endRecording();
      });
    });

    it('follows a rebuilt connection to its new peer id and drops the old one', async () => {
      const result = await hostInRoom();
      await act(async () => {
        await result.current.startRecording();
      });
      act(() => {
        recordingChannelFrom('p-guest')?.(channel('recording'));
      });
      expect(lastPeers().map((p) => p.peerId)).toEqual(['p-guest']);

      act(() => {
        emitSignal('peer-left', { type: 'peer-left', peerId: 'p-guest', role: 'guest' });
        emitSignal('peer-joined', {
          type: 'peer-joined',
          peerId: 'p-guest-2',
          displayName: 'Bob',
          ordinal: 6,
          role: 'guest',
        });
      });
      expect(lastPeers().map((p) => p.peerId)).toEqual([]);

      act(() => {
        recordingChannelFrom('p-guest-2')?.(channel('recording'));
      });
      expect(lastPeers().map((p) => p.peerId)).toEqual(['p-guest-2']);

      await act(async () => {
        await result.current.endRecording();
      });
    });

    it('a camera channel that arrives before the take’s files are open hands nobody over', async () => {
      const result = await hostInRoom();
      let open: (h: Awaited<ReturnType<typeof startHostRecording>>) => void = () => {};
      vi.mocked(startHostRecording).mockImplementationOnce(() => new Promise((r) => { open = r; }));
      let starting: Promise<void> = Promise.resolve();
      act(() => { starting = result.current.startRecording(); });
      // Record settles the storage question before it calls startHostRecording,
      // so the file-open promise is only in `open` after that settles.
      await act(async () => {});
      act(() => { recordingChannelFrom('p-guest')?.(channel('recording')); });
      await act(async () => {
        open({ recordingId: 'rec-host-1' } as never);
        await starting;
      });
      expect(result.current.state.phase).toBe('recording');
      expect(lastPeers()).toEqual([]);
      await act(async () => { await result.current.endRecording(); });
    });

    it('a second camera channel from the same guest changes nothing', async () => {
      const result = await hostInRoom();
      await act(async () => { await result.current.startRecording(); });
      act(() => { recordingChannelFrom('p-guest')?.(channel('recording')); });
      const calls = vi.mocked(syncCallCopies).mock.calls.length;
      act(() => { recordingChannelFrom('p-guest')?.(channel('recording')); });
      expect(vi.mocked(syncCallCopies).mock.calls.length).toBe(calls);
      await act(async () => { await result.current.endRecording(); });
    });

    it('forgets a guest that left, so its id is not handed over if it comes back', async () => {
      const result = await hostInRoom();
      await act(async () => {
        await result.current.startRecording();
      });
      act(() => {
        recordingChannelFrom('p-guest')?.(channel('recording'));
      });
      expect(lastPeers().map((p) => p.peerId)).toEqual(['p-guest']);

      act(() => {
        emitSignal('peer-left', { type: 'peer-left', peerId: 'p-guest', role: 'guest' });
      });
      act(() => {
        recordingChannelFrom('p-firefox')?.(channel('recording'));
      });
      expect(lastPeers().map((p) => p.peerId)).toEqual(['p-firefox']);

      // A room can hand the same id back without a fresh camera channel.
      act(() => {
        emitSignal('peer-joined', {
          type: 'peer-joined',
          peerId: 'p-guest',
          displayName: 'Bob',
          ordinal: 6,
          role: 'guest',
        });
      });
      expect(lastPeers().map((p) => p.peerId)).toEqual(['p-firefox']);

      await act(async () => {
        await result.current.endRecording();
      });
    });

    it('never hands a producer or a companion over', async () => {
      const result = await hostInRoom();
      await act(async () => {
        await result.current.startRecording();
      });
      act(() => {
        recordingChannelFrom('p-prod')?.(channel('recording'));
        recordingChannelFrom('p-comp')?.(channel('recording'));
      });
      expect(lastPeers()).toEqual([]);
      await act(async () => {
        await result.current.endRecording();
      });
    });
  });

  // A fallback nobody is told about is not found when it is needed, so the
  // summary and the sync file both name the host's copy of a guest's audio.
  it('lists the host’s call-audio copies in the summary and the sync file', async () => {
    const { result } = await hostTake(undefined, {
      hostStartMs: 1_000_000,
      hostWriter: { fileName: 'host_rec-host-1.mp4' },
      callCopies: [
        {
          peerId: 'p-bob',
          name: 'Bob',
          track: {},
          opened: Promise.resolve(),
          writer: { fileName: 'call1_rec-host-1.m4a', size: 10 },
          startMs: 1_000_500,
        },
      ],
      callCopiesCapped: true,
    });
    expect(result.current.state.phase).toBe('done');
    expect(vi.mocked(buildSyncReport).mock.calls.at(-1)![0]).toMatchObject({
      callCopies: [{ file: 'call1_rec-host-1.m4a', offsetMs: 500, name: 'Bob' }],
      callCopiesCapped: true,
    });
    expect(result.current.state.summary?.fileList).toContainEqual(
      expect.objectContaining({
        name: 'call1_rec-host-1.m4a',
        kind: 'call',
        detail: 'Bob, +500ms',
        participant: 'Bob',
      })
    );
  });
});

describe('track panel readings in useRoom', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.clearAllMocks());

  const bob = { peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' };
  const hostStream = {
    getTracks: () => [],
    getAudioTracks: () => [{ kind: 'audio' }],
    getVideoTracks: () => [{ kind: 'video' }],
  } as unknown as MediaStream;
  const takeHandles = {
    hostStartMs: 1,
    dir: {},
    hostRecorder: { totalBytes: 2048 },
    receiver: { bytesWritten: 512, isAbandoned: false },
    channelRef: { current: {} },
    slotPeerIds: new Map([[0, 'p-guest']]),
  };

  /** Joins as host, with `peers` already in the room, and returns the hook. */
  async function joinHost(peers: unknown[] = [bob], hook = () => useRoom('xyz-test-room')) {
    const result = renderHook(hook).result;
    await act(async () => {
      await result.current.join(hostStream, 'Host Hana');
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers,
        recording: false,
      });
    });
    return result;
  }

  /** A joined host whose take started with these handles. */
  async function hostTakeWith(
    handles: Record<string, unknown>,
    peers: unknown[] = [bob],
    hook = () => useRoom('xyz-test-room')
  ) {
    vi.mocked(startHostRecording).mockImplementationOnce(
      async (args) => ({ recordingId: args.recordingId, ...handles }) as never
    );
    const result = await joinHost(peers, hook);
    await act(async () => {
      await result.current.startRecording();
    });
    return result;
  }

  it('reads nothing before a take starts', async () => {
    const result = await joinHost();
    expect(result.current.readTrackHealth()).toEqual([]);
  });

  it('reads this browser’s files first, then each guest’s, with the sizes on disk', async () => {
    const result = await hostTakeWith(takeHandles);
    expect(result.current.readTrackHealth()).toEqual([
      { key: 'own:camera', track: 'camera', bytes: 2048 },
      { key: 'g0:mp4', who: 'Bob', peerId: 'p-guest', track: 'camera', bytes: 512 },
    ]);
  });

  it('expects a guest’s camera unless that guest’s browser said it cannot record', async () => {
    const result = await hostTakeWith(
      {
        hostStartMs: 1,
        dir: {},
        receiver: { bytesWritten: 0, isAbandoned: false },
        channelRef: { current: null },
      },
      [
        bob,
        { peerId: 'p-prod', ordinal: 3, role: 'producer', displayName: 'Pat' },
        { peerId: 'p-old', ordinal: 0, role: 'host', displayName: 'Old tab' },
        { peerId: 'p-deck', ordinal: 4, role: 'guest', displayName: 'Deck', companion: true },
      ]
    );
    expect(result.current.readTrackHealth()).toEqual([
      { key: 'p:p-guest', who: 'Bob', peerId: 'p-guest', track: 'camera', bytes: 0 },
    ]);
    const says = (mp4: unknown, wav: boolean) =>
      act(() => {
        emitSignal('recording-capability', {
          type: 'recording-capability',
          from: 'guest',
          fromPeerId: 'p-guest',
          mp4,
          wav,
        });
      });
    // The Room relays `mp4` as sent: only a literal false means "cannot record",
    // and a browser with no WAV capture still sends its camera.
    for (const mp4 of [true, 0, null, 'no']) {
      says(mp4, false);
      expect(result.current.readTrackHealth()).toEqual([
        { key: 'p:p-guest', who: 'Bob', peerId: 'p-guest', track: 'camera', bytes: 0 },
      ]);
    }
    says(false, true);
    expect(result.current.readTrackHealth()).toEqual([]);
  });

  it('expects nothing from a guest the host set as not recorded', async () => {
    const result = await hostTakeWith(takeHandles, [
      bob,
      { peerId: 'p-carol', ordinal: 3, role: 'guest', displayName: 'Carol', notRecorded: true },
    ]);
    expect(result.current.readTrackHealth()).toEqual([
      { key: 'own:camera', track: 'camera', bytes: 2048 },
      { key: 'g0:mp4', who: 'Bob', peerId: 'p-guest', track: 'camera', bytes: 512 },
    ]);
  });

  it('reads without rendering, and hands back the same function across renders', async () => {
    let renders = 0;
    const result = await hostTakeWith(takeHandles, [bob], () => {
      renders += 1;
      return useRoom('xyz-test-room');
    });

    const before = renders;
    // act flushes any update a read scheduled; outside it the count could not move.
    act(() => {
      for (let i = 0; i < 3; i += 1) expect(result.current.readTrackHealth().length).toBe(2);
    });
    expect(renders).toBe(before);

    const read = result.current.readTrackHealth;
    act(() => {
      emitSignal('chat', { type: 'chat', from: 'guest', fromPeerId: 'p-guest', text: 'hi' });
      emitSignal('presence', {
        type: 'presence',
        from: 'guest',
        fromPeerId: 'p-guest',
        micOn: false,
        camOn: true,
        screenSharing: false,
      });
      emitSignal('recording-capability', {
        type: 'recording-capability',
        from: 'guest',
        fromPeerId: 'p-guest',
        mp4: true,
        wav: true,
      });
    });
    expect(result.current.readTrackHealth).toBe(read);
  });

  it('reads a guest’s own files with what the host has acknowledged', async () => {
    handlesWithBackup({ ackedBytes: 40, isAbandoned: false });
    const result = await recordingGuest();
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.readTrackHealth()).toEqual([
      { key: 'own:camera', track: 'camera', bytes: 100, acked: 40 },
    ]);
  });

  it('lists a present-only device’s screen, which only the whole roster can name', async () => {
    const result = await hostTakeWith(
      {
        hostStartMs: 1,
        dir: {},
        screenReceivers: new Map([[1, { bytesWritten: 64, isAbandoned: false }]]),
        screenLive: new Map([[1, 'p-deck']]),
      },
      [{ peerId: 'p-deck', ordinal: 4, role: 'guest', displayName: 'Deck', companion: true }]
    );
    expect(result.current.readTrackHealth()).toEqual([
      { key: 's1', who: 'Deck', peerId: 'p-deck', track: 'screen', bytes: 64 },
    ]);
  });

  it('names a guest’s screen share that arrives through the call', async () => {
    const dir = {
      getFileHandle: async (name: string) => ({
        name,
        createWritable: async () => ({ write: async () => {}, close: async () => {} }),
      }),
      removeEntry: async () => {},
    };
    const result = await hostTakeWith({ hostStartMs: 1, dir });
    const channel = Object.assign(new EventTarget(), { label: 'recording-screen-1', readyState: 'open' });
    act(() => {
      vi.mocked(PeerConnection).mock.calls.at(-1)![0].onDataChannel?.(channel as unknown as RTCDataChannel);
    });
    await vi.waitFor(() =>
      expect(result.current.readTrackHealth()).toContainEqual({
        key: 's1',
        who: 'Bob',
        peerId: 'p-guest',
        track: 'screen',
        bytes: 0,
      })
    );
  });
});

// A Room that restarts mints every socket a new peer id, and a reconnecting tab
// still holds the connections it made before. `role-assigned` describes the room
// as it stands now, so an id it does not list is a connection to let go of.
describe('role-assigned describes the whole room', () => {
  type FakePeer = {
    close: ReturnType<typeof vi.fn>;
    setLocalStream: ReturnType<typeof vi.fn>;
    createRecordingChannel: ReturnType<typeof vi.fn>;
    connectionState: string | null;
    setPeerCount: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    vi.clearAllMocks();
  });

  const stream = () =>
    ({ getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] }) as unknown as MediaStream;

  const host = (peerId: string) => ({ peerId, ordinal: 1, role: 'host', displayName: 'Host' });

  const roleAssigned = (peers: unknown[]) => ({
    type: 'role-assigned',
    role: 'guest',
    peerId: 'p-guest',
    ordinal: 3,
    peers,
    recording: false,
  });

  /** The fake connections this tab opened for one peer id, oldest first. */
  function peersFor(peerId: string): FakePeer[] {
    return vi
      .mocked(PeerConnection)
      .mock.calls.map(([opts], i) => ({
        remotePeerId: (opts as { remotePeerId: string }).remotePeerId,
        peer: vi.mocked(PeerConnection).mock.results[i]!.value as unknown as FakePeer,
      }))
      .filter((p) => p.remotePeerId === peerId)
      .map((p) => p.peer);
  }

  /** A guest in a call with the peers role-assigned lists, not recording. */
  async function joinedGuest(peers: unknown[] = [host('p-host')]) {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    await act(async () => {
      await result.current.join(stream(), 'Guest Alice');
    });
    act(() => {
      emitSignal('role-assigned', roleAssigned(peers));
    });
    return result;
  }

  it('closes the connection to an id the room no longer lists and opens one for the new id', async () => {
    const result = await joinedGuest();
    const oldHost = peersFor('p-host')[0]!;
    expect(oldHost.setLocalStream).toHaveBeenCalledTimes(1);

    act(() => {
      emitSignal('role-assigned', roleAssigned([host('p-host-2')]));
    });

    expect(oldHost.close).toHaveBeenCalled();
    // Setting the stale connection up again adds a second sender for the same
    // track, which is the throw that left both pages on "Connection lost".
    expect(oldHost.setLocalStream).toHaveBeenCalledTimes(1);
    expect(peersFor('p-host-2')).toHaveLength(1);
    expect(result.current.state.remotePeers.map((p) => p.peerId)).toEqual(['p-host-2']);
  });

  it('rebuilds the connection when the same id is listed again', async () => {
    const result = await joinedGuest();
    const oldHost = peersFor('p-host')[0]!;
    expect(oldHost.setLocalStream).toHaveBeenCalledTimes(1);

    act(() => {
      emitSignal('role-assigned', roleAssigned([host('p-host')]));
    });

    // This message answers a join, so the far end closed its side of the old
    // connection when this tab's socket dropped: only a fresh one can offer,
    // and the old one is never handed its tracks a second time.
    expect(oldHost.close).toHaveBeenCalled();
    expect(peersFor('p-host')).toHaveLength(2);
    const newHost = peersFor('p-host')[1]!;
    expect(newHost.setLocalStream).toHaveBeenCalledTimes(1);
    expect(oldHost.setLocalStream).toHaveBeenCalledTimes(1);
    expect(result.current.state.remotePeers.map((p) => p.peerId)).toEqual(['p-host']);
  });

  it.each(['new', 'connecting', 'disconnected'])(
    'rebuilds the connection when the same id is listed again and the held one is %s',
    async (held) => {
      const result = await joinedGuest();
      const oldHost = peersFor('p-host')[0]!;
      oldHost.connectionState = held;

      act(() => {
        emitSignal('role-assigned', roleAssigned([host('p-host')]));
      });

      // The far end closed its side whatever state this one reports, so a
      // connection that is still negotiating or has just lost its path is
      // rebuilt like a connected one.
      expect(oldHost.close).toHaveBeenCalled();
      expect(peersFor('p-host')).toHaveLength(2);
      expect(peersFor('p-host')[1]!.setLocalStream).toHaveBeenCalledTimes(1);
      expect(oldHost.setLocalStream).toHaveBeenCalledTimes(1);
      expect(result.current.state.remotePeers.map((p) => p.peerId)).toEqual(['p-host']);
    }
  );

  it('rebuilds a held peer and opens the new one, each set up once', async () => {
    const result = await joinedGuest();
    const oldHost = peersFor('p-host')[0]!;
    const bo = { peerId: 'p-bo', ordinal: 2, role: 'guest', displayName: 'Bo' };

    act(() => {
      emitSignal('role-assigned', roleAssigned([host('p-host'), bo]));
    });

    expect(oldHost.close).toHaveBeenCalled();
    expect(peersFor('p-host')).toHaveLength(2);
    expect(peersFor('p-host')[1]!.setLocalStream).toHaveBeenCalledTimes(1);
    expect(peersFor('p-bo')).toHaveLength(1);
    expect(peersFor('p-bo')[0]!.setLocalStream).toHaveBeenCalledTimes(1);
    expect(result.current.state.remotePeers.map((p) => p.peerId)).toEqual(['p-host', 'p-bo']);
  });

  it('rebuilds the connection held for a peer that stayed when it has failed', async () => {
    const result = await joinedGuest();
    const hostPeer = peersFor('p-host')[0]!;
    hostPeer.connectionState = 'failed';

    act(() => {
      emitSignal('role-assigned', roleAssigned([host('p-host')]));
    });

    // The peer's socket never dropped, so its id stays; the ICE-failure
    // reconnect is the only way back for this pair and still has to replace it.
    expect(hostPeer.close).toHaveBeenCalled();
    expect(peersFor('p-host')).toHaveLength(2);
    expect(result.current.state.remotePeers.map((p) => p.peerId)).toEqual(['p-host']);
  });

  it('closes every connection and waits again when the list comes back empty', async () => {
    const result = await joinedGuest([
      host('p-host'),
      { peerId: 'p-bo', ordinal: 2, role: 'guest', displayName: 'Bo' },
    ]);
    const hostPeer = peersFor('p-host')[0]!;
    const bo = peersFor('p-bo')[0]!;

    act(() => {
      emitSignal('role-assigned', roleAssigned([]));
    });

    expect(hostPeer.close).toHaveBeenCalled();
    expect(bo.close).toHaveBeenCalled();
    expect(result.current.state.remotePeers).toEqual([]);
    expect(result.current.state.phase).toBe('waiting');
  });

  it('resyncs send quality and removes dropped peer from the connection map when a peer leaves', async () => {
    const result = await joinedGuest([
      host('p-host'),
      { peerId: 'p-bo', ordinal: 2, role: 'guest', displayName: 'Bo' },
    ]);
    const hostPeer = peersFor('p-host')[0]!;
    const bo = peersFor('p-bo')[0]!;

    expect(hostPeer.setPeerCount).toHaveBeenLastCalledWith(3);
    expect(bo.setPeerCount).toHaveBeenLastCalledWith(3);

    act(() => {
      emitSignal('role-assigned', roleAssigned([host('p-host')]));
    });

    expect(bo.close).toHaveBeenCalled();
    expect(hostPeer.setPeerCount).toHaveBeenLastCalledWith(2);
    expect(bo.setPeerCount).toHaveBeenCalledTimes(1);
    expect(result.current.state.remotePeers.map((p) => p.peerId)).toEqual(['p-host']);
  });

  it('treats a peer list that is not a list as nobody, without throwing', async () => {
    const result = await joinedGuest();
    const hostPeer = peersFor('p-host')[0]!;

    act(() => {
      emitSignal('role-assigned', { ...roleAssigned([]), peers: null });
    });

    expect(hostPeer.close).toHaveBeenCalled();
    expect(result.current.state.remotePeers).toEqual([]);
    expect(result.current.state.phase).toBe('waiting');
  });

  it('drops an entry of the peer list that is not a peer id', async () => {
    const result = await joinedGuest();
    const before = vi.mocked(PeerConnection).mock.calls.length;

    act(() => {
      emitSignal('role-assigned', roleAssigned([{ peerId: 5, ordinal: 2, role: 'guest' }, host('p-host')]));
    });

    // The Room's list is not trusted: an entry without an id is nobody, and
    // connecting to it would put a nameless tile in the room.
    expect(vi.mocked(PeerConnection).mock.calls.length).toBe(before + 1);
    expect(result.current.state.remotePeers.map((p) => p.peerId)).toEqual(['p-host']);
  });

  it('rebinds a recording guest onto the connection it opens for the host’s new id', async () => {
    await joinedGuest();
    await act(async () => {
      emitSignal('recording-started', {
        type: 'recording-started',
        from: 'host',
        recordingId: 'rec-x',
        kind: 'camera',
        filename: 'guest_rec-x.mp4',
      });
    });
    const sender = vi.mocked(startGuestRecording).mock.results.at(-1)!.value.sender;

    await act(async () => {
      emitSignal('role-assigned', roleAssigned([host('p-host-2')]));
    });

    const newHost = peersFor('p-host-2')[0]!;
    expect(sender.rebind).toHaveBeenCalledTimes(1);
    expect(sender.rebind).toHaveBeenCalledWith(newHost.createRecordingChannel.mock.results[0]!.value);
  });

  it('rebinds a recording guest onto the rebuilt connection for the same host id', async () => {
    await joinedGuest();
    await act(async () => {
      emitSignal('recording-started', {
        type: 'recording-started',
        from: 'host',
        recordingId: 'rec-x',
        kind: 'camera',
        filename: 'guest_rec-x.mp4',
      });
    });
    const sender = vi.mocked(startGuestRecording).mock.results.at(-1)!.value.sender;

    await act(async () => {
      emitSignal('role-assigned', roleAssigned([host('p-host')]));
    });

    const rebuiltHost = peersFor('p-host')[1]!;
    expect(sender.rebind).toHaveBeenCalledTimes(1);
    expect(sender.rebind).toHaveBeenCalledWith(rebuiltHost.createRecordingChannel.mock.results[0]!.value);
  });
});

/**
 * Only the host opens guest files, and only for the peers it records. A
 * producer or a present-only companion publishes no camera or mic, so it has
 * no file to bind and must not spend a guest slot a recorded guest needs.
 */
describe('guest slots belong to the peers a host records', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => vi.clearAllMocks());

  const guest = { peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' };
  const producer = { peerId: 'p-prod', ordinal: 3, role: 'producer', displayName: 'Pat' };
  const companion = { peerId: 'p-comp', ordinal: 4, role: 'guest', displayName: 'Cam', companion: true };

  const channel = (label: string) =>
    Object.assign(new EventTarget(), { label, readyState: 'open', send: () => {} }) as unknown as RTCDataChannel;
  /** The real onDataChannel of the connection to one peer, whichever call created it. */
  const channelTo = (peerId: string) =>
    vi.mocked(PeerConnection).mock.calls.map(([o]) => o).reverse().find((o) => o.remotePeerId === peerId)!
      .onDataChannel!;

  /** Let every bind the channels started finish, including the file opens. */
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  /** A host in a take whose real handles write into a folder this test can read. */
  async function hostTake(opened: string[]) {
    const handles: RecordingHandles = {
      recordingId: 'rec-gate',
      take: 1,
      dir: {
        getFileHandle: async (name: string) => {
          opened.push(name);
          return { name, createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
        },
      } as unknown as NonNullable<RecordingHandles['dir']>,
      guestSlots: new Map<string, number>(),
      receiver: { bytesWritten: 0, isAbandoned: false, answerResume: () => {} } as never,
      channelRef: { current: null },
    };
    vi.mocked(startHostRecording).mockImplementationOnce(async () => handles as never);
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    await act(async () => {
      await result.current.join(
        { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
        'Host Hana'
      );
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [guest, producer, companion],
        recording: false,
      });
    });
    await act(async () => {
      await result.current.startRecording();
    });
    return { result, handles };
  }

  it('opens no file for a producer that sends camera and audio channels', async () => {
    const opened: string[] = [];
    const { result, handles } = await hostTake(opened);

    act(() => {
      channelTo('p-prod')(channel('recording#a'));
      channelTo('p-prod')(channel('recording-audio#a'));
    });
    await settle();

    expect(opened).toEqual([]);
    expect(handles.guestSlots?.size).toBe(0);
    expect(result.current.state.recordingError).toBeNull();
  });

  it('opens no file for a present-only companion that sends camera and audio channels', async () => {
    const opened: string[] = [];
    const { result, handles } = await hostTake(opened);

    act(() => {
      channelTo('p-comp')(channel('recording#a'));
      channelTo('p-comp')(channel('recording-audio#a'));
    });
    await settle();

    expect(opened).toEqual([]);
    expect(handles.guestSlots?.size).toBe(0);
    expect(result.current.state.recordingError).toBeNull();
  });

  it('leaves a recording guest alone when a peer opens keys at it', async () => {
    const result = await recordingGuest();
    expect(result.current.state.phase).toBe('recording');

    act(() => {
      channelTo('p-host')(channel('recording#a'));
      channelTo('p-host')(channel('recording#b'));
      channelTo('p-host')(channel('recording#c'));
    });
    await settle();

    expect(result.current.state.recordingError).toBeNull();
  });

  it('binds the camera and audio channels of a recorded guest', async () => {
    const opened: string[] = [];
    const { result, handles } = await hostTake(opened);
    const camera = channel('recording#g');

    act(() => {
      channelTo('p-guest')(camera);
      channelTo('p-guest')(channel('recording-audio#g'));
    });
    await settle();

    expect(opened).toEqual(['guest-bob_rec-gate.wav']);
    expect(handles.guestSlots?.get('g')).toBe(0);
    expect(handles.channel).toBe(camera);
    expect(result.current.state.recordingError).toBeNull();
  });
});

describe('resuming a crashed take from inside the call', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
    vi.mocked(findTakeJournals).mockResolvedValue([]);
    vi.mocked(isTakeLockHeld).mockResolvedValue(false);
    vi.mocked(resumeHostRecording).mockReset();
    vi.mocked(saveRecoveredTake).mockReset();
    vi.mocked(pickRecordingDirectory).mockReset();
  });

  afterEach(() => vi.clearAllMocks());

  const guest = { peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' };

  /** This browser's crash copy of the room's take, as findTakeJournals hands it back. */
  function takeJournal(
    over: {
      notesOk?: boolean;
      unread?: boolean;
      dead?: boolean;
      ended?: boolean;
      room?: string;
      take?: number;
      recordingId?: string;
      files?: TakeJournal['notes']['files'];
    } = {}
  ): TakeJournal {
    return {
      dirName: 'openmeet-take-1',
      notes: {
        room: over.room ?? 'xyz-test-room',
        recordingId: over.recordingId ?? 'rec-1',
        take: over.take ?? 1,
        hostStartMs: 1_000_000,
        files: over.files ?? [{ file: 'guest_rec.mp4', kind: 'camera', key: 'R1', slot: 0 }],
        backups: [],
        markers: [],
      },
      notesOk: over.notesOk ?? true,
      unread: over.unread ?? false,
      dead: over.dead ?? false,
      ended: over.ended ?? false,
      markEnded: vi.fn().mockResolvedValue(undefined),
      finish: vi.fn().mockResolvedValue(undefined),
      bytes: 0,
    } as unknown as TakeJournal;
  }

  const hostCameraTrack = { kind: 'video' };
  const stream = () =>
    ({
      getTracks: () => [hostCameraTrack],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [hostCameraTrack],
    }) as unknown as MediaStream;

  /** A host back in the room after a reload: joined, told its role, nothing recording. */
  async function hostAfterReload() {
    const { result, unmount } = renderHook(() => useRoom('xyz-test-room'));
    const joinedStream = stream();
    await act(async () => {
      await result.current.join(joinedStream, 'Host Hana');
    });
    return { result, unmount, joinedStream };
  }

  /** The room's role-assigned, with the offer's storage lookups flushed. */
  async function assignHost(over: Record<string, unknown> = {}) {
    await act(async () => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [guest],
        recording: false,
        ...over,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  /** The real onDataChannel of the connection to the room's guest. */
  function guestChannel(label: string) {
    const channel = Object.assign(new EventTarget(), {
      label,
      readyState: 'open',
      send: vi.fn(),
      close: vi.fn(),
    }) as unknown as RTCDataChannel;
    act(() => {
      vi.mocked(PeerConnection)
        .mock.calls.map(([o]) => o)
        .reverse()
        .find((o) => o.remotePeerId === 'p-guest')!
        .onDataChannel!(channel);
    });
    return channel;
  }

  const ALL_SAVED = { take: 1, saved: 1, total: 1, missing: [], syncSaved: true };
  const saved = (source: 'journal' | 'failed') => ({
    name: 'guest_rec.mp4',
    bytes: source === 'failed' ? 0 : 10,
    source,
  });

  it('offers a resume after a reload only when this tab is idle and no other tab holds the take', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);

    vi.mocked(isTakeLockHeld).mockResolvedValueOnce(true);
    await assignHost();
    expect(result.current.state.resumeOffer).toBeNull();

    await assignHost();
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });

    guestChannel('recording#R1');
    await vi.waitFor(() =>
      expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: true })
    );

    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.resumeOffer).toBeNull();

    await assignHost();
    expect(result.current.state.resumeOffer).toBeNull();

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('is not offered to a guest, nor for another room, an unreadable, a dead or an ended journal', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([
      takeJournal({ room: 'other-room' }),
      takeJournal({ notesOk: false }),
      takeJournal({ dead: true }),
      takeJournal({ ended: true }),
    ]);

    await assignHost();
    guestChannel('recording#R1');
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.state.resumeOffer).toBeNull();

    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost({
      role: 'guest',
      peerId: 'p-guest',
      peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
    });
    expect(result.current.state.resumeOffer).toBeNull();
  });

  it('ignores a screen channel, and leaves the state alone while the offer stands', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });

    // A screen channel carries the key of the guest's file, but a screen
    // segment is never resumed, so the offer must not change — and an offer
    // that does not change must not cost a render.
    const before = result.current.state;
    guestChannel('recording-screen-1#R1');
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });
    expect(result.current.state).toBe(before);

    guestChannel('recording#R1');
    await vi.waitFor(() =>
      expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: true })
    );
  });

  it('resumes the same take and re-announces its id', async () => {
    const { result, joinedStream } = await hostAfterReload();
    const journal = takeJournal();
    vi.mocked(findTakeJournals).mockResolvedValue([journal]);
    await assignHost();
    guestChannel('recording#R1');
    await vi.waitFor(() =>
      expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: true })
    );

    vi.mocked(resumeHostRecording).mockResolvedValue({
      recordingId: 'rec-1',
      take: 1,
      hostStartMs: 1_000,
    });
    signalSent = [];

    await act(async () => {
      await result.current.resumeRecording();
    });

    const args = vi.mocked(resumeHostRecording).mock.calls[0]![0];
    expect(args.journal).toBe(journal);
    expect(args.channels.map((c) => c.channel.label)).toEqual(['recording#R1']);
    // The host's own post-crash part is recorded from the tracks this tab
    // joined with: the MP4 stream (no board, so its own tracks unmixed) and the
    // raw mic.
    expect(args.localStream.getVideoTracks()).toEqual([joinedStream.getVideoTracks()[0]]);
    expect(args.micStream?.getTracks()).toEqual(joinedStream.getTracks());
    expect(signalSent).toContainEqual({
      type: 'recording-started',
      recordingId: 'rec-1',
      kind: 'camera',
      filename: 'host_rec-1_resumed.mp4',
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.peerRecording).toBe(true);
    expect(result.current.state.resumeOffer).toBeNull();
    expect(result.current.state.takeStartedAt).toBe(1_000);

    // A marker taken now still sits on the original take's timeline: the
    // resumed take anchors it to the crash's hostStartMs (1_000 here), not to
    // the moment this tab rejoined.
    const markerFloor = Date.now() - 1_000;
    act(() => {
      result.current.addMarker('after resume');
    });
    const atMs = result.current.state.markers.at(-1)!.atMs;
    expect(atMs).toBeGreaterThanOrEqual(markerFloor);
    expect(atMs).toBeLessThan(markerFloor + 5_000);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('saves what was recorded into the chosen folder and reports it', async () => {
    const { result } = await hostAfterReload();
    const journal = takeJournal();
    vi.mocked(findTakeJournals).mockResolvedValue([journal]);
    await assignHost();
    const folder = fakeDirectory().dir;
    vi.mocked(pickRecordingDirectory).mockResolvedValue(folder as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      files: [saved('journal'), saved('failed')],
      json: 'sync_rec-1.json',
      chapters: false,
      unsaved: ['guest_rec.mp4'],
    });

    await act(async () => {
      await result.current.saveRecordingFromCall();
    });

    expect(vi.mocked(pickRecordingDirectory)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(saveRecoveredTake).mock.calls[0]![0]).toBe(journal);
    expect(vi.mocked(saveRecoveredTake).mock.calls[0]![1]).toBe(folder);
    expect(result.current.state.resumeOffer).toBeNull();
    expect(result.current.state.takeNotice).toEqual({ take: 1, saved: 1, total: 2, missing: ['guest_rec.mp4'], syncSaved: true });
  });

  it('re-reads an unread crash copy before saving from the call', async () => {
    const { result } = await hostAfterReload();
    const first = takeJournal({ unread: true });
    const second = takeJournal({ unread: false });
    vi.mocked(findTakeJournals).mockResolvedValueOnce([first]);
    await assignHost();
    const folder = fakeDirectory().dir;
    vi.mocked(pickRecordingDirectory).mockResolvedValue(folder as never);
    vi.mocked(findTakeJournals).mockResolvedValueOnce([second]);
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      files: [saved('journal')],
      json: 'sync_rec-1.json',
      chapters: false,
    });

    await act(async () => {
      await result.current.saveRecordingFromCall();
    });

    expect(vi.mocked(saveRecoveredTake).mock.calls[0]![0]).toBe(second);
    expect(vi.mocked(saveRecoveredTake).mock.calls[0]![1]).toBe(folder);
    expect(result.current.state.resumeOffer).toBeNull();
  });

  it('starts no second save while the folder prompt is open', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();

    let openPrompt: (dir: unknown) => void = () => {};
    vi.mocked(pickRecordingDirectory).mockReturnValue(
      new Promise((resolve) => {
        openPrompt = resolve;
      }) as never
    );
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      files: [saved('journal')],
      json: 'sync_rec-1.json',
      chapters: false,
    });

    let first = Promise.resolve();
    let second = Promise.resolve();
    await act(async () => {
      first = result.current.saveRecordingFromCall();
      second = result.current.saveRecordingFromCall();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(vi.mocked(pickRecordingDirectory)).toHaveBeenCalledTimes(1);

    await act(async () => {
      openPrompt(fakeDirectory().dir);
      await first;
      await second;
    });
    expect(vi.mocked(saveRecoveredTake)).toHaveBeenCalledTimes(1);
    expect(result.current.state.takeNotice).toEqual(ALL_SAVED);
    act(() => result.current.dismissTakeNotice());
    expect(result.current.state.takeNotice).toBeNull();
  });

  it('keeps the offer when the sync file could not be written', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      files: [saved('journal')],
      json: null,
      chapters: false,
      kept: true,
    });

    await act(async () => {
      await result.current.saveRecordingFromCall();
    });

    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });
    expect(result.current.state.takeNotice).toEqual({ ...ALL_SAVED, syncSaved: false });
  });

  it('changes nothing when the folder prompt is cancelled', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    vi.mocked(pickRecordingDirectory).mockRejectedValue(
      Object.assign(new Error('cancelled'), { name: 'AbortError' })
    );

    await act(async () => {
      await result.current.saveRecordingFromCall();
    });

    expect(vi.mocked(saveRecoveredTake)).not.toHaveBeenCalled();
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });
    expect(result.current.state.recordingError).toBeNull();

    vi.mocked(resumeHostRecording).mockRejectedValueOnce(
      Object.assign(new Error('cancelled'), { name: 'AbortError' })
    );
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.recordingError).toBeNull();
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });
  });

  it.each(['NotAllowedError', 'NotFoundError'])(
    'does not say to press Record, which drops the offer, when a folder is refused (%s)',
    async (name) => {
      const { result } = await hostAfterReload();
      vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
      await assignHost();
      const refusal = Object.assign(new Error('the reason'), { name });

      vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(refusal);
      await act(async () => {
        await result.current.saveRecordingFromCall();
      });
      expect(result.current.state.recordingError).toBe('Recording failed: the reason');

      guestChannel('recording#R1');
      vi.mocked(resumeHostRecording).mockRejectedValueOnce(refusal);
      await act(async () => {
        await result.current.resumeRecording();
      });
      expect(vi.mocked(resumeHostRecording)).toHaveBeenCalledTimes(1);
      expect(result.current.state.recordingError).toBe('Recording failed: the reason');
      expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: true });
    }
  );

  it('clears the offer and the saved notice when a new take starts', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      files: [saved('journal')],
      json: 'sync_rec-1.json',
      chapters: false,
    });
    await act(async () => {
      await result.current.saveRecordingFromCall();
    });
    expect(result.current.state.takeNotice).toEqual(ALL_SAVED);

    await assignHost();
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.resumeOffer).toBeNull();
    expect(result.current.state.takeNotice).toBeNull();

    await act(async () => {
      await result.current.endRecording();
    });
    await assignHost();
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });
    await act(async () => {
      await result.current.saveRecordingFromCall();
    });
    expect(result.current.state.takeNotice).toEqual(ALL_SAVED);

    act(() => {
      result.current.newTake();
    });
    expect(result.current.state.resumeOffer).toBeNull();
    expect(result.current.state.takeNotice).toBeNull();
  });

  // ---- one participant against another, and the two buttons against each other ----

  // New for every test: ending a take marks its handles.
  let resumed: RecordingHandles;
  beforeEach(() => {
    resumed = { recordingId: 'rec-1', take: 1, hostStartMs: 1_000 };
  });
  const vera = { peerId: 'p-vera', ordinal: 2, role: 'guest', displayName: 'Vera' };
  const walt = { peerId: 'p-walt', ordinal: 3, role: 'guest', displayName: 'Walt' };
  const other = { peerId: 'p-other', ordinal: 4, role: 'guest', displayName: 'Mallory' };
  const producer = { peerId: 'p-producer', ordinal: 5, role: 'producer', displayName: 'Pat' };
  const companion = { peerId: 'p-screen', ordinal: 6, role: 'guest', displayName: 'Deck', companion: true };

  const twoGuestFiles: TakeJournal['notes']['files'] = [
    { file: 'guest_rec-1.mp4', kind: 'camera', key: 'RV', slot: 0 },
    { file: 'guest_rec-1.wav', kind: 'wav', key: 'RV', slot: 0 },
    { file: 'guest2_rec-1.mp4', kind: 'camera', key: 'RW', slot: 1 },
  ];

  /** The real onDataChannel of the connection to one peer of the room. */
  function channelFrom(peerId: string, label: string) {
    const channel = Object.assign(new EventTarget(), {
      label,
      readyState: 'open',
      send: vi.fn(),
      close: vi.fn(),
    }) as unknown as RTCDataChannel;
    act(() => {
      vi.mocked(PeerConnection)
        .mock.calls.map(([o]) => o)
        .reverse()
        .find((o) => o.remotePeerId === peerId)!
        .onDataChannel!(channel);
    });
    return channel;
  }

  const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  it('keeps every guest in the resume when another participant opens channel after channel', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, walt, other, producer, companion] });
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);

    const camera = channelFrom('p-vera', 'recording#RV');
    const wav = channelFrom('p-vera', 'recording-audio#RV');
    const second = channelFrom('p-walt', 'recording#RW');
    await vi.waitFor(() => expect(result.current.state.resumeOffer?.canResume).toBe(true));

    for (let i = 0; i < 12; i += 1) channelFrom('p-other', `recording#x${i}`);
    for (let i = 0; i < 12; i += 1) channelFrom('p-producer', `recording-screen-1#y${i}`);
    channelFrom('p-producer', 'recording#RV');
    channelFrom('p-screen', 'recording#RV');
    channelFrom('p-screen', 'recording-screen-1#RV');
    await tick();
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: true });

    await act(async () => {
      await result.current.resumeRecording();
    });
    const channels = vi.mocked(resumeHostRecording).mock.calls[0]![0].channels;
    for (const kept of [camera, wav, second]) expect(channels.some((p) => p.channel === kept)).toBe(true);
    // One connection holds a camera and a WAV place and no more, whatever keys it invents.
    expect(channels.filter((p) => p.peerId === 'p-other').map((p) => p.channel.label)).toEqual(['recording#x11']);
    // Nobody who is not recorded, and no screen channel, is kept for a resume.
    expect(channels.map((p) => p.peerId).filter((id) => id === 'p-producer' || id === 'p-screen')).toEqual([]);
    expect(channels.some((p) => p.channel.label.startsWith('recording-screen'))).toBe(false);
    expect(channels).toHaveLength(4);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('keeps one camera and one audio channel per connection, the newest of each', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);

    guestChannel('recording#R1');
    const audio = guestChannel('recording-audio#R1');
    const rebound = guestChannel('recording#R9');

    await act(async () => {
      await result.current.resumeRecording();
    });
    const channels = vi.mocked(resumeHostRecording).mock.calls[0]![0].channels;
    expect(channels.map((p) => p.channel)).toEqual([audio, rebound]);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('forgets a pending channel that has closed when the list changes', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, walt] });

    const camera = channelFrom('p-vera', 'recording#RV') as unknown as { readyState: string };
    await vi.waitFor(() => expect(result.current.state.resumeOffer?.canResume).toBe(true));

    camera.readyState = 'closed';
    channelFrom('p-walt', 'recording-audio#zz');
    await vi.waitFor(() => expect(result.current.state.resumeOffer?.canResume).toBe(false));
  });

  it('keeps a problem reported while the take was being resumed', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');

    vi.mocked(resumeHostRecording).mockImplementationOnce(async (args) => {
      args.onWarn?.('The host’s own camera and microphone could not be recorded after the resume.');
      return resumed;
    });
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.recordingError).toBe(
      'The host’s own camera and microphone could not be recorded after the resume.'
    );
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('keeps an error reported while the take was being resumed, and clears an older one at the click', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');

    vi.mocked(resumeHostRecording).mockRejectedValueOnce(new Error('first try failed'));
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.recordingError).toMatch(/first try failed/);

    vi.mocked(resumeHostRecording).mockRejectedValueOnce(
      Object.assign(new Error('cancelled'), { name: 'AbortError' })
    );
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.recordingError).toBeNull();

    vi.mocked(resumeHostRecording).mockImplementationOnce(async (args) => {
      args.onError?.(new Error('A guest file could not be fully rebuilt from the crash copy.'));
      return resumed;
    });
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.recordingError).toMatch(/could not be fully rebuilt/);
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('carries the markers placed before the crash into the resumed take', async () => {
    const { result } = await hostAfterReload();
    const journal = takeJournal();
    journal.notes.markers = [
      { atMs: 60_000, label: 'Intro ends', from: 'host' },
      { atMs: 600_000, label: 'Great answer', from: 'guest', name: 'Bob' },
    ];
    vi.mocked(findTakeJournals).mockResolvedValue([journal]);
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue({ ...resumed, hostStartMs: Date.now() - 900_000 });

    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.markers.map((m) => m.label)).toEqual(['Intro ends', 'Great answer']);

    act(() => {
      result.current.addMarker('after the resume');
    });
    vi.mocked(buildSyncReport).mockClear();
    await act(async () => {
      await result.current.endRecording();
    });
    const markers = vi.mocked(buildSyncReport).mock.calls[0]![0].markers ?? [];
    expect(markers.map((m) => m.label)).toEqual(['Intro ends', 'Great answer', 'after the resume']);
    expect(markers.map((m) => m.atMs)).toEqual([...markers.map((m) => m.atMs)].sort((a, b) => a - b));
  });

  it('counts the restored markers of other participants against their limit, and not the host’s own', async () => {
    const { result } = await hostAfterReload();
    const journal = takeJournal();
    journal.notes.markers = [
      { atMs: 1, label: 'mine', from: 'host' },
      ...Array.from({ length: MAX_RELAYED_MARKERS - 1 }, (_, i) => ({
        atMs: 2 + i,
        label: `g${i}`,
        from: 'guest' as const,
      })),
    ];
    vi.mocked(findTakeJournals).mockResolvedValue([journal]);
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });

    const relay = () =>
      act(() => {
        emitSignal('marker', { type: 'marker', from: 'guest', fromPeerId: 'p-guest', label: 'more' });
      });
    relay();
    expect(result.current.state.markers).toHaveLength(MAX_RELAYED_MARKERS + 1);
    relay();
    expect(result.current.state.markers).toHaveLength(MAX_RELAYED_MARKERS + 1);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('tells the guests that a resumed take has ended when it is saved', async () => {
    // Removal that must fail this test: the record of who was told, which a resume makes as it announces the take again.
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    await act(async () => {
      await result.current.endRecording();
    });
    expect(signalSent).toContainEqual({ type: 'recording-stop', recordingId: resumed.recordingId });
  });

  it('starts one resume for two clicks, and no save under it', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    let finish: (h: typeof resumed) => void = () => {};
    vi.mocked(resumeHostRecording).mockImplementation(
      () => new Promise((resolve) => { finish = resolve as never; }) as never
    );
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({ files: [], json: 'sync_rec-1.json', chapters: false });

    let first = Promise.resolve();
    let second = Promise.resolve();
    let save = Promise.resolve();
    await act(async () => {
      first = result.current.resumeRecording();
      second = result.current.resumeRecording();
      save = result.current.saveRecordingFromCall();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(vi.mocked(resumeHostRecording)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(pickRecordingDirectory)).not.toHaveBeenCalled();
    expect(result.current.state.recoveryBusy).toBe(true);

    await act(async () => {
      finish(resumed);
      await first;
      await second;
      await save;
    });
    expect(vi.mocked(saveRecoveredTake)).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.recoveryBusy).toBe(false);
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('starts no resume while a save of the same crash copy is running', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    let finishSave: (r: unknown) => void = () => {};
    vi.mocked(saveRecoveredTake).mockReturnValue(
      new Promise((resolve) => { finishSave = resolve; }) as never
    );
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);

    let save = Promise.resolve();
    await act(async () => {
      save = result.current.saveRecordingFromCall();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await result.current.resumeRecording();
    });
    expect(vi.mocked(resumeHostRecording)).not.toHaveBeenCalled();
    expect(result.current.state.recoveryBusy).toBe(true);

    await act(async () => {
      finishSave({ files: [saved('journal')], json: 'sync_rec-1.json', chapters: false });
      await save;
    });
    expect(result.current.state.phase).not.toBe('recording');
    expect(result.current.state.recoveryBusy).toBe(false);
  });

  it('resends a lost recording-stop on reconnect and skips ended, unknown, empty, absent, or failed-with-journal takes', async () => {
    const { result } = await hostAfterReload();
    await assignHost();

    let rec1 = '';
    vi.mocked(startHostRecording).mockImplementationOnce(async (args) => {
      rec1 = args.recordingId;
      return { recordingId: rec1, backup: { markFinalized: vi.fn().mockResolvedValue(undefined) }, hostStartMs: Date.now() } as never;
    });
    await act(async () => { await result.current.startRecording(); });

    let releaseEnd!: () => void;
    vi.mocked(endHostRecording).mockImplementationOnce(
      () => new Promise((resolve) => { releaseEnd = () => resolve({ sha256: 'a', totalBytes: 1, backup: null } as never); }) as never
    );
    let ending!: Promise<void>;
    await act(async () => {
      ending = result.current.endRecording();
      await new Promise((r) => setTimeout(r, 0));
    });

    // Still ending (`mine.ending === true`): resends stop when Room says take is still open.
    signalSent.length = 0;
    await assignHost({ recording: true, take: { id: rec1, ended: false } });
    expect(signalSent.filter((m) => m.type === 'recording-stop')).toEqual([{ type: 'recording-stop', recordingId: rec1 }]);
    expect(result.current.state.peerRecording).toBe(false);

    await act(async () => {
      releaseEnd();
      await ending;
    });

    // After end, both recording true and false resend stop.
    for (const recording of [true, false]) {
      signalSent.length = 0;
      await assignHost({ recording, take: { id: rec1, ended: false } });
      expect(signalSent.filter((m) => m.type === 'recording-stop')).toEqual([{ type: 'recording-stop', recordingId: rec1 }]);
      expect(result.current.state.peerRecording).toBe(false);
    }

    // Ended, other id, empty id, or absent take send nothing.
    for (const over of [
      { recording: false, take: { id: rec1, ended: true } },
      { recording: true, take: { id: 'other-take', ended: false } },
      { recording: true, take: { id: '', ended: false } },
      { recording: false },
    ]) {
      signalSent.length = 0;
      await assignHost(over);
      expect(signalSent.filter((m) => m.type === 'recording-stop')).toEqual([]);
    }

    // Take 2 recorded and ended offline: Room still holding rec-1 resends for rec-1.
    let rec2 = '';
    vi.mocked(startHostRecording).mockImplementationOnce(async (args) => {
      rec2 = args.recordingId;
      return { recordingId: rec2, backup: { markFinalized: vi.fn().mockResolvedValue(undefined) }, hostStartMs: Date.now() } as never;
    });
    await act(async () => {
      result.current.newTake();
      await result.current.startRecording();
    });
    await act(async () => { await result.current.endRecording(); });
    signalSent.length = 0;
    await assignHost({ recording: true, take: { id: rec1, ended: false } });
    expect(signalSent.filter((m) => m.type === 'recording-stop')).toEqual([{ type: 'recording-stop', recordingId: rec1 }]);

    // While Take 3 runs, Room still holding rec-1 (ended offline) sends no stop and re-announces Take 3.
    let rec3 = '';
    vi.mocked(startHostRecording).mockImplementationOnce(async (args) => {
      rec3 = args.recordingId;
      return { recordingId: rec3, backup: { markFinalized: vi.fn().mockResolvedValue(undefined) }, hostStartMs: Date.now() } as never;
    });
    await act(async () => {
      result.current.newTake();
      await result.current.startRecording();
    });
    signalSent.length = 0;
    await assignHost({ recording: true, take: { id: rec1, ended: false } });
    expect(signalSent.filter((m) => m.type === 'recording-stop')).toEqual([]);
    expect(signalSent.filter((m) => m.type === 'recording-started')).toEqual([
      { type: 'recording-started', recordingId: rec3, kind: 'camera', filename: `host_${rec3}.mp4` },
    ]);
    // Same id or empty id sends no re-announcement.
    for (const id of [rec3, '']) {
      signalSent.length = 0;
      await assignHost({ recording: true, take: { id, ended: false } });
      expect(signalSent.filter((m) => m.type === 'recording-started')).toEqual([]);
    }
    await act(async () => { await result.current.endRecording(); });

    // A take whose endHostRecording rejected with a journal removes its id so it is not stopped.
    let rec4 = '';
    vi.mocked(startHostRecording).mockImplementationOnce(async (args) => {
      rec4 = args.recordingId;
      return { recordingId: rec4, journal: { flushNotes: vi.fn() }, backup: { stop: vi.fn().mockResolvedValue(null), markFinalized: vi.fn() }, hostStartMs: Date.now() } as never;
    });
    vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
    await act(async () => {
      result.current.newTake();
      await result.current.startRecording();
    });
    await act(async () => { await result.current.endRecording(); });
    signalSent.length = 0;
    await assignHost({ recording: true, take: { id: rec4, ended: false } });
    expect(signalSent.filter((m) => m.type === 'recording-stop')).toEqual([]);
  });

  it('resends a lost stop for a take saved via saveRecordingFromCall when not kept', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({ files: [saved('journal')], json: 'sync_rec-1.json', chapters: false });

    await act(async () => {
      await result.current.saveRecordingFromCall();
    });
    signalSent.length = 0;
    await assignHost({ recording: true, take: { id: 'rec-1', ended: false } });
    expect(signalSent.filter((m) => m.type === 'recording-stop')).toEqual([{ type: 'recording-stop', recordingId: 'rec-1' }]);
  });

  it('lets the host try again after a resume that failed or whose folder prompt was dismissed', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');

    vi.mocked(resumeHostRecording).mockRejectedValueOnce(
      Object.assign(new Error('cancelled'), { name: 'AbortError' })
    );
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.recoveryBusy).toBe(false);

    vi.mocked(resumeHostRecording).mockRejectedValueOnce(new Error('disk'));
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.recoveryBusy).toBe(false);

    vi.mocked(resumeHostRecording).mockResolvedValueOnce(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(vi.mocked(resumeHostRecording)).toHaveBeenCalledTimes(3);
    expect(result.current.state.phase).toBe('recording');
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('binds the channels that arrive while the take is being resumed, and only those', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, walt] });
    const early = channelFrom('p-vera', 'recording#RV');

    const ingest = () => ({
      receiver: { answerResume: vi.fn(), handleMessage: vi.fn() },
      ref: { current: null as RTCDataChannel | null },
      writer: {},
    });
    const veraCamera = ingest();
    const veraWav = ingest();
    const waltCamera = ingest();
    const handles = {
      ...resumed,
      dir: fakeDirectory().dir,
      receiver: veraCamera.receiver,
      channelRef: veraCamera.ref,
      guestSlots: new Map([['RV', 0], ['RW', 1]]),
      guestReceivers: new Map([['RV:wav', veraWav], ['RW:mp4', waltCamera]]),
    };
    let finish: () => void = () => {};
    vi.mocked(resumeHostRecording).mockImplementation(
      () => new Promise((resolve) => { finish = () => resolve(handles as never); }) as never
    );
    let resuming = Promise.resolve();
    await act(async () => {
      resuming = result.current.resumeRecording();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // The folder prompt or the replay is still running when these two arrive.
    const lateAudio = channelFrom('p-vera', 'recording-audio#RV');
    const lateCamera = channelFrom('p-walt', 'recording#RW');
    await act(async () => {
      finish();
      await resuming;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(vi.mocked(resumeHostRecording).mock.calls[0]![0].channels.map((p) => p.channel)).toEqual([early]);
    expect(veraWav.ref.current).toBe(lateAudio);
    expect(veraWav.receiver.answerResume).toHaveBeenCalledTimes(1);
    expect(waltCamera.ref.current).toBe(lateCamera);
    expect(waltCamera.receiver.answerResume).toHaveBeenCalledTimes(1);
    // The channel the resume was given is the resume's to bind, once.
    expect(veraCamera.ref.current).toBeNull();
    expect(veraCamera.receiver.answerResume).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('tells the guests the take has ended once it is saved from the call', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      files: [saved('journal')],
      json: 'sync_rec-1.json',
      chapters: false,
    });
    signalSent = [];

    await act(async () => {
      await result.current.saveRecordingFromCall();
    });
    expect(signalSent).toContainEqual({ type: 'recording-stop', recordingId: 'rec-1' });
    expect(result.current.state.resumeOffer).toBeNull();
  });

  it('tells the guests nothing while the crash copy is kept', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({ files: [saved('journal')], json: null, chapters: false, kept: true });
    signalSent = [];

    await act(async () => {
      await result.current.saveRecordingFromCall();
    });
    expect(signalSent.map((m) => m.type)).not.toContain('recording-stop');
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });

    expect(result.current.state.takeNotice).toEqual({ ...ALL_SAVED, syncSaved: false });

    // The take is still here to resume, and the line about the save goes when it is.
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(vi.mocked(resumeHostRecording)).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.takeNotice).toBeNull();

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('calls a take saved once its crash copy is in a folder in full, by its number and its start', async () => {
    const { result } = await hostAfterReload();
    const offer = async (hostStartMs = 1_000_000) => {
      const journal = takeJournal();
      vi.mocked(findTakeJournals).mockResolvedValue([{ ...journal, notes: { ...journal.notes, hostStartMs } } as never]);
      await assignHost();
    };
    const save = async (result_: Awaited<ReturnType<typeof saveRecoveredTake>>) => {
      vi.mocked(saveRecoveredTake).mockResolvedValue(result_);
      await act(async () => void (await result.current.saveRecordingFromCall()));
    };
    const verdicts = () => result.current.state.takes.map((t) => [t.take, t.verdict, t.files]);
    const whole = { files: [saved('journal'), saved('journal')], json: 'sync_rec-1.json', chapters: false };
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);

    // The second time the same take goes on once more, and it is still one take.
    for (let time = 0; time < 2; time++) {
      await offer();
      guestChannel('recording#R1');
      vi.mocked(resumeHostRecording).mockResolvedValue({ ...resumed, take: 1, hostStartMs: 1_000_000, slotPeerIds: new Map([[0, 'p-guest']]) });
      await act(async () => void (await result.current.resumeRecording()));
      vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
      await act(async () => void (await result.current.endRecording()));
      expect(verdicts()).toEqual([[1, 'failed', 0]]);
    }

    // An older crash copy can have the same number.
    await offer(500_000);
    await save(whole);
    expect(verdicts()).toEqual([[1, 'failed', 0]]);

    await offer();
    await save({ ...whole, kept: true });
    expect(verdicts()).toEqual([[1, 'failed', 0]]);
    await save({ ...whole, files: [saved('journal'), saved('failed')], unsaved: ['host.mp4'] });
    expect(verdicts()).toEqual([[1, 'failed', 0]]);
    // Neither of these is in `unsaved`: a guest's file with nothing in the crash copy, and a host camera without a picture.
    for (const lost of [saved('failed'), { ...saved('journal'), source: 'backup' as const, noPicture: true as const }]) {
      await offer();
      await save({ ...whole, files: [saved('journal'), lost] });
      expect(verdicts()).toEqual([[1, 'failed', 0]]);
    }

    await offer();
    await save(whole);
    expect(verdicts()).toEqual([[1, 'saved', 2]]);
  });

  /** The host's end of a guest's file of three pieces. The folder refuses the one at `refuses`, and the last `late` of them are still on their way. */
  async function guestFile({ refuses = -1, late = 0 } = {}) {
    let writes = 0;
    const write = async () => {
      if (writes++ === refuses) throw new Error('the drive is gone');
    };
    const receiver = new ChunkReceiver({
      recordingId: 'rec-1',
      writer: { fileName: 'guest-vera_rec-1.mp4', isClosed: false, write } as never,
      sendControl: () => {},
      onError: () => {},
    });
    for (let idx = 0; idx < 3 - late; idx++) {
      await receiver.handleMessage(encodeChunkHeader({ idx, offset: idx * 4, size: 4, ts: 0 }));
      await receiver.handleMessage(new ArrayBuffer(4));
    }
    if (!late) {
      await receiver.handleMessage(JSON.stringify({ type: 'recording-finalized', recordingId: 'rec-1', totalBytes: 12, sha256: '', lastIdx: 2 }));
    }
    return receiver;
  }
  const CUT = [{ who: 'Bob', own: false, kind: 'video', endedEarly: false }];

  it.each<[string, () => Promise<Record<string, unknown>>, unknown[]]>([
    ['a guest’s file of which the folder refused a piece', async () => ({ receiver: await guestFile({ refuses: 1 }) }), CUT],
    ['a guest’s file whose end was still on its way', async () => ({ receiver: await guestFile({ late: 1 }) }), CUT],
    ['nothing of a guest’s file that came whole', async () => ({}), []],
    [
      'a shared screen that has no file',
      async () => ({ shareLost: new Set(['Vera’s shared screen was not recorded in full.']) }),
      [{ who: null, own: false, kind: null, endedEarly: false }],
    ],
    ['a guest who has no file at all', async () => ({ slotPeerIds: new Map() }), [{ who: null, own: false, kind: null, endedEarly: false }]],
  ])('keeps %s in mind when a save that failed is done again', async (_what, handles, trouble) => {
    const { result } = await hostAfterReload();
    const offer = async () => {
      const journal = takeJournal();
      vi.mocked(findTakeJournals).mockResolvedValue([{ ...journal, notes: { ...journal.notes, hostStartMs: 1_000_000 } } as never]);
      await assignHost();
    };
    await offer();
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue({
      recordingId: 'rec-1',
      take: 1,
      hostStartMs: 1_000_000,
      guestWriter: { fileName: 'guest-vera_rec-1.mp4', close: async () => {} },
      receiver: await guestFile(),
      slotPeerIds: new Map([[0, 'p-guest']]),
      slotNames: new Map([[0, 'Vera']]),
      ...(await handles()),
    } as never);
    await act(async () => void (await result.current.resumeRecording()));
    vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
    await act(async () => void (await result.current.endRecording()));
    // Until it is saved nothing counts but that it is not.
    expect(result.current.state.takes).toMatchObject([{ verdict: 'failed', trouble: [] }]);

    await offer();
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({ files: [saved('journal')], json: 'sync_rec-1.json', chapters: false });
    await act(async () => void (await result.current.saveRecordingFromCall()));
    expect(result.current.state.takes).toMatchObject([{ verdict: trouble.length ? 'attention' : 'saved', files: 1, trouble }]);
  });

  it('names the files that were not saved', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    const lost = (name: string) => ({ name, bytes: 0, source: 'failed' as const });
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      files: [saved('journal'), lost('guest2_rec.mp4'), lost('guest2_rec.wav')],
      json: null,
      chapters: false,
      kept: true,
      unsaved: ['guest2_rec.mp4', 'guest2_rec.wav'],
    });
    await act(async () => {
      await result.current.saveRecordingFromCall();
    });
    expect(result.current.state.takeNotice).toEqual({
      take: 1,
      saved: 1,
      total: 3,
      missing: ['guest2_rec.mp4', 'guest2_rec.wav'],
      syncSaved: false,
    });

    // A file that the folder had already, in full, is there.
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      files: [{ name: 'guest_rec.mp4', bytes: 10, source: 'kept' }, lost('b.mp4')],
      json: 'sync_rec-1.json',
      chapters: false,
      unsaved: ['b.mp4'],
    });
    await act(async () => {
      await result.current.saveRecordingFromCall();
    });
    expect(result.current.state.takeNotice).toEqual({ take: 1, saved: 1, total: 2, missing: ['b.mp4'], syncSaved: true });
  });

  it('drops the offer when storage answers while the new take’s folder prompt is open', async () => {
    const { result } = await hostAfterReload();
    let found: (j: TakeJournal[]) => void = () => {};
    vi.mocked(findTakeJournals).mockImplementation(() => new Promise((resolve) => { found = resolve; }));
    await assignHost();

    const start = vi.mocked(startHostRecording).getMockImplementation()!;
    let pick: () => void = () => {};
    vi.mocked(startHostRecording).mockImplementationOnce(
      (args) => new Promise((resolve) => { pick = () => resolve(start(args) as never); }) as never
    );
    let starting = Promise.resolve();
    await act(async () => {
      starting = result.current.startRecording();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      found([takeJournal()]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    guestChannel('recording#R1');
    await act(async () => {
      pick();
      await starting;
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.resumeOffer).toBeNull();

    await act(async () => {
      await result.current.endRecording();
    });
  });
  it('keeps the offer and tells the guests nothing when a file is not in the folder in full', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      // The second file stopped short; the third had nothing in the crash copy to save.
      files: [
        saved('journal'),
        { name: 'guest2_rec.mp4', bytes: 4, source: 'failed' },
        { name: 'guest2_rec.wav', bytes: 0, source: 'failed' },
      ],
      json: 'sync_rec-1.json',
      chapters: false,
      kept: true,
      unsaved: ['guest2_rec.mp4'],
    });
    signalSent = [];

    await act(async () => {
      await result.current.saveRecordingFromCall();
    });
    expect(signalSent.map((m) => m.type)).not.toContain('recording-stop');
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });
    expect(result.current.state.takeNotice).toEqual({
      take: 1,
      saved: 1,
      total: 3,
      missing: ['guest2_rec.mp4', 'guest2_rec.wav'],
      syncSaved: true,
    });
  });
  // ---- guests left recording, call-audio copies, the take's own lines ----

  const stops = () => signalSent.filter((m) => m.type === 'recording-stop');
  const lena = { type: 'peer-joined', peerId: 'p-lena', ordinal: 7, role: 'guest', displayName: 'Lena' };
  const wait = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('tells a guest still recording a take this room has no crash copy of, once per connection', async () => {
    await hostAfterReload();
    // Storage holds a crash copy, but of another room.
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ room: 'other-room' })]);
    await assignHost({ peers: [vera, walt, producer, companion] });
    signalSent = [];

    // Someone who is never recorded proves nothing by opening a channel.
    channelFrom('p-producer', 'recording#RP');
    channelFrom('p-screen', 'recording#RS');
    expect(stops()).toEqual([]);

    channelFrom('p-vera', 'recording#RV');
    expect(stops()).toEqual([{ type: 'recording-stop', recordingId: '' }]);

    // The Room relayed that stop to everyone in it: the same connection's
    // second channel and another guest's channels send no other.
    channelFrom('p-vera', 'recording-audio#RV');
    channelFrom('p-walt', 'recording#RW');
    channelFrom('p-walt', 'recording-audio#RW');
    expect(stops()).toHaveLength(1);

    // A guest that joins afterwards, still recording, has not heard it.
    act(() => {
      emitSignal('peer-joined', lena);
    });
    channelFrom('p-lena', 'recording#RL');
    channelFrom('p-lena', 'recording-audio#RL');
    expect(stops()).toHaveLength(2);
  });

  it('tells a guest whose channels were already waiting once storage has answered', async () => {
    await hostAfterReload();
    let found: (j: TakeJournal[]) => void = () => {};
    vi.mocked(findTakeJournals).mockImplementation(() => new Promise((resolve) => { found = resolve; }));
    await assignHost();
    signalSent = [];

    guestChannel('recording#R1');
    guestChannel('recording-audio#R1');
    expect(stops()).toEqual([]);

    await act(async () => {
      found([]);
      await wait();
    });
    expect(stops()).toEqual([{ type: 'recording-stop', recordingId: '' }]);
  });

  it.each([
    ['one it offers to resume', false],
    ['one another tab is working on', true],
  ])('tells nobody while this browser holds a crash copy that could be continued: %s', async (_case, lockHeld) => {
    await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    vi.mocked(isTakeLockHeld).mockResolvedValue(lockHeld);
    await assignHost();
    signalSent = [];

    guestChannel('recording#R1');
    guestChannel('recording-audio#R1');
    await tick();
    expect(stops()).toEqual([]);
  });

  it.each([
    ['its notes cannot be read', { notesOk: false }],
    ['its commits had stopped', { dead: true }],
  ])('tells a guest when the only crash copy of the room cannot be continued: %s', async (_case, over) => {
    await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal(over)]);
    await assignHost();
    signalSent = [];

    guestChannel('recording#R1');
    await tick();
    expect(stops()).toEqual([{ type: 'recording-stop', recordingId: '' }]);
  });

  it('sends no stop into a take that started while storage was still being read', async () => {
    const { result } = await hostAfterReload();
    let found: (j: TakeJournal[]) => void = () => {};
    vi.mocked(findTakeJournals).mockImplementation(() => new Promise((resolve) => { found = resolve; }));
    await assignHost();

    const start = vi.mocked(startHostRecording).getMockImplementation()!;
    let pick: () => void = () => {};
    vi.mocked(startHostRecording).mockImplementationOnce(
      (args) => new Promise((resolve) => { pick = () => resolve(start(args) as never); }) as never
    );
    let starting = Promise.resolve();
    await act(async () => {
      starting = result.current.startRecording();
      await wait();
    });
    // The folder prompt is open: a channel from a take that is gone arrives.
    guestChannel('recording#R1');
    await act(async () => {
      pick();
      await starting;
    });
    expect(result.current.state.phase).toBe('recording');
    signalSent = [];

    await act(async () => {
      found([]);
      await wait();
    });
    expect(stops()).toEqual([]);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('after a save from the call, tells only a guest that has not heard the stop', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      files: [saved('journal')],
      json: 'sync_rec-1.json',
      chapters: false,
    });
    signalSent = [];

    await act(async () => {
      await result.current.saveRecordingFromCall();
    });
    expect(stops()).toEqual([{ type: 'recording-stop', recordingId: 'rec-1' }]);

    // The guest that was in the room heard it; its next channel sends no other.
    guestChannel('recording-audio#R1');
    expect(stops()).toHaveLength(1);

    // One that comes back later, still recording, is told: the crash copy is gone.
    act(() => {
      emitSignal('peer-joined', lena);
    });
    channelFrom('p-lena', 'recording#RL');
    expect(stops()).toEqual([
      { type: 'recording-stop', recordingId: 'rec-1' },
      { type: 'recording-stop', recordingId: '' },
    ]);
  });

  it('keeps a call-audio copy of the guests a resume took up again, and of one bound just after', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, walt] });
    channelFrom('p-vera', 'recording#RV');

    const waltCamera = {
      receiver: { answerResume: vi.fn(), handleMessage: vi.fn() },
      ref: { current: null as RTCDataChannel | null },
      writer: {},
    };
    const handles = {
      ...resumed,
      // What the resume bound: Vera's camera, from the channel it was given.
      slotPeerIds: new Map([[0, 'p-vera']]),
      guestSlots: new Map([['RV', 0], ['RW', 1]]),
      guestReceivers: new Map([['RW:mp4', waltCamera]]),
    };
    let finish: () => void = () => {};
    vi.mocked(resumeHostRecording).mockImplementation(
      () => new Promise((resolve) => { finish = () => resolve(handles as never); }) as never
    );
    let resuming = Promise.resolve();
    await act(async () => {
      resuming = result.current.resumeRecording();
      await wait();
    });
    channelFrom('p-walt', 'recording#RW');
    vi.mocked(syncCallCopies).mockClear();
    await act(async () => {
      finish();
      await resuming;
      await wait();
    });

    const copied = vi.mocked(syncCallCopies).mock.calls.at(-1)![1].map((p) => p.peerId);
    expect(copied).toEqual(['p-vera', 'p-walt']);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('numbers the take after a resumed take one higher', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ take: 1 })]);
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    await act(async () => {
      await result.current.endRecording();
    });

    vi.mocked(findTakeJournals).mockResolvedValue([]);
    act(() => {
      result.current.newTake();
    });
    vi.mocked(startHostRecording).mockClear();
    await act(async () => {
      await result.current.startRecording();
    });
    expect(vi.mocked(startHostRecording).mock.calls[0]![0].take).toBe(2);
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('records the next take into the folder of the take it resumed', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    const folder = fakeDirectory().dir;
    vi.mocked(resumeHostRecording).mockResolvedValue({ ...resumed, dir: folder } as never);
    await act(async () => {
      await result.current.resumeRecording();
    });
    await act(async () => {
      await result.current.endRecording();
    });

    act(() => {
      result.current.newTake();
    });
    vi.mocked(startHostRecording).mockClear();
    await act(async () => {
      await result.current.startRecording();
    });
    expect(vi.mocked(startHostRecording).mock.calls[0]![0].dir).toBe(folder);
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('starts no fresh take while a resume or a save is running', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    await vi.waitFor(() => expect(result.current.state.resumeOffer?.canResume).toBe(true));
    vi.mocked(startHostRecording).mockClear();

    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    let finishSave: (r: unknown) => void = () => {};
    vi.mocked(saveRecoveredTake).mockReturnValueOnce(
      new Promise((resolve) => { finishSave = resolve; }) as never
    );
    let save = Promise.resolve();
    await act(async () => {
      save = result.current.saveRecordingFromCall();
      await wait();
      await result.current.startRecording();
    });
    expect(vi.mocked(startHostRecording)).not.toHaveBeenCalled();
    // The offer was not closed by the refused Record, and the save's verdict still decides.
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: true });
    await act(async () => {
      finishSave({ files: [saved('journal')], json: null, chapters: false, kept: true });
      await save;
    });

    let finish: (h: typeof resumed) => void = () => {};
    vi.mocked(resumeHostRecording).mockImplementation(
      () => new Promise((resolve) => { finish = resolve as never; }) as never
    );
    let resuming = Promise.resolve();
    await act(async () => {
      resuming = result.current.resumeRecording();
      await wait();
      await result.current.startRecording();
    });
    expect(vi.mocked(startHostRecording)).not.toHaveBeenCalled();
    await act(async () => {
      finish(resumed);
      await resuming;
    });
    expect(result.current.state.phase).toBe('recording');

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('ends the countdown when a resume begins, sending 0 once before recording-started', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    await vi.waitFor(() => expect(result.current.state.resumeOffer?.canResume).toBe(true));
    vi.mocked(startHostRecording).mockClear();
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.chooseFolder();
    });

    vi.useFakeTimers();
    try {
      signalSent.length = 0;
      let counting = Promise.resolve();
      await act(async () => {
        counting = result.current.recordWithCountdown();
        await vi.advanceTimersByTimeAsync(1000);
        await result.current.resumeRecording();
      });
      expect(result.current.state.countdownEndsAt).toBeNull();
      const sentAfterResume = signalSent.length;
      act(() => {
        result.current.cancelCountdown();
      });
      expect(signalSent).toHaveLength(sentAfterResume);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
        await counting;
      });
      const zeros = signalSent
        .map((m, i) => (m.type === 'recording-countdown' && m.seconds === 0 ? i : -1))
        .filter((i) => i >= 0);
      const started = signalSent.findIndex((m) => m.type === 'recording-started');
      expect(zeros).toHaveLength(1);
      expect(started).toBeGreaterThan(zeros[0]!);
      expect(result.current.state.phase).toBe('recording');
      expect(vi.mocked(startHostRecording)).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('ends the countdown when a save begins, sending 0 once and letting the next Record count again', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    await vi.waitFor(() => expect(result.current.state.resumeOffer?.canResume).toBe(true));
    vi.mocked(startHostRecording).mockClear();
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    vi.mocked(saveRecoveredTake).mockResolvedValue({
      files: [saved('journal')],
      json: 'sync_rec-1.json',
      chapters: false,
    });
    await act(async () => {
      await result.current.chooseFolder();
    });

    vi.useFakeTimers();
    try {
      signalSent.length = 0;
      let counting = Promise.resolve();
      await act(async () => {
        counting = result.current.recordWithCountdown();
        await vi.advanceTimersByTimeAsync(1000);
        await result.current.saveRecordingFromCall();
      });
      expect(result.current.state.countdownEndsAt).toBeNull();
      const sentAfterSave = signalSent.length;
      act(() => {
        result.current.cancelCountdown();
      });
      expect(signalSent).toHaveLength(sentAfterSave);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
        await counting;
      });
      expect(signalSent.filter((m) => m.type === 'recording-countdown' && m.seconds === 0)).toHaveLength(1);
      expect(vi.mocked(startHostRecording)).not.toHaveBeenCalled();

      await act(async () => {
        counting = result.current.recordWithCountdown();
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(result.current.state.countdownEndsAt).not.toBeNull();
      expect(signalSent.filter((m) => m.type === 'recording-countdown' && m.seconds === 3)).toHaveLength(2);
      await act(async () => {
        result.current.cancelCountdown();
        await counting;
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts no countdown while a resume is still running', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    await vi.waitFor(() => expect(result.current.state.resumeOffer?.canResume).toBe(true));
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    await act(async () => {
      await result.current.chooseFolder();
    });
    let finish: (h: RecordingHandles) => void = () => {};
    vi.mocked(resumeHostRecording).mockReturnValue(new Promise((resolve) => { finish = resolve; }));

    vi.useFakeTimers();
    try {
      signalSent.length = 0;
      let resuming = Promise.resolve();
      let counting = Promise.resolve();
      await act(async () => {
        resuming = result.current.resumeRecording();
        counting = result.current.recordWithCountdown();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(signalSent.filter((m) => m.type === 'recording-countdown')).toEqual([]);
      expect(result.current.state.countdownEndsAt).toBeNull();
      await act(async () => {
        finish(resumed);
        await resuming;
        await vi.advanceTimersByTimeAsync(5000);
        await counting;
      });
    } finally {
      vi.useRealTimers();
    }
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('opens no picker while a resume runs, and keeps the folder the resume was given', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    await vi.waitFor(() => expect(result.current.state.resumeOffer?.canResume).toBe(true));
    let finish: (h: RecordingHandles) => void = () => {};
    vi.mocked(resumeHostRecording).mockReturnValue(new Promise((resolve) => { finish = resolve; }));

    let resuming = Promise.resolve();
    await act(async () => {
      resuming = result.current.resumeRecording();
      await result.current.chooseFolder();
    });
    expect(vi.mocked(pickRecordingDirectory)).not.toHaveBeenCalled();
    expect(result.current.state.folderName).toBeNull();

    await act(async () => {
      finish({ ...resumed, dir: { ...fakeDirectory().dir, name: 'Podcast' } });
      await resuming;
    });
    expect(result.current.state.folderName).toBe('Podcast');
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('says in the take’s own line when the crash copy stops on a resumed take', async () => {
    const { result } = await hostAfterReload();
    const journal = takeJournal();
    vi.mocked(findTakeJournals).mockResolvedValue([journal]);
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    const warn = vi.mocked(resumeHostRecording).mock.calls[0]![0].onWarn!;

    // A warning of another kind, with the crash copy alive, is only a banner.
    act(() => warn('Some files were late.', 'guest-part'));
    expect(result.current.state.recordingError).toBe('Some files were late.');
    expect(result.current.state.unprotectedRecording).toBe(false);

    // One file's crash copy stopping is a fact of its own, and the banner stays.
    act(() => warn('Crash protection stopped for this take — browser storage would not take it.', 'no-crash-copy'));
    expect(result.current.state.recordingError).toBe('Some files were late.');
    expect(result.current.state.unprotectedRecording).toBe(true);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('reads a dead crash copy from the journal when the warning says something else', async () => {
    const { result } = await hostAfterReload();
    const journal = takeJournal();
    vi.mocked(findTakeJournals).mockResolvedValue([journal]);
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    const warn = vi.mocked(resumeHostRecording).mock.calls[0]![0].onWarn!;

    (journal as { dead: boolean }).dead = true;
    act(() => warn('Local storage is unavailable — backup lives in memory only.'));
    expect(result.current.state.unprotectedRecording).toBe(true);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('ignores a warning that arrives after the resumed take has ended', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    const warn = vi.mocked(resumeHostRecording).mock.calls[0]![0].onWarn!;
    await act(async () => {
      await result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('done');

    act(() => warn('Crash protection stopped for this take — browser storage would not take it.', 'no-crash-copy'));
    expect(result.current.state.recordingError).toBeNull();
    expect(result.current.state.unprotectedRecording).toBe(false);

    // Nor does it mark the take after it.
    vi.mocked(findTakeJournals).mockResolvedValue([]);
    act(() => {
      result.current.newTake();
    });
    await act(async () => {
      await result.current.startRecording();
    });
    act(() => warn('Crash protection stopped for this take — browser storage would not take it.', 'no-crash-copy'));
    expect(result.current.state.recordingError).toBeNull();
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('says whose screen share is not being recorded after a resume', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, walt, producer, companion] });
    channelFrom('p-vera', 'recording#RV');
    // Vera was presenting when the host reloaded, and so was the present-only
    // device; a producer is never recorded, so its channel says nothing.
    channelFrom('p-vera', 'recording-screen-2');
    const idle = [channelFrom('p-vera', 'recording-screen-3'), channelFrom('p-screen', 'recording-screen-1')];
    channelFrom('p-producer', 'recording-screen-1');

    vi.mocked(resumeHostRecording).mockImplementationOnce(async (args) => {
      args.onError?.(new Error('A guest file could not be fully rebuilt from the crash copy.'));
      return resumed;
    });
    await act(async () => {
      await result.current.resumeRecording();
    });
    // Beside what the resume itself reported, never in its place.
    expect(result.current.state.recordingError).toBe(
      'Recording failed: A guest file could not be fully rebuilt from the crash copy.'
    );
    expect(result.current.state.unrecordedScreens).toEqual(['Vera', 'Deck']);
    // Nothing reads those channels. The close is what tells the sharers.
    for (const channel of idle) expect(channel.close).toHaveBeenCalledTimes(1);
    expect(bindHostScreenChannel).not.toHaveBeenCalled();

    // Vera's connection is rebuilt later: the channel it brings is taken up.
    act(() => {
      emitSignal('peer-left', { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-vera' });
      emitSignal('peer-joined', { type: 'peer-joined', ...vera });
    });
    // She has a new id then, so nothing else would take her name off.
    expect(result.current.state.unrecordedScreens).toEqual(['Deck']);
    const rebuilt = channelFrom('p-vera', 'recording-screen-1');
    expect(vi.mocked(bindHostScreenChannel).mock.calls.map(([c]) => c)).toEqual([rebuilt]);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('counts a sharer without a name, and invents none', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, { ...companion, displayName: '' }] });
    channelFrom('p-vera', 'recording#RV');
    channelFrom('p-screen', 'recording-screen-1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.unrecordedScreens).toEqual(['']);
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('stops naming a sharer once their new share is being recorded', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, walt, companion] });
    channelFrom('p-vera', 'recording#RV');
    channelFrom('p-vera', 'recording-screen-2');
    channelFrom('p-screen', 'recording-screen-1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.unrecordedScreens).toEqual(['Vera', 'Deck']);
    expect(result.current.state.recordingError).toBeNull();

    // Vera stops and shares again: that share is bound, so only Deck is named.
    channelFrom('p-vera', 'recording-screen-3');
    expect(result.current.state.unrecordedScreens).toEqual(['Deck']);
    // Deck shares again too: nothing is left to say.
    channelFrom('p-screen', 'recording-screen-2');
    expect(result.current.state.unrecordedScreens).toEqual([]);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('names no sharer whose connection has gone or whose screen channel has closed', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, walt, companion] });
    channelFrom('p-vera', 'recording#RV');
    const stopped = channelFrom('p-vera', 'recording-screen-1') as unknown as { readyState: string };
    channelFrom('p-walt', 'recording-screen-1');
    channelFrom('p-screen', 'recording-screen-1');

    stopped.readyState = 'closed';
    act(() => {
      emitSignal('peer-left', { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-walt' });
    });
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.unrecordedScreens).toEqual(['Deck']);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  /** A resumed take while Vera's share, which was running through the reload, is not recorded. */
  async function resumedWithVerasShare(over: Partial<RecordingHandles> = {}, shares = true) {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, walt] });
    channelFrom('p-vera', 'recording#RV');
    if (shares) channelFrom('p-vera', 'recording-screen-1');
    vi.mocked(resumeHostRecording).mockResolvedValue({ ...resumed, ...over });
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.unrecordedScreens).toEqual(shares ? ['Vera'] : []);
    return result;
  }
  const hostBackup = () => ({ markFinalized: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(null) });
  const end = (result: { current: ReturnType<typeof useRoom> }) => act(async () => result.current.endRecording());

  // Marked as finished, a Backup is deleted by the lobby. A part of Vera's share is in no file of this take.
  it.each([[true], [false]])('keeps the host’s Backup when a screen share went unrecorded for a while (%s)', async (shares) => {
    const backup = hostBackup();
    const result = await resumedWithVerasShare({ backup: backup as never }, shares);
    if (shares) channelFrom('p-vera', 'recording-screen-2');
    expect(result.current.state).toMatchObject({ unrecordedScreens: [], recordingError: null });

    await end(result);
    expect(result.current.state.phase).toBe('done');
    expect(backup.markFinalized).toHaveBeenCalledTimes(shares ? 0 : 1);
  });

  it('says whose share is not recorded until the take is over, and starts the next one with nobody named', async () => {
    const result = await resumedWithVerasShare();
    let saved!: () => void;
    vi.mocked(endHostRecording).mockImplementationOnce(
      () => new Promise((resolve) => (saved = () => resolve({ backup: null })))
    );
    let ending = Promise.resolve();
    await act(async () => {
      ending = result.current.endRecording();
    });
    // While it is saved the alarm still listens, and a shorter line would sound it again.
    expect(result.current.state).toMatchObject({ phase: 'finalizing', unrecordedScreens: ['Vera'] });
    await act(async () => {
      saved();
      await ending;
    });
    expect(result.current.state).toMatchObject({ phase: 'done', unrecordedScreens: [] });

    vi.mocked(findTakeJournals).mockResolvedValue([]);
    act(() => result.current.newTake());
    const backup = hostBackup();
    vi.mocked(startHostRecording).mockResolvedValueOnce({ recordingId: 'rec-2', hostStartMs: 1_000, backup } as never);
    await act(async () => result.current.startRecording());
    expect(result.current.state).toMatchObject({ phase: 'recording', unrecordedScreens: [] });
    await end(result);
    expect(backup.markFinalized).toHaveBeenCalledTimes(1);
  });

  /** A resumed take with a present-only device, which has no file but its share. */
  async function resumedWithDeck(over: Partial<RecordingHandles> = {}, shares = true, before = (_: RTCDataChannel) => {}) {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: [] })]);
    await assignHost({ peers: [companion] });
    if (shares) before(channelFrom('p-screen', 'recording-screen-1'));
    vi.mocked(resumeHostRecording).mockResolvedValue({ ...resumed, ...over });
    await act(async () => void (await result.current.resumeRecording()));
    return result;
  }

  // The part from after the reload is missing whatever the sharer does then.
  it.each([
    ['goes on without sharing again', () => {}],
    ['shares again', () => void channelFrom('p-screen', 'recording-screen-2')],
    ['leaves', () => act(() => emitSignal('peer-left', { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-screen' }))],
  ])('says after the take that a part of a share is missing when its sharer %s', async (_, happens) => {
    const notes: Partial<TakeJournal['notes']> = { files: [], backups: [] };
    const flushNotes = vi.fn();
    const journal = { notes, note: (change: (n: typeof notes) => void) => change(notes), flushNotes, finish: vi.fn().mockResolvedValue(undefined) };
    const result = await resumedWithDeck({ journal: journal as never });
    // A second reload reads it from the crash copy.
    expect(notes.shareLost).toEqual([unrecordedShareText('Deck')]);
    expect(flushNotes).toHaveBeenCalled();
    happens();
    await end(result);
    expect(result.current.state.summary!.lost).toEqual([unrecordedShareText('Deck')]);
    expect(result.current.state.summary!.warnings.join()).toContain(unrecordedShareText('Deck'));
    expect(result.current.state.takes.at(-1)).toMatchObject({ verdict: 'attention' });
  });

  it.each<[string, (channel: RTCDataChannel) => void]>([
    ['had stopped sharing', (channel) => void Object.assign(channel, { readyState: 'closed' })],
    ['had left', () => act(() => emitSignal('peer-left', { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-screen' }))],
  ])('says it too when the sharer %s before the resume, and asks for no new share', async (_, before) => {
    const result = await resumedWithDeck({}, true, before);
    expect(result.current.state.unrecordedScreens).toEqual([]);
    await end(result);
    expect(result.current.state.summary!.lost).toEqual([unrecordedShareText('Deck')]);
    expect(result.current.state.takes.at(-1)).toMatchObject({ verdict: 'attention' });
  });

  it('says it of no take after the one that was resumed', async () => {
    const result = await resumedWithDeck();
    await end(result);
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: [], recordingId: 'rec-2', take: 2 })]);
    await assignHost({ peers: [companion] });
    vi.mocked(resumeHostRecording).mockResolvedValue({ recordingId: 'rec-2', take: 2, hostStartMs: 2_000 });
    await act(async () => void (await result.current.resumeRecording()));
    await end(result);
    expect(result.current.state.takes.at(-1)).toMatchObject({ take: 2 });
    expect(result.current.state.summary!.lost).toEqual([]);
  });

  it('says nothing of a missing share when none was running', async () => {
    const result = await resumedWithDeck({}, false);
    await end(result);
    expect(result.current.state.summary!.lost).toEqual([]);
    expect(result.current.state.takes.at(-1)!.verdict).not.toBe('attention');
  });

  // A Room that restarted sends no peer-left: who is gone is only missing from its list.
  it('stops naming a sharer the Room no longer lists', async () => {
    const result = await resumedWithVerasShare();
    await assignHost({ peers: [walt] });
    expect(result.current.state).toMatchObject({ phase: 'recording', unrecordedScreens: [] });
    await end(result);
  });

  it('stops naming a sharer who is back under a new id, and records their new share', async () => {
    const result = await resumedWithVerasShare();
    await assignHost({ peers: [{ ...vera, peerId: 'p-vera-2' }, walt] });
    expect(result.current.state).toMatchObject({ phase: 'recording', unrecordedScreens: [] });
    const shared = channelFrom('p-vera-2', 'recording-screen-1');
    expect(vi.mocked(bindHostScreenChannel).mock.calls.map(([c]) => c)).toEqual([shared]);
    await end(result);
  });

  it('keeps every name while the take is being saved, also of a sharer who leaves', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, walt, companion] });
    channelFrom('p-vera', 'recording-screen-1');
    channelFrom('p-screen', 'recording-screen-1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    let saved!: () => void;
    vi.mocked(endHostRecording).mockImplementationOnce(
      () => new Promise((resolve) => (saved = () => resolve({ backup: null })))
    );
    let ending = Promise.resolve();
    await act(async () => {
      ending = result.current.endRecording();
    });
    act(() => {
      emitSignal('peer-left', { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-vera' });
    });
    expect(result.current.state).toMatchObject({ phase: 'finalizing', unrecordedScreens: ['Vera', 'Deck'] });
    await act(async () => {
      saved();
      await ending;
    });
    expect(result.current.state).toMatchObject({ phase: 'done', unrecordedScreens: [] });
  });

  it('names nobody any more when the save fails', async () => {
    const result = await resumedWithVerasShare();
    vi.mocked(endHostRecording).mockRejectedValueOnce(new Error('disk full'));
    await end(result);
    expect(result.current.state).toMatchObject({ phase: 'done', unrecordedScreens: [], recordingReason: 'save-failed' });
  });

  it.each([
    ['fails, bound just after the resume', new Error('no'), 'Recording failed: no', 'guest-failed', 'Walt'],
    ['fails, bound during the take', new Error('no'), 'Recording failed: no', 'guest-failed', 'Walt'],
    // A full disk is nobody's own trouble.
    ['finds the disk full', Object.assign(new Error('full'), { name: 'DiskFullError' }), expect.stringMatching(/^Disk full/), 'disk-full', null],
  ])('names the guest whose file %s', async (when, error, recordingError, recordingReason, recordingWho) => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal({ files: twoGuestFiles })]);
    await assignHost({ peers: [vera, walt] });
    channelFrom('p-vera', 'recording#RV');
    const during = when.endsWith('the take');
    vi.mocked(resumeHostRecording).mockImplementationOnce(async () => {
      if (!during) channelFrom('p-walt', 'recording#RW');
      return resumed;
    });
    vi.mocked(bindHostGuestChannel).mockRejectedValueOnce(error);
    await act(async () => result.current.resumeRecording());
    if (during) await act(async () => void channelFrom('p-walt', 'recording#RW'));
    expect(result.current.state).toMatchObject({ recordingError, recordingReason, recordingWho });
    await end(result);
  });

  it('forgets a waiting screen share once a take has started', async () => {
    const { result } = await hostAfterReload();
    vi.mocked(findTakeJournals).mockResolvedValue([takeJournal()]);
    await assignHost();
    guestChannel('recording-screen-1');

    // A fresh take instead of a resume: the guest starts over in it, share included.
    await act(async () => {
      await result.current.startRecording();
    });
    await act(async () => {
      await result.current.endRecording();
    });
    act(() => {
      result.current.newTake();
    });

    // The crash copy is still in storage, so the next join offers it again.
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.recordingError).toBeNull();

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('drops an offer whose storage lookup answers after the take was resumed', async () => {
    const { result } = await hostAfterReload();
    // One take was recorded here already, so the take counter stands at the
    // number the resumed take carries and the resume does not move it.
    await assignHost();
    await act(async () => {
      await result.current.startRecording();
    });
    await act(async () => {
      await result.current.endRecording();
    });
    act(() => {
      result.current.newTake();
    });

    const journal = takeJournal({ take: 1 });
    vi.mocked(findTakeJournals).mockResolvedValue([journal]);
    await assignHost();
    expect(result.current.state.resumeOffer).toEqual({ take: 1, canResume: false });

    // The room names this tab host once more (its socket reconnected), and
    // this lookup is still reading storage when the host presses Resume.
    let found: (j: TakeJournal[]) => void = () => {};
    vi.mocked(findTakeJournals).mockImplementation(() => new Promise((resolve) => { found = resolve; }));
    await assignHost();
    guestChannel('recording#R1');
    vi.mocked(resumeHostRecording).mockResolvedValue(resumed);
    await act(async () => {
      await result.current.resumeRecording();
    });
    expect(result.current.state.phase).toBe('recording');

    await act(async () => {
      found([journal]);
      await wait();
    });
    expect(result.current.state.resumeOffer).toBeNull();

    await act(async () => {
      await result.current.endRecording();
    });
  });

  describe('waiting for pre-reload host camera copy on End & save', () => {
    const HOST_MISSING = 'The host’s recording from before the reload was not saved, or its file has no picture.';

    afterEach(() => {
      vi.useRealTimers();
    });

    async function resumeWith(handles: RecordingHandles, backups: TakeJournal['notes']['backups'] = []) {
      const { result } = await hostAfterReload();
      const journal = takeJournal();
      journal.notes.backups = backups;
      vi.mocked(findTakeJournals).mockResolvedValue([journal]);
      await assignHost();
      guestChannel('recording#R1');
      vi.mocked(resumeHostRecording).mockResolvedValue(handles);
      await act(async () => {
        await result.current.resumeRecording();
      });
      return result;
    }

    it('waits for a copy that finishes 2 s after End & save and puts it in the summary', async () => {
      let finishCopy = () => {};
      const handles: RecordingHandles = {
        ...resumed,
        hostWriter: { fileName: 'host_rec-1_resumed.mp4', size: 100 } as never,
        hostParts: [{ name: 'host_rec-1_resumed.mp4', offsetMs: 1000, kind: 'camera' }],
        hostCameraMissing: true,
        hostCopies: new Promise<void>((resolve) => {
          finishCopy = () => {
            handles.hostCameraMissing = false;
            handles.hostCopied = new Map([['host_rec-1.mp4', { bytes: 500 }]]);
            handles.hostParts = [
              { name: 'host_rec-1.mp4', offsetMs: 0, kind: 'camera' },
              { name: 'host_rec-1_resumed.mp4', offsetMs: 1000, kind: 'camera' },
            ];
            resolve();
          };
        }),
      };
      const result = await resumeWith(handles, [
        { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec-1.mp4', kind: 'camera' },
      ]);
      vi.useFakeTimers();
      vi.mocked(buildSyncReport).mockClear();

      let ended = Promise.resolve();
      await act(async () => {
        ended = result.current.endRecording();
        await vi.advanceTimersByTimeAsync(1999);
      });
      expect(result.current.state.phase).not.toBe('done');

      await act(async () => {
        finishCopy();
        await vi.advanceTimersByTimeAsync(1);
        await ended;
      });
      expect(result.current.state.phase).toBe('done');
      const report = vi.mocked(buildSyncReport).mock.results.at(-1)!.value as ReturnType<typeof buildSyncReport>;
      expect(report.data.fileList.map((f) => f.name)).toContain('host_rec-1.mp4');
      expect(report.data.integrity.text).not.toContain(HOST_MISSING);
      expect(report.data.warnings.join(' ')).not.toContain(HOST_MISSING);
    });

    it('stops waiting after 10 s when the copy never finishes and warns about the missing host camera', async () => {
      const handles: RecordingHandles = {
        ...resumed,
        hostWriter: { fileName: 'host_rec-1_resumed.mp4', size: 100 } as never,
        hostCameraMissing: true,
        hostCopies: new Promise<void>(() => {}),
      };
      const result = await resumeWith(handles, [
        { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec-1.mp4', kind: 'camera' },
      ]);
      vi.useFakeTimers();
      vi.mocked(buildSyncReport).mockClear();

      let ended = Promise.resolve();
      await act(async () => {
        ended = result.current.endRecording();
        await vi.advanceTimersByTimeAsync(9999);
      });
      expect(result.current.state.phase).not.toBe('done');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
        await ended;
      });
      expect(result.current.state.phase).toBe('done');
      const report = vi.mocked(buildSyncReport).mock.results.at(-1)!.value as ReturnType<typeof buildSyncReport>;
      expect(report.data.integrity.ok).toBe(false);
      expect(report.data.integrity.text).toContain(HOST_MISSING);
    });

    it('shows no missing-camera sentence when the pre-reload backup is audioOnly', async () => {
      const handles: RecordingHandles = {
        ...resumed,
        audioOnly: true,
        hostWriter: { fileName: 'host_rec-1_resumed.mp4', size: 100 } as never,
        hostCopies: Promise.resolve(),
      };
      const result = await resumeWith(handles, [
        { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec-1.mp4', kind: 'camera', audioOnly: true },
      ]);
      vi.useFakeTimers();
      vi.mocked(buildSyncReport).mockClear();

      await act(async () => {
        await result.current.endRecording();
      });
      const report = vi.mocked(buildSyncReport).mock.results.at(-1)!.value as ReturnType<typeof buildSyncReport>;
      expect(report.data.integrity.text).not.toContain(HOST_MISSING);
      expect(report.data.warnings.join(' ')).not.toContain(HOST_MISSING);
    });

    it('shows the missing-camera sentence when a non-audioOnly backup is missing on a mic-only resumed stream', async () => {
      const handles: RecordingHandles = {
        ...resumed,
        audioOnly: true,
        hostWriter: { fileName: 'host_rec-1_resumed.mp4', size: 100 } as never,
        hostCameraMissing: true,
        hostCopies: Promise.resolve(),
      };
      const result = await resumeWith(handles, [
        { dir: 'openmeet-backup-host-1-abc-defg-hij', file: 'host_rec-1.mp4', kind: 'camera' },
      ]);
      vi.useFakeTimers();
      vi.mocked(buildSyncReport).mockClear();

      await act(async () => {
        await result.current.endRecording();
      });
      const report = vi.mocked(buildSyncReport).mock.results.at(-1)!.value as ReturnType<typeof buildSyncReport>;
      expect(report.data.integrity.ok).toBe(false);
      expect(report.data.integrity.text).toContain(HOST_MISSING);
    });
  });
});

/** A joined guest whose role-assigned carries whatever the Room said about it. */
async function joinGuest(extra: Record<string, unknown> = {}) {
  const { result } = renderHook(() => useRoom('xyz-test-room'));
  const fakeStream = {
    getTracks: () => [],
    getAudioTracks: () => [{ kind: 'audio' }],
    getVideoTracks: () => [{ kind: 'video' }],
  } as unknown as MediaStream;
  await act(async () => {
    await result.current.join(fakeStream, 'Guest Alice');
  });
  await act(async () => {
    emitSignal('role-assigned', {
      type: 'role-assigned',
      role: 'guest',
      peerId: 'p-guest',
      ordinal: 2,
      peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
      recording: false,
      ...extra,
    });
  });
  return result;
}

const hostStartsTake = () =>
  act(async () => {
    emitSignal('recording-started', {
      type: 'recording-started',
      from: 'host',
      recordingId: 'rec-x',
      kind: 'camera',
      filename: 'host_rec-x.mp4',
    });
  });

const peerRecorded = (peerId: string, recorded: boolean) => ({ type: 'peer-recorded', peerId, recorded });

describe('a guest set as not recorded', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    endGuestRecordingCalled = false;
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('starts as recorded until the Room says otherwise', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    await act(async () => {});

    expect(result.current.state.notRecorded).toBe(false);
  });

  it('starts no capture when the Room said so before it joined', async () => {
    const result = await joinGuest({ notRecorded: true });

    await hostStartsTake();

    expect(result.current.state.notRecorded).toBe(true);
    expect(vi.mocked(BackupRecorder)).not.toHaveBeenCalled();
    expect(vi.mocked(startGuestRecording)).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe('connecting');
    // The pill still comes on: the notice is about the call, not this capture.
    expect(result.current.state.peerRecording).toBe(true);
  });

  it('starts nothing while set mid-call, and starts the next take once cleared', async () => {
    const result = await joinGuest();

    act(() => {
      emitSignal('peer-recorded', peerRecorded('p-guest', false));
    });
    expect(result.current.state.notRecorded).toBe(true);

    await hostStartsTake();
    expect(vi.mocked(startGuestRecording)).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe('connecting');

    await stopTake();
    act(() => {
      emitSignal('peer-recorded', peerRecorded('p-guest', true));
    });
    expect(result.current.state.notRecorded).toBe(false);

    await hostStartsTake();
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe('recording');
  });

  describe('what is known of the room’s last take after it was left out of one', () => {
    const takeStarts = (recordingId: string) =>
      act(async () => emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId }));
    const setRecorded = (recorded: boolean) =>
      act(async () => emitSignal('peer-recorded', peerRecorded('p-guest', recorded)));

    /** Recorded in take 1, which reached the host, then set as not recorded. */
    async function leftOutAfterTake1() {
      const result = await joinGuest();
      await takeStarts('take-1');
      await stopTake();
      await setRecorded(false);
      expect(result.current.state.phase).toBe('done');
      expect(result.current.state.lastTakeRecorded).toBe(true);
      return result;
    }

    it('is that this device did not record it, also when it is recorded again, and its backup stays', async () => {
      const result = await leftOutAfterTake1();
      await takeStarts('take-2');
      await stopTake();
      expect(result.current.state.lastTakeRecorded).toBe(false);
      expect(result.current.state.backupBlobUrl).toBe('blob:mock-url');
      await setRecorded(true);
      expect(result.current.state.lastTakeRecorded).toBe(false);

      await takeStarts('take-3');
      await stopTake();
      expect(result.current.state.lastTakeRecorded).toBe(true);
    });

    it('is the same when its earlier take is still being saved as that take starts', async () => {
      const result = await joinGuest();
      const saved = { drained: true, backup: new Blob(['b']), wavBackup: null };
      let save = (_: typeof saved) => {};
      vi.mocked(endGuestRecording).mockReturnValueOnce(new Promise((resolve) => (save = resolve)));
      await takeStarts('take-1');
      await stopTake();
      await setRecorded(false);
      await takeStarts('take-2');
      expect(result.current.state.phase).toBe('finalizing');
      await act(async () => save(saved));
      expect(result.current.state.phase).toBe('done');
      expect(result.current.state.lastTakeRecorded).toBe(false);
    });

    it.each([
      ['another take that runs', 'take-2', false, false],
      ['another take that has ended', 'take-2', true, false],
      ['the take it was recorded in', 'take-1', true, true],
    ])('goes by the take the Room names when it reconnects: %s', async (_, id, ended, recorded) => {
      const result = await leftOutAfterTake1();
      await act(async () =>
        emitSignal('role-assigned', {
          type: 'role-assigned',
          role: 'guest',
          peerId: 'p-guest-2',
          ordinal: 4,
          peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
          recording: !ended,
          notRecorded: true,
          take: { id, ended },
        })
      );
      expect(result.current.state.lastTakeRecorded).toBe(recorded);
    });
  });

  it('starts no capture when it joins while a take runs and is already set', async () => {
    const result = await joinGuest({ recording: true, notRecorded: true });

    expect(result.current.state.notRecorded).toBe(true);
    expect(vi.mocked(BackupRecorder)).not.toHaveBeenCalled();
    expect(vi.mocked(startGuestRecording)).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe('connecting');
  });

  it('follows a Room that no longer lists the setting', async () => {
    const result = await joinGuest({ notRecorded: true });
    await hostStartsTake();
    expect(vi.mocked(startGuestRecording)).not.toHaveBeenCalled();

    await act(async () => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-guest',
        ordinal: 2,
        peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
        recording: false,
      });
    });
    expect(result.current.state.notRecorded).toBe(false);

    await hostStartsTake();
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe('recording');
  });

  it('keeps the setting for the next take', async () => {
    const result = await joinGuest();
    act(() => {
      emitSignal('peer-recorded', peerRecorded('p-guest', false));
    });

    act(() => {
      result.current.newTake();
    });

    expect(result.current.state.notRecorded).toBe(true);
    await hostStartsTake();
    expect(vi.mocked(startGuestRecording)).not.toHaveBeenCalled();
  });

  it('carries the setting on the other peers the Room lists', async () => {
    const result = await joinGuest({
      peers: [
        { peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' },
        { peerId: 'p-carol', ordinal: 3, role: 'guest', displayName: 'Carol', notRecorded: true },
        { peerId: 'p-dan', ordinal: 4, role: 'guest', displayName: 'Dan' },
      ],
    });
    const entry = (peerId: string) => result.current.state.remotePeers.find((r) => r.peerId === peerId);

    expect(entry('p-carol')?.notRecorded).toBe(true);
    expect(entry('p-dan')?.notRecorded).toBe(false);
    expect(entry('p-host')?.notRecorded).toBe(false);

    act(() => {
      emitSignal('peer-recorded', peerRecorded('p-dan', false));
    });

    expect(entry('p-dan')?.notRecorded).toBe(true);
    expect(entry('p-carol')?.notRecorded).toBe(true);
    expect(entry('p-host')?.notRecorded).toBe(false);

    act(() => {
      emitSignal('presence', {
        type: 'presence',
        from: 'guest',
        fromPeerId: 'p-dan',
        fromName: 'Dan',
        micOn: true,
        camOn: false,
        screenSharing: false,
      });
    });
    expect(entry('p-dan')?.notRecorded).toBe(true);

    act(() => {
      emitSignal('peer-joined', {
        type: 'peer-joined',
        role: 'guest',
        displayName: 'Erin',
        userAgent: 'test',
        peerId: 'p-erin',
        ordinal: 5,
        notRecorded: true,
      });
    });
    expect(entry('p-erin')?.notRecorded).toBe(true);
  });

  it('sets the field on a peer whose entry presence added before peer-joined', async () => {
    const result = await joinGuest();

    act(() => {
      emitSignal('presence', {
        type: 'presence',
        from: 'guest',
        fromPeerId: 'p-frank',
        fromName: 'Frank',
        micOn: true,
        camOn: true,
        screenSharing: false,
      });
    });
    expect(result.current.state.remotePeers.find((r) => r.peerId === 'p-frank')?.notRecorded).toBeUndefined();

    act(() => {
      emitSignal('peer-joined', {
        type: 'peer-joined',
        role: 'guest',
        displayName: 'Frank',
        userAgent: 'test',
        peerId: 'p-frank',
        ordinal: 6,
        notRecorded: true,
      });
    });
    expect(result.current.state.remotePeers.find((r) => r.peerId === 'p-frank')?.notRecorded).toBe(true);
  });

  it('drops a peer-recorded that is not shaped like one', async () => {
    const result = await joinGuest();
    const before = result.current.state.remotePeers;

    await act(async () => {
      emitSignal('peer-recorded', { type: 'peer-recorded', peerId: 'p-guest' });
      emitSignal('peer-recorded', { type: 'peer-recorded', peerId: 'p-guest', recorded: 0 });
      emitSignal('peer-recorded', { type: 'peer-recorded', peerId: 7, recorded: false });
    });

    expect(result.current.state.notRecorded).toBe(false);
    expect(result.current.state.remotePeers).toBe(before);
  });

  // The Room refuses the setting during a take, but it has lost that flag after
  // a host reload, while this browser may still be capturing the interrupted take.
  it('ends a capture that is already running when the setting arrives', async () => {
    const result = await joinGuest();
    await hostStartsTake();
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(1);
    expect(result.current.state.phase).toBe('recording');

    await act(async () => {
      emitSignal('peer-recorded', peerRecorded('p-guest', false));
    });

    expect(result.current.state.notRecorded).toBe(true);
    expect(endGuestRecordingCalled).toBe(true);
    expect(result.current.state.phase).toBe('done');
  });

  it('leaves a running capture alone when the setting names someone else or says recorded', async () => {
    const result = await joinGuest();
    await hostStartsTake();

    await act(async () => {
      emitSignal('peer-recorded', peerRecorded('p-other', false));
      emitSignal('peer-recorded', peerRecorded('p-guest', true));
    });

    expect(endGuestRecordingCalled).toBe(false);
    expect(result.current.state.phase).toBe('recording');

    await stopTake();
    expect(endGuestRecordingCalled).toBe(true);
  });
});

describe('a take whose host dropped out of the room', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.clearAllMocks());

  const HOST = { peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Hana' };
  const noMedia = { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream;
  const camera = {
    getTracks: () => [],
    getAudioTracks: () => [{ kind: 'audio' }],
    getVideoTracks: () => [{ kind: 'video' }],
  } as unknown as MediaStream;

  /** One page beside the host, and what every render of it said about the call being recorded. */
  async function pageOf(who: 'recorded guest' | 'left-out guest' | 'producer' | 'present-only device') {
    const said: boolean[] = [];
    const { result } = renderHook(() => {
      const room = useRoom('xyz-test-room');
      said.push(room.state.peerRecording);
      return room;
    });
    const producer = who === 'producer';
    const companion = who === 'present-only device';
    await act(async () => {
      await result.current.join(producer || companion ? noMedia : camera, 'Me', producer, companion);
    });
    act(() =>
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: producer ? 'producer' : 'guest',
        peerId: 'p-me',
        ordinal: 2,
        peers: [HOST, { peerId: 'p-other', ordinal: 3, role: 'guest', displayName: 'Other' }],
        recording: false,
        ...(who === 'left-out guest' ? { notRecorded: true } : {}),
      })
    );
    return { result, said };
  }

  const started = (recordingId: string) =>
    act(async () => {
      emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId });
      await new Promise((r) => setTimeout(r, 0));
    });
  const hostLeft = (extra: Record<string, unknown> = { recordingEnded: true }) =>
    act(() => emitSignal('peer-left', { type: 'peer-left', role: 'host', reason: 'disconnect', peerId: 'p-host', ...extra }));
  const hostBack = () =>
    act(() =>
      emitSignal('peer-joined', { type: 'peer-joined', userAgent: 'ua', ...HOST, peerId: 'p-host-2', ordinal: 4 })
    );
  const countdown = () => act(() => emitSignal('recording-countdown', { type: 'recording-countdown', seconds: 3 }));
  const setRecorded = (recorded: boolean) =>
    act(async () => emitSignal('peer-recorded', peerRecorded('p-me', recorded)));

  const notRecording = ['left-out guest', 'producer', 'present-only device'] as const;

  it.each(notRecording)('is over at once for a %s, and the next one is counted down and announced', async (who) => {
    const { result } = await pageOf(who);
    await started('take-1');
    expect(result.current.state.peerRecording).toBe(true);

    hostLeft();
    expect(result.current.state.peerRecording).toBe(false);
    expect(result.current.state.countdownEndsAt).toBeNull();

    hostBack();
    countdown();
    expect(result.current.state.countdownEndsAt).not.toBeNull();
    await started('take-2');
    expect(result.current.state.peerRecording).toBe(true);
    expect(result.current.state.countdownEndsAt).toBeNull();
  });

  it('takes the countdown down with it when the host drops out while it counts', async () => {
    const { result } = await pageOf('left-out guest');
    await started('take-1');
    // The host is back before the server noticed the loss, and counts the next take down.
    hostBack();
    countdown();
    expect(result.current.state.countdownEndsAt).not.toBeNull();
    hostLeft();
    expect(result.current.state.countdownEndsAt).toBeNull();
  });

  // An older server never sends the field, and one whose host replaced its own
  // connection says nothing ended: the room still counts the call as recorded.
  it.each(notRecording)('is over for a %s when the host counts down again, with no word from the server', async (who) => {
    const { result } = await pageOf(who);
    await started('take-1');
    hostBack();
    hostLeft({});
    expect(result.current.state.peerRecording).toBe(true);

    countdown();
    expect(result.current.state.peerRecording).toBe(false);
    expect(result.current.state.countdownEndsAt).not.toBeNull();
    // Off, then on: what makes the page say "Recording started."
    await started('take-2');
    expect(result.current.state.peerRecording).toBe(true);
  });

  describe('what a guest who is still being recorded reads', () => {
    const STILL_RECORDING =
      'The host is no longer connected. This browser is still recording you, and the host can get this part if they come back. To stop recording, press Leave.';
    const OTHER = { peerId: 'p-other', ordinal: 3, role: 'guest', displayName: 'Other' };
    const reconnected = (peers: unknown[], extra: Record<string, unknown> = {}) =>
      act(async () =>
        emitSignal('role-assigned', {
          type: 'role-assigned',
          role: 'guest',
          peerId: 'p-me-2',
          ordinal: 5,
          peers,
          recording: false,
          ...extra,
        })
      );

    it('says that the recording goes on, with another guest still in the call, until the host is back', async () => {
      const { result } = await pageOf('recorded guest');
      await started('take-1');
      hostLeft();
      expect(result.current.state.remotePeers.map((p) => p.peerId)).toEqual(['p-other']);
      expect(result.current.state.recordingError).toBe(STILL_RECORDING);
      hostBack();
      expect(result.current.state.recordingError).toBeNull();
    });

    it('goes when this guest reconnects to a room the host is back in, and stays when the host is not', async () => {
      const { result } = await pageOf('recorded guest');
      await started('take-1');
      hostLeft();
      await reconnected([OTHER]);
      expect(result.current.state.phase).toBe('recording');
      expect(result.current.state.recordingError).toBe(STILL_RECORDING);
      await reconnected([OTHER, { ...HOST, peerId: 'p-host-2' }]);
      expect(result.current.state.recordingError).toBeNull();
    });

    it('goes when the recording ends while the host is away', async () => {
      const { result } = await pageOf('recorded guest');
      await started('take-1');
      hostLeft();
      await reconnected([OTHER], { notRecorded: true });
      expect(result.current.state.phase).toBe('done');
      expect(result.current.state.recordingError).toBeNull();
    });

    it('is not said once the take is being saved', async () => {
      const { result } = await pageOf('recorded guest');
      await started('take-1');
      vi.mocked(endGuestRecording).mockReturnValueOnce(new Promise(() => {}));
      await act(async () => emitSignal('recording-stop', { type: 'recording-stop', from: 'host' }));
      expect(result.current.state.phase).toBe('finalizing');
      act(() => emitSignal('peer-left', { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-other' }));
      hostLeft({});
      expect(result.current.state.remotePeers).toEqual([]);
      expect(result.current.state.recordingError).toBeNull();
    });

    it('is said after this guest reconnects to a room the host has left meanwhile, also with another guest there', async () => {
      const { result } = await pageOf('recorded guest');
      await started('take-1');
      await reconnected([OTHER]);
      expect(result.current.state.recordingError).toBe(STILL_RECORDING);
      expect(result.current.state.peerRecording).toBe(true);
    });

    it('is not said after a reconnect when the take ended meanwhile', async () => {
      const { result } = await pageOf('recorded guest');
      await started('take-1');
      await reconnected([OTHER], { take: { id: 'take-1', ended: true } });
      expect(result.current.state.phase).toBe('done');
      expect(result.current.state.recordingError).toBeNull();
      expect(result.current.state.peerRecording).toBe(false);
    });

    it('goes at the press of Leave, while the recording is still being sent', async () => {
      const { result } = await pageOf('recorded guest');
      await started('take-1');
      hostLeft();
      expect(result.current.state.recordingError).toBe(STILL_RECORDING);
      vi.mocked(endGuestRecording).mockReturnValueOnce(new Promise(() => {}));
      await act(async () => void result.current.leave());
      expect(result.current.state.phase).toBe('finalizing');
      expect(result.current.state.recordingError).toBeNull();
    });

    it.each([
      ['a recorded guest', 'recorded guest', false, STILL_RECORDING],
      ['a Present-only device that shares', 'present-only device', true, STILL_RECORDING],
      ['a Present-only device that shares nothing', 'present-only device', false, 'The host is no longer connected.'],
    ] as const)('is true of %s once a take runs that was waiting to start when the host left', async (_label, who, shares, text) => {
      const { result } = await pageOf(who);
      if (shares) {
        const track = { kind: 'video', stop: vi.fn(), addEventListener: vi.fn(), getSettings: () => ({}) };
        const stream = { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [] } as unknown as MediaStream;
        vi.spyOn(screenLib, 'presentFile').mockResolvedValueOnce({ stream, stop: vi.fn() });
        await act(async () => void (await result.current.toggleScreenShare(new File(['x'], 'x.png', { type: 'image/png' }))));
      }
      await started('take-1');
      if (shares) {
        vi.mocked(startScreenRecording).mockImplementationOnce(async (h) => {
          h.screenRecorder = {} as never;
        });
      }
      const sent = await vi.mocked(endGuestRecording).getMockImplementation()!({} as RecordingHandles);
      let finish!: () => void;
      vi.mocked(endGuestRecording).mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve(sent))));
      await act(async () => emitSignal('recording-stop', { type: 'recording-stop', from: 'host' }));
      await started('take-2');
      hostLeft();
      await act(async () => {
        finish();
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(result.current.state.phase).toBe('recording');
      expect(result.current.state.recordingError).toBe(text);
    });

    it('reads that the host is gone on a Present-only device left alone in a take it does not record', async () => {
      const { result } = await pageOf('present-only device');
      await started('take-1');
      expect(result.current.state.phase).toBe('recording');
      hostLeft();
      act(() => emitSignal('peer-left', { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-other' }));
      expect(result.current.state.recordingError).toBe('The host is no longer connected.');
      await reconnected([{ ...HOST, peerId: 'p-host-2' }]);
      expect(result.current.state.recordingError).toBeNull();
    });

    it.each(notRecording)('is not said to a %s', async (who) => {
      const { result } = await pageOf(who);
      await started('take-1');
      hostLeft();
      expect(result.current.state.recordingError).toBeNull();
    });
  });

  describe('the REC badge after this guest’s own reconnect, with the host still gone', () => {
    const reconnected = (extra: Record<string, unknown> = {}) =>
      act(async () =>
        emitSignal('role-assigned', {
          type: 'role-assigned',
          role: 'guest',
          peerId: 'p-me-2',
          ordinal: 5,
          peers: [],
          recording: false,
          ...extra,
        })
      );
    /** A guest whose capture runs while the connection to the host never opens. */
    async function connectingGuest() {
      const connected = vi.mocked(PeerConnection).getMockImplementation() as unknown as () => object;
      vi.mocked(PeerConnection).mockImplementationOnce(
        () => ({ ...connected(), connectionState: 'connecting', whenConnected: () => new Promise(() => {}) }) as never
      );
      const result = await joinGuest();
      await hostStartsTake();
      expect(result.current.state.phase).toBe('connecting');
      hostLeft();
      return result;
    }

    it('stays on a waiting screen while this browser records, and goes when that ends', async () => {
      const result = await connectingGuest();
      await reconnected();
      expect(result.current.state.phase).toBe('peer-left');
      expect(result.current.state.peerRecording).toBe(true);
      await act(async () => {
        await result.current.leave();
      });
      expect(result.current.state.peerRecording).toBe(false);
    });

    it.each([
      ['the take ended meanwhile', { take: { id: 'rec-x', ended: true } }],
      ['this guest was left out meanwhile', { notRecorded: true }],
    ])('goes when %s', async (_label, extra) => {
      const result = await connectingGuest();
      await reconnected(extra);
      expect(vi.mocked(endGuestRecording)).toHaveBeenCalledTimes(1);
      expect(result.current.state.peerRecording).toBe(false);
      expect(result.current.state.recordingError).toBeNull();
    });
  });

  it('goes on for a guest who is still recording it, badge and all, and shows the countdown for a new take', async () => {
    const { result } = await pageOf('recorded guest');
    await started('take-1');
    hostLeft();
    hostBack();
    countdown();
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.peerRecording).toBe(true);
    expect(result.current.state.countdownEndsAt).not.toBeNull();
    expect(vi.mocked(endGuestRecording)).not.toHaveBeenCalled();

    await started('take-2');
    expect(result.current.state.countdownEndsAt).toBeNull();
    expect(result.current.state.peerRecording).toBe(true);
    expect(result.current.state.peerRecordingSeq).toBe(1);
  });

  it('keeps peerRecordingSeq at 0 when the host resumes the same take id', async () => {
    const { result } = await pageOf('recorded guest');
    await started('take-1');
    hostLeft();
    hostBack();
    await started('take-1');
    expect(result.current.state.peerRecording).toBe(true);
    expect(result.current.state.peerRecordingSeq).toBe(0);
  });

  it.each(['left-out guest', 'present-only device'] as const)(
    'keeps peerRecordingSeq at 0 for a %s when the same take id is re-announced',
    async (who) => {
      const { result } = await pageOf(who);
      await started('take-1');
      hostBack();
      hostLeft({});
      await started('take-1');
      expect(result.current.state.peerRecording).toBe(true);
      expect(result.current.state.peerRecordingSeq).toBe(0);
    }
  );

  it('clears the countdown while keeping the REC badge when the host drops mid-countdown on a recording guest', async () => {
    const { result } = await pageOf('recorded guest');
    await started('take-1');
    hostLeft();
    hostBack();
    countdown();
    expect(result.current.state.countdownEndsAt).not.toBeNull();
    expect(result.current.state.peerRecording).toBe(true);

    hostLeft();
    expect(result.current.state.countdownEndsAt).toBeNull();
    expect(result.current.state.peerRecording).toBe(true);
  });

  it('keeps peerRecordingSeq at 0 for a producer when a new take starts after the host left', async () => {
    const { result } = await pageOf('producer');
    await started('take-1');
    hostLeft();
    hostBack();
    await started('take-2');
    expect(result.current.state.peerRecording).toBe(true);
    expect(result.current.state.peerRecordingSeq).toBe(0);
  });

  it('is believed over by a recording guest once it is left out, who is told of the next take when ticked again', async () => {
    const { result } = await pageOf('recorded guest');
    await started('take-1');
    hostLeft();
    hostBack();
    await setRecorded(false);
    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.peerRecording).toBe(false);

    await setRecorded(true);
    countdown();
    expect(result.current.state.countdownEndsAt).not.toBeNull();
    await started('take-2');
    expect(result.current.state.peerRecording).toBe(true);
    expect(result.current.state.phase).toBe('recording');
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(2);
  });

  it('goes on for a recording guest whom the host sets as recorded after it dropped out', async () => {
    const { result } = await pageOf('recorded guest');
    await started('take-1');
    hostLeft();
    hostBack();
    await setRecorded(true);
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.peerRecording).toBe(true);
  });

  it('is believed over by a recording guest who leaves', async () => {
    const { result } = await pageOf('recorded guest');
    await started('take-1');
    hostLeft();
    await act(async () => {
      await result.current.leave();
    });
    expect(result.current.state.phase).toBe('left');
    expect(result.current.state.peerRecording).toBe(false);
  });

  it('never takes the badge of the new take from a guest whose old recording that take ends', async () => {
    const { result, said } = await pageOf('recorded guest');
    await started('take-1');
    hostLeft();
    hostBack();
    said.length = 0;
    await started('take-2');
    expect(vi.mocked(endGuestRecording)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startGuestRecording)).toHaveBeenCalledTimes(2);
    expect(said).not.toContain(false);
    expect(result.current.state.phase).toBe('recording');
  });

  it('is not believed over by a guest who comes back to a room where it runs again', async () => {
    const { result } = await pageOf('recorded guest');
    await started('take-1');
    hostLeft();
    act(() =>
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-me',
        ordinal: 5,
        peers: [{ ...HOST, peerId: 'p-host-2', ordinal: 4 }],
        recording: true,
      })
    );
    await setRecorded(false);
    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.peerRecording).toBe(true);
  });

  it('is not believed over by a guest once the host has resumed it', async () => {
    const { result, said } = await pageOf('recorded guest');
    await started('take-1');
    hostLeft();
    hostBack();
    await started('take-1');
    said.length = 0;
    await act(async () => {
      await result.current.leave();
    });
    // The call it left is still being recorded, as after any other leave.
    expect(said).not.toContain(false);
  });
});

describe('the host and a guest set as not recorded', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.clearAllMocks());

  const carol = { peerId: 'p-carol', ordinal: 2, role: 'guest', displayName: 'Carol', notRecorded: true };
  const dan = { peerId: 'p-dan', ordinal: 3, role: 'guest', displayName: 'Dan' };
  const hostStream = {
    getTracks: () => [],
    getAudioTracks: () => [{ kind: 'audio' }],
    getVideoTracks: () => [{ kind: 'video' }],
  } as unknown as MediaStream;

  /** Joins as host with `peers` already in the room. */
  async function hostInRoom(peers: unknown[]) {
    const { result, unmount } = renderHook(() => useRoom('xyz-test-room'));
    await act(async () => {
      await result.current.join(hostStream, 'Host Hana');
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers,
        recording: false,
      });
    });
    return { result, unmount };
  }

  /** The real onDataChannel of the latest connection to one peer. */
  function channelFrom(peerId: string, label: string) {
    const channel = Object.assign(new EventTarget(), {
      label,
      readyState: 'open',
      send: vi.fn(),
      close: vi.fn(),
    }) as unknown as RTCDataChannel;
    act(() => {
      vi.mocked(PeerConnection)
        .mock.calls.map(([o]) => o)
        .reverse()
        .find((o) => o.remotePeerId === peerId)!
        .onDataChannel!(channel);
    });
    return channel;
  }

  /** This browser's crash copy of the room's take, as findTakeJournals hands it back. */
  const journal = {
    dirName: 'openmeet-take-1',
    notes: {
      room: 'xyz-test-room',
      recordingId: 'rec-1',
      take: 1,
      hostStartMs: 1_000_000,
      files: [{ file: 'guest_rec-1.mp4', kind: 'camera', key: 'R1', slot: 0 }],
      backups: [],
      markers: [],
    },
    notesOk: true,
    dead: false,
    bytes: 0,
  } as unknown as TakeJournal;

  it('closes every recording channel of a guest set as not recorded, and binds none', async () => {
    const { result } = await hostInRoom([carol, dan]);
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');

    const camera = channelFrom('p-carol', 'recording#k');
    const audio = channelFrom('p-carol', 'recording-audio#k');
    const screen = channelFrom('p-carol', 'recording-screen-1');
    // An earlier take's backup is the host's to take by hand: the refusal sits
    // after the branch that offers it, so this one is not closed here.
    const backup = channelFrom('p-carol', 'backup#rec-0');

    for (const channel of [camera, audio, screen]) {
      expect(channel.close).toHaveBeenCalledTimes(1);
    }
    expect(backup.close).not.toHaveBeenCalled();
    expect(vi.mocked(bindHostGuestChannel)).not.toHaveBeenCalled();
    expect(vi.mocked(bindHostAudioChannel)).not.toHaveBeenCalled();
    expect(vi.mocked(bindHostScreenChannel)).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('binds a recorded guest’s channel as before, and leaves it open', async () => {
    const { result } = await hostInRoom([carol, dan]);
    await act(async () => {
      await result.current.startRecording();
    });
    const handles = await vi.mocked(startHostRecording).mock.results.at(-1)!.value;

    // The guest set as not recorded joined first and opened a channel; it took
    // no slot, so the recorded guest's is still the first one bound.
    channelFrom('p-carol', 'recording#k');
    const channel = channelFrom('p-dan', 'recording#k');

    expect(channel.close).not.toHaveBeenCalled();
    expect(vi.mocked(bindHostGuestChannel)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(bindHostGuestChannel).mock.calls[0]![0]).toBe(channel);
    expect(vi.mocked(bindHostGuestChannel).mock.calls[0]![1]).toBe(handles);
    expect(vi.mocked(bindHostGuestChannel).mock.calls[0]![2]).toBe('p-dan');

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('checks the setting when a channel arrives, not when the connection was built', async () => {
    const { result } = await hostInRoom([dan]);
    act(() => {
      emitSignal('peer-recorded', { type: 'peer-recorded', peerId: 'p-dan', recorded: false });
    });
    await act(async () => {
      await result.current.startRecording();
    });

    const channel = channelFrom('p-dan', 'recording#k2');

    expect(channel.close).toHaveBeenCalledTimes(1);
    expect(vi.mocked(bindHostGuestChannel)).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('refuses a channel that arrives in the same turn as the setting', async () => {
    await hostInRoom([dan]);
    let channel!: RTCDataChannel;
    // One turn: the Room's answer and the channel, with no render in between.
    act(() => {
      emitSignal('peer-recorded', { type: 'peer-recorded', peerId: 'p-dan', recorded: false });
      channel = channelFrom('p-dan', 'recording#k3');
    });

    expect(channel.close).toHaveBeenCalledTimes(1);
    expect(vi.mocked(bindHostGuestChannel)).not.toHaveBeenCalled();
  });

  it('closes a channel that waited through the reload once its guest is set as not recorded', async () => {
    vi.mocked(findTakeJournals).mockResolvedValue([journal]);
    const { result } = await hostInRoom([dan]);
    const waiting = channelFrom('p-dan', 'recording#R1');
    await vi.waitFor(() => expect(result.current.state.resumeOffer?.canResume).toBe(true));

    act(() => {
      emitSignal('peer-recorded', { type: 'peer-recorded', peerId: 'p-dan', recorded: false });
    });
    act(() => {
      emitSignal('recording-capability', {
        type: 'recording-capability',
        from: 'guest',
        fromPeerId: 'p-dan',
        mp4: true,
        wav: false,
      });
    });

    vi.mocked(resumeHostRecording).mockResolvedValue({
      recordingId: 'rec-1',
      take: 1,
      hostStartMs: 1_000,
      slotPeerIds: new Map([[0, 'p-dan']]),
    } as never);

    await act(async () => {
      await result.current.resumeRecording();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(waiting.close).toHaveBeenCalledTimes(1);
    expect(vi.mocked(resumeHostRecording).mock.calls[0]![0].channels).toEqual([]);
    expect(vi.mocked(syncCallCopies)).toHaveBeenCalled();
    const copied = vi.mocked(syncCallCopies).mock.calls.at(-1)![1].map((p) => p.peerId);
    expect(copied).not.toContain('p-dan');

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('keeps a not-recorded guest’s chat on screen but out of the take’s chat file', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();

    vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
      recordingId: 'rec-not-recorded-chat',
      take: 1,
      dir: fakeDir as never,
      hostStartMs: 10_000,
      hostWriter: { fileName: 'host_rec-not-recorded-chat.mp4' },
      guestWriter: { fileName: 'guest_rec-not-recorded-chat.mp4' },
      slotPeerIds: new Map([[0, 'p-dan']]),
      receiver: {
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        guestStartHostMs: 10_500,
        syncRttMs: 10,
        bytesWritten: 1,
      },
    } as never));

    const { result } = await hostInRoom([carol, dan]);
    await act(async () => {
      await result.current.startRecording();
    });

    act(() => {
      emitSignal('chat', {
        type: 'chat',
        from: 'guest',
        fromPeerId: 'p-carol',
        fromName: 'Carol',
        text: 'off the record',
        ts: 1,
      });
      emitSignal('chat', {
        type: 'chat',
        from: 'guest',
        fromPeerId: 'p-dan',
        fromName: 'Dan',
        text: 'on the record',
        ts: 2,
      });
    });

    // Everyone in the call still sees both lines.
    expect(result.current.state.messages.map((m) => m.text)).toEqual(['off the record', 'on the record']);

    // Carol is gone before the take ends: the tag has to be on the message
    // already, because only the moment it arrived knew who sent it.
    act(() => {
      emitSignal('peer-left', { type: 'peer-left', peerId: 'p-carol', role: 'guest', reason: 'left' });
    });

    await act(async () => {
      await result.current.endRecording();
    });

    const chatContent = new TextDecoder().decode(writtenFiles.get('chat_rec-not-recorded-chat.txt')?.data);
    expect(chatContent).toContain('on the record');
    expect(chatContent).not.toContain('off the record');
    expect(chatContent).not.toContain('Carol');
  });

  it('drops a marker from a guest set as not recorded and keeps the recorded guest’s', async () => {
    const { result } = await hostInRoom([carol, dan]);
    await act(async () => {
      await result.current.startRecording();
    });

    act(() => {
      emitSignal('marker', {
        type: 'marker',
        label: 'Carol marker',
        from: 'guest',
        fromPeerId: 'p-carol',
        fromName: 'Carol',
      });
    });
    expect(result.current.state.markers).toHaveLength(0);

    act(() => {
      emitSignal('marker', {
        type: 'marker',
        label: 'Dan marker',
        from: 'guest',
        fromPeerId: 'p-dan',
        fromName: 'Dan',
      });
    });
    expect(result.current.state.markers.map((m) => m.label)).toEqual(['Dan marker']);

    await act(async () => {
      await result.current.endRecording();
    });
  });
});

describe('the countdown before a take', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
    vi.mocked(findTakeJournals).mockResolvedValue([]);
    vi.mocked(pickRecordingDirectory).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  const hostStream = {
    getTracks: () => [],
    getAudioTracks: () => [{ kind: 'audio' }],
    getVideoTracks: () => [{ kind: 'video' }],
  } as unknown as MediaStream;

  /** A host in a room with one guest, nothing recording, and the folder the picker will hand back. */
  async function hostInCall() {
    const folder = fakeDirectory().dir;
    vi.mocked(pickRecordingDirectory).mockResolvedValue(folder as never);
    const { result, unmount } = renderHook(() => useRoom('xyz-test-room'));
    await act(async () => {
      await result.current.join(hostStream, 'Host Hana');
    });
    await act(async () => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-bob', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });
    return { result, unmount, folder };
  }

  async function hostWithFolder() {
    const host = await hostInCall();
    await act(async () => {
      await host.result.current.chooseFolder();
    });
    return host;
  }

  const named = (name: string) => Object.assign(new Error('failed'), { name });

  /**
   * Presses Record and lets `ms` of the countdown pass. The promise is handed
   * back inside an object: returned bare, an async function would wait for it.
   */
  async function pressRecord(result: { current: ReturnType<typeof useRoom> }, ms: number) {
    let done = Promise.resolve();
    await act(async () => {
      done = result.current.recordWithCountdown();
      await vi.advanceTimersByTimeAsync(ms);
    });
    return { done };
  }

  it('starts the take when three seconds have been counted, in the folder chosen before it', async () => {
    const { result, folder } = await hostWithFolder();
    vi.useFakeTimers();
    const { done } = await pressRecord(result, 2999);
    expect(vi.mocked(pickRecordingDirectory)).toHaveBeenCalledTimes(1);
    expect(result.current.state.countdownEndsAt).toBe(Date.now() + 1);
    expect(result.current.state.phase).not.toBe('recording');
    expect(vi.mocked(startHostRecording)).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await done;
    });
    expect(vi.mocked(startHostRecording)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startHostRecording).mock.calls[0]![0].dir).toBe(folder);
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.countdownEndsAt).toBeNull();

    vi.useRealTimers();
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('counts nothing down when the folder prompt is dismissed, and says so when it fails', async () => {
    const { result } = await hostInCall();
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('AbortError'));
    await act(async () => {
      await result.current.chooseFolder();
      await result.current.recordWithCountdown();
    });
    expect(result.current.state.folderName).toBeNull();
    expect(result.current.state.countdownEndsAt).toBeNull();
    expect(result.current.state.recordingError).toBeNull();

    // The press before is over, so this one is a press of its own.
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(new Error('no picker'));
    await act(async () => {
      await result.current.chooseFolder();
      await result.current.recordWithCountdown();
    });
    expect(result.current.state.countdownEndsAt).toBeNull();
    expect(result.current.state.recordingError).toBe('Recording failed: no picker');
    expect(vi.mocked(pickRecordingDirectory)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(startHostRecording)).not.toHaveBeenCalled();
  });

  it('starts one take however often Record is pressed while it counts, and asks for the folder once a session', async () => {
    const { result, folder } = await hostWithFolder();
    vi.useFakeTimers();
    const first = await pressRecord(result, 1000);
    const second = await pressRecord(result, 0);
    // The second press did not start the count again.
    expect(result.current.state.countdownEndsAt).toBe(Date.now() + 2000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
      await Promise.all([first.done, second.done]);
    });
    expect(vi.mocked(startHostRecording)).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
    await act(async () => {
      await result.current.endRecording();
    });
    act(() => {
      result.current.newTake();
    });
    vi.useFakeTimers();
    const next = await pressRecord(result, 3000);
    await act(async () => {
      await next.done;
    });
    expect(vi.mocked(pickRecordingDirectory)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startHostRecording)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(startHostRecording).mock.calls[1]![0].dir).toBe(folder);

    vi.useRealTimers();
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it.each(['recording', 'finalizing'])('does nothing on a press of Record while a take is %s', async (phase) => {
    const { result } = await hostWithFolder();
    vi.useFakeTimers();
    const { done } = await pressRecord(result, 3000);
    await act(async () => {
      await done;
    });
    const takeOne = await vi.mocked(startHostRecording).mock.results[0]!.value;
    let saved: (r: { backup: null }) => void = () => {};
    vi.mocked(endHostRecording).mockReturnValueOnce(new Promise((resolve) => { saved = resolve; }) as never);
    let ending = Promise.resolve();
    const end = () =>
      act(async () => {
        ending = result.current.endRecording();
      });
    if (phase === 'finalizing') await end();
    expect(result.current.state.phase).toBe(phase);

    signalSent = [];
    await pressRecord(result, 3000);
    const sent = signalSent.map((m) => m.type);

    vi.useRealTimers();
    if (phase === 'recording') await end();
    await act(async () => {
      saved({ backup: null });
      await ending;
    });
    expect(sent).toEqual([]);
    expect(vi.mocked(startHostRecording)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(endHostRecording).mock.calls.map(([h]) => h)).toEqual([takeOne]);
    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.takes.map((t) => t.take)).toEqual([1]);
  });

  it('takes its timer along when the page goes away', async () => {
    const { result, unmount } = await hostWithFolder();
    vi.useFakeTimers();
    await pressRecord(result, 1000);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(vi.mocked(startHostRecording)).not.toHaveBeenCalled();
  });

  // release() lets go of the stream, and a take needs one.
  it('starts no take when the host leaves while it counts', async () => {
    const { result } = await hostWithFolder();
    vi.useFakeTimers();
    const { done } = await pressRecord(result, 1000);
    await act(async () => {
      await result.current.leave();
      await vi.advanceTimersByTimeAsync(5000);
      await done;
    });
    expect(result.current.state.phase).toBe('left');
    expect(vi.mocked(startHostRecording)).not.toHaveBeenCalled();
  });

  const countdown = (seconds: unknown) => ({ type: 'recording-countdown', seconds });

  it('tells the room when its countdown starts, before the take is announced', async () => {
    const { result } = await hostWithFolder();
    signalSent = [];
    vi.useFakeTimers();
    const { done } = await pressRecord(result, 0);
    expect(signalSent).toEqual([{ type: 'recording-countdown', seconds: 3 }]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await done;
    });
    expect(signalSent.map((m) => m.type)).toEqual(['recording-countdown', 'recording-started']);

    vi.useRealTimers();
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('sends the room no countdown and asks for nothing while no folder is chosen', async () => {
    const { result } = await hostInCall();
    signalSent = [];
    await act(async () => {
      await result.current.recordWithCountdown();
    });
    expect(signalSent).toEqual([]);
    expect(vi.mocked(pickRecordingDirectory)).not.toHaveBeenCalled();
    expect(vi.mocked(startHostRecording)).not.toHaveBeenCalled();
  });

  it.each([
    ['Podcast', 'Podcast'],
    ['', 'your folder'],
    [undefined, 'your folder'],
  ])('names the chosen folder: a handle named %j reads %s', async (name, folderName) => {
    const { result } = await hostInCall();
    expect(result.current.state.folderName).toBeNull();
    vi.mocked(pickRecordingDirectory).mockResolvedValue({ ...fakeDirectory().dir, name } as never);
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBe(folderName);

    const before = result.current.state;
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state).toBe(before);
  });

  it.each(['NotAllowedError', 'SecurityError'])('keeps the folder when the picker for a new one is refused (%s)', async (name) => {
    const { result } = await hostWithFolder();
    expect(result.current.state.folderName).toBe('your folder');
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named(name));
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBe('your folder');
    expect(result.current.state.recordingError).toBe(
      'Permission to write to that folder was denied. Still using your folder.'
    );
  });

  it('keeps today’s refusal sentence when no folder has been chosen yet', async () => {
    const { result } = await hostInCall();
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('NotAllowedError'));
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBeNull();
    expect(result.current.state.recordingError).toBe(
      'Permission to write to that folder was denied. Press Record again and choose a folder you own.'
    );
  });

  it.each(['NotFoundError', 'InvalidStateError'])('keeps the folder when the picker fails with %s', async (name) => {
    const { result } = await hostWithFolder();
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named(name));
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBe('your folder');
    expect(result.current.state.recordingError).toBe(
      'That folder is not there any more. Still using your folder.'
    );
  });

  it('keeps the folder and uses the general error message on other picker failures', async () => {
    const { result } = await hostWithFolder();
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(new Error('picker exploded'));
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBe('your folder');
    expect(result.current.state.recordingError).toContain('picker exploded');
  });

  it('leaves recordingError null when the picker is dismissed with a folder already chosen', async () => {
    const { result } = await hostWithFolder();
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('AbortError'));
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBe('your folder');
    expect(result.current.state.recordingError).toBeNull();
  });

  it('clears its own folder alert on a later good pick, without clearing an unrelated alert', async () => {
    const { result } = await hostWithFolder();
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('NotAllowedError'));
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.recordingError).toBe(
      'Permission to write to that folder was denied. Still using your folder.'
    );
    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce({ ...fakeDirectory().dir, name: 'Folder B' } as never);
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBe('Folder B');
    expect(result.current.state.recordingError).toBeNull();

    // A refused pick followed by an unrelated error keeps the unrelated error after a good pick.
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('NotAllowedError'));
    await act(async () => {
      await result.current.chooseFolder();
    });
    vi.mocked(startHostRecording).mockRejectedValueOnce(named('DiskFullError'));
    vi.useFakeTimers();
    const { done } = await pressRecord(result, 3000);
    await act(async () => {
      await done;
    });
    vi.useRealTimers();
    const unrelated = result.current.state.recordingError;
    expect(unrelated).not.toBeNull();
    expect(unrelated).not.toContain('Still using');
    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce({ ...fakeDirectory().dir, name: 'Folder C' } as never);
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBe('Folder C');
    expect(result.current.state.recordingError).toBe(unrelated);
  });

  const GONE = 'That folder is not there any more. Press Record and choose a folder.';
  it.each([
    ['NotAllowedError', /^Permission to write to that folder was denied/],
    ['SecurityError', /^Permission to write to that folder was denied/],
    ['NotFoundError', GONE],
    ['InvalidStateError', GONE],
    ['TypeMismatchError', /^Recording failed/],
  ])('forgets a folder the take could not start in (%s), so the next Record counts nothing down', async (name, says) => {
    const { result } = await hostWithFolder();
    vi.mocked(startHostRecording).mockRejectedValueOnce(named(name));
    vi.useFakeTimers();
    const { done } = await pressRecord(result, 3000);
    await act(async () => {
      await done;
    });
    expect(result.current.state.folderName).toBeNull();
    expect(result.current.state.recordingError).toMatch(says);
    expect(result.current.state.recordingReason).toBe('folder');

    signalSent = [];
    vi.mocked(pickRecordingDirectory).mockClear();
    await pressRecord(result, 3000);
    expect(signalSent).toEqual([]);
    expect(vi.mocked(pickRecordingDirectory)).not.toHaveBeenCalled();
    expect(vi.mocked(startHostRecording)).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['DiskFullError', 'disk-full'],
    ['UnsupportedCodecError', 'cannot-record'],
  ])('keeps the folder when the take fails for another reason (%s)', async (name, reason) => {
    const { result } = await hostWithFolder();
    vi.mocked(startHostRecording).mockRejectedValueOnce(named(name));
    vi.useFakeTimers();
    const { done } = await pressRecord(result, 3000);
    await act(async () => {
      await done;
    });
    expect(result.current.state.recordingReason).toBe(reason);
    expect(result.current.state.folderName).toBe('your folder');
  });

  it('opens no picker from the press of Record to the end of the take', async () => {
    const { result } = await hostWithFolder();
    vi.mocked(pickRecordingDirectory).mockClear();
    vi.mocked(pickRecordingDirectory).mockResolvedValue({ ...fakeDirectory().dir, name: 'Other' } as never);
    const asksNothing = async () => {
      await act(async () => {
        await result.current.chooseFolder();
      });
      expect(vi.mocked(pickRecordingDirectory)).not.toHaveBeenCalled();
      expect(result.current.state.folderName).toBe('your folder');
    };
    let started: (h: RecordingHandles) => void = () => {};
    vi.mocked(startHostRecording).mockReturnValueOnce(new Promise((resolve) => { started = resolve; }));

    vi.useFakeTimers();
    const { done } = await pressRecord(result, 1000);
    await asksNothing();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(vi.mocked(startHostRecording)).toHaveBeenCalledTimes(1);
    await asksNothing();
    await act(async () => {
      started({ recordingId: 'rec-host-1', hostStartMs: 1_000_000 });
      await done;
    });
    expect(result.current.state.phase).toBe('recording');
    await asksNothing();

    vi.useRealTimers();
    let saved: (r: { backup: null }) => void = () => {};
    vi.mocked(endHostRecording).mockReturnValueOnce(new Promise((resolve) => { saved = resolve; }) as never);
    let ending = Promise.resolve();
    await act(async () => {
      ending = result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('finalizing');
    await asksNothing();
    await act(async () => {
      saved({ backup: null });
      await ending;
    });
    expect(result.current.state.phase).toBe('done');
  });

  it('gives a take that could not start its number back', async () => {
    const { result } = await hostWithFolder();
    vi.mocked(startHostRecording).mockRejectedValueOnce(named('DiskFullError'));
    vi.useFakeTimers();
    for (let press = 0; press < 2; press++) {
      const { done } = await pressRecord(result, 3000);
      await act(async () => {
        await done;
      });
    }
    expect(vi.mocked(startHostRecording).mock.calls.map(([o]) => o.take)).toEqual([1, 1]);
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.take).toBe(1);

    vi.useRealTimers();
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('records into the folder chosen for a returned backup, and asks for no other', async () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    try {
      const { result, folder } = await hostInCall();
      const channel = Object.assign(new EventTarget(), { label: 'backup', readyState: 'open', send: vi.fn(), close: vi.fn() });
      act(() => {
        vi.mocked(PeerConnection).mock.calls.at(-1)![0].onDataChannel!(channel as unknown as RTCDataChannel);
      });
      await act(async () => {
        await result.current.acceptBackups();
      });
      expect(result.current.state.folderName).toBe('your folder');

      vi.useFakeTimers();
      const { done } = await pressRecord(result, 3000);
      await act(async () => {
        await done;
      });
      expect(vi.mocked(startHostRecording).mock.calls[0]![0].dir).toBe(folder);
      expect(vi.mocked(pickRecordingDirectory)).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
      await act(async () => {
        await result.current.endRecording();
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows a guest the host’s countdown on its own clock, and takes it down when the take starts', async () => {
    const result = await joinGuest();
    vi.useFakeTimers();
    act(() => {
      emitSignal('recording-countdown', countdown(3));
    });
    expect(result.current.state.countdownEndsAt).toBe(Date.now() + 3000);
    vi.useRealTimers();

    await hostStartsTake();
    expect(result.current.state.peerRecording).toBe(true);
    expect(result.current.state.countdownEndsAt).toBeNull();
    await stopTake();
  });

  it('counts for at most three seconds, and nothing for a value that is not a positive number', async () => {
    const result = await joinGuest();
    vi.useFakeTimers();
    act(() => {
      emitSignal('recording-countdown', countdown(3600));
    });
    expect(result.current.state.countdownEndsAt).toBe(Date.now() + 3000);
    act(() => {
      emitSignal('recording-countdown', countdown(1.5));
    });
    expect(result.current.state.countdownEndsAt).toBe(Date.now() + 1500);

    for (const seconds of [0, -5, '3', null, undefined, NaN, Infinity, {}]) {
      act(() => {
        emitSignal('recording-countdown', countdown(3));
      });
      expect(result.current.state.countdownEndsAt).not.toBeNull();
      act(() => {
        emitSignal('recording-countdown', countdown(seconds));
      });
      expect(result.current.state.countdownEndsAt).toBeNull();
    }
  });

  const says = (seconds: number) => act(() => emitSignal('recording-countdown', countdown(seconds)));
  const passes = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it('ends a guest’s countdown by itself when no take follows it', async () => {
    const result = await joinGuest();
    vi.useFakeTimers();
    says(3);
    passes(2999);
    expect(result.current.state.countdownEndsAt).not.toBeNull();
    passes(1);
    expect(result.current.state.countdownEndsAt).toBeNull();
  });

  it('lets a cancelled countdown end nothing of the one that follows it', async () => {
    const result = await joinGuest();
    vi.useFakeTimers();
    says(3);
    passes(400);
    says(0);
    passes(400);
    says(3);
    const endsAt = Date.now() + 3000;
    expect(vi.getTimerCount()).toBe(1);
    passes(2500);
    expect(result.current.state.countdownEndsAt).toBe(endsAt);
    passes(500);
    expect(result.current.state.countdownEndsAt).toBeNull();
  });

  it('leaves no countdown timer behind when the page goes away', async () => {
    await joinGuest();
    vi.useFakeTimers();
    const before = vi.getTimerCount();
    says(3);
    expect(vi.getTimerCount()).toBe(before + 1);
    cleanup();
    expect(vi.getTimerCount()).toBe(before);
  });

  it('shows the countdown over a take this page still records: the host counts only when that one is over', async () => {
    const result = await joinGuest();
    await hostStartsTake();
    act(() => {
      emitSignal('recording-countdown', countdown(3));
    });
    expect(result.current.state.countdownEndsAt).not.toBeNull();
    expect(result.current.state.peerRecording).toBe(true);
    await stopTake();
  });

  it('never shows a host someone else’s countdown', async () => {
    const { result } = await hostInCall();
    act(() => {
      emitSignal('recording-countdown', countdown(3));
    });
    expect(result.current.state.countdownEndsAt).toBeNull();
  });

  it('clears a lobby refusal on a later good pick', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    await act(async () => {});
    expect(result.current.state.phase).toBe('lobby');

    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('NotAllowedError'));
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBeNull();
    expect(result.current.state.recordingError).not.toBeNull();

    const podcast = { ...fakeDirectory().dir, name: 'Podcast' };
    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce(podcast as never);
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBe('Podcast');
    expect(result.current.state.recordingError).toBeNull();
  });

  it('keeps the lobby folder and clears the refusal on join, then records into that folder with no second prompt', async () => {
    const podcast = { ...fakeDirectory().dir, name: 'Podcast' };
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    await act(async () => {});
    expect(result.current.state.phase).toBe('lobby');

    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce(podcast as never);
    await act(async () => {
      await result.current.chooseFolder();
    });
    vi.mocked(pickRecordingDirectory).mockRejectedValueOnce(named('NotAllowedError'));
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(result.current.state.folderName).toBe('Podcast');
    expect(result.current.state.recordingError).toBe(
      'Permission to write to that folder was denied. Still using Podcast.'
    );

    await act(async () => {
      await result.current.join(hostStream, 'Host Hana');
    });
    expect(result.current.state.recordingError).toBeNull();
    expect(result.current.state.folderName).toBe('Podcast');

    await act(async () => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-bob', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });
    vi.mocked(pickRecordingDirectory).mockClear();
    vi.useFakeTimers();
    const { done } = await pressRecord(result, 3000);
    await act(async () => {
      await done;
    });
    expect(vi.mocked(pickRecordingDirectory)).not.toHaveBeenCalled();
    expect(vi.mocked(startHostRecording)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(startHostRecording).mock.calls[0]![0].dir).toBe(podcast);

    vi.useRealTimers();
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('opens one picker for overlapping chooseFolder calls, and clears the lock after AbortError', async () => {
    const { result, folder } = await hostWithFolder();
    vi.mocked(pickRecordingDirectory).mockClear();

    let rejectFirst!: (err: Error) => void;
    vi.mocked(pickRecordingDirectory).mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectFirst = reject;
      })
    );
    let first!: Promise<void>;
    let second!: Promise<void>;
    await act(async () => {
      first = result.current.chooseFolder();
      second = result.current.chooseFolder();
    });
    expect(vi.mocked(pickRecordingDirectory)).toHaveBeenCalledTimes(1);

    await act(async () => {
      rejectFirst(named('AbortError'));
      await Promise.all([first, second]);
    });
    expect(result.current.state.folderName).toBe('your folder');
    expect(result.current.state.recordingError).toBeNull();

    const nextDir = { ...folder, name: 'Podcast2' };
    vi.mocked(pickRecordingDirectory).mockResolvedValueOnce(nextDir as never);
    await act(async () => {
      await result.current.chooseFolder();
    });
    expect(vi.mocked(pickRecordingDirectory)).toHaveBeenCalledTimes(2);
    expect(result.current.state.folderName).toBe('Podcast2');
  });
});

describe('marker labels and positions where they enter', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
    vi.mocked(findTakeJournals).mockResolvedValue([]);
  });
  afterEach(() => vi.clearAllMocks());

  /** A host whose take started `agoMs` ago, and the folder its sidecars are written to. */
  async function hostRecording(agoMs: number, extra: Record<string, unknown> = {}, hook = () => useRoom('xyz-test-room')) {
    const { dir, writtenFiles } = fakeDirectory();
    const start = Date.now() - agoMs;
    vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
      recordingId: 'rec-notes',
      take: 1,
      dir: dir as never,
      hostStartMs: start,
      hostWriter: { fileName: 'host_rec-notes.mp4', close: vi.fn().mockResolvedValue(undefined) },
      guestWriter: { fileName: 'guest_rec-notes.mp4', close: vi.fn().mockResolvedValue(undefined) },
      slotPeerIds: new Map([[0, 'p-guest']]),
      receiver: {
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        guestStartHostMs: start + 500,
        syncRttMs: 10,
        bytesWritten: 1,
      },
      ...extra,
    } as never));

    const { result } = renderHook(hook);
    const stream = Object.assign(new EventTarget(), {
      getTracks: () => [{ kind: 'video' }, { kind: 'audio' }],
      getAudioTracks: () => [{ kind: 'audio' }],
      getVideoTracks: () => [{ kind: 'video' }],
    }) as unknown as MediaStream;
    await act(async () => {
      await result.current.join(stream, 'Host Ana');
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-guest', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });
    await act(async () => {
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    return { result, start, writtenFiles };
  }

  it('places the host’s own note at the moment it was started, in the chapters file too', async () => {
    const { result, start, writtenFiles } = await hostRecording(60_000);
    act(() => {
      result.current.addMarker('great answer', start + 52_000);
      result.current.addMarker('');
      result.current.addMarker('too early', start - 5_000);
    });
    const [noted, bare, early] = result.current.state.markers;
    expect(noted).toMatchObject({ atMs: 52_000, label: 'great answer', from: 'host' });
    // No moment given: the press itself, a minute into the take.
    expect(bare!.atMs).toBeGreaterThanOrEqual(60_000);
    expect(early!.atMs).toBe(0);

    await act(async () => {
      await result.current.endRecording();
    });
    const chapters = new TextDecoder().decode(writtenFiles.get('chapters_rec-notes.txt')?.data);
    expect(chapters).toContain('0:52 great answer');
  });

  it('cuts the host’s own label to the limit the crash copy reads back', async () => {
    const { result } = await hostRecording(1_000);
    act(() => {
      result.current.addMarker('n'.repeat(250));
    });
    expect(result.current.state.markers[0]!.label).toBe('n'.repeat(200));

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('cuts a guest’s label before it is sent, and sends nothing of the guest’s clock', async () => {
    const result = await joinGuest();
    await hostStartsTake();
    act(() => {
      result.current.addMarker('n'.repeat(250), Date.now() - 5_000);
    });
    expect(signalSent.filter((m) => m.type === 'marker')).toEqual([
      { type: 'marker', label: 'n'.repeat(200) },
    ]);
    expect(result.current.state.markers.map((m) => m.label)).toEqual(['n'.repeat(200)]);
    await stopTake();
  });

  it('keeps the host’s own note in this browser and sends none of it to the Room', async () => {
    const { result } = await hostRecording(60_000);
    act(() => {
      result.current.addMarker('great answer', Date.now() - 8_000);
      result.current.addMarker('');
    });
    expect(result.current.state.markers).toHaveLength(2);
    expect(signalSent.filter((m) => m.type === 'marker')).toEqual([]);

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('places a relayed marker when it arrives, and takes neither a position nor a label that is not text from its sender', async () => {
    const { result, start } = await hostRecording(60_000);
    act(() => {
      emitSignal('marker', {
        type: 'marker',
        label: 'from Bob',
        from: 'guest',
        fromPeerId: 'p-guest',
        fromName: 'Bob',
        at: start + 5_000,
        atMs: 5_000,
      } as never);
      emitSignal('marker', { type: 'marker', label: ['x'], from: 'guest', fromPeerId: 'p-guest' } as never);
      emitSignal('marker', { type: 'marker', label: { length: 1 }, from: 'guest', fromPeerId: 'p-guest' } as never);
    });
    const [relayed, list, lookalike] = result.current.state.markers;
    expect(relayed).toMatchObject({ label: 'from Bob', from: 'guest', name: 'Bob' });
    // A minute into the take, when it arrived: not the five seconds it names.
    expect(relayed!.atMs).toBeGreaterThanOrEqual(60_000);
    expect(list!.label).toBe('');
    expect(lookalike!.label).toBe('');

    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('lists a note started before an earlier marker in time order, in sync.json and the summary', async () => {
    const { result, start, writtenFiles } = await hostRecording(60_000);
    act(() => {
      result.current.addMarker('');
      result.current.addMarker('started earlier', start + 10_000);
    });
    await act(async () => {
      await result.current.endRecording();
    });
    const sync = JSON.parse(new TextDecoder().decode(writtenFiles.get('sync_rec-notes.json')?.data));
    expect(sync.markers.map((m: { label: string }) => m.label)).toEqual(['started earlier', '']);
    expect(result.current.state.summary?.markers.map((m) => m.label)).toEqual(['started earlier', '']);
  });

  it('answers a press with its marker, and puts a note on that one of two in the same second, in the crash copy and the chapters file too', async () => {
    const notes = { files: [], markers: [] as unknown[] };
    const journal = {
      notes,
      note: (change: (n: typeof notes) => void) => change(notes),
      finish: vi.fn().mockResolvedValue(undefined),
    };
    const { result, start, writtenFiles } = await hostRecording(60_000, { journal });
    const [first, second] = await act(async () => [
      result.current.addMarker('', start + 12_000),
      result.current.addMarker('', start + 12_000),
    ]);
    expect(result.current.state.markers).toEqual([first, second]);
    act(() => result.current.noteMarker(second!, 'great answer'));
    const noted = [
      { atMs: 12_000, label: '', from: 'host', name: 'Host Ana' },
      { atMs: 12_000, label: 'great answer', from: 'host', name: 'Host Ana' },
    ];
    expect(result.current.state.markers).toEqual(noted);
    expect(notes.markers).toEqual(noted);

    // A look-alike is not the marker itself.
    act(() => result.current.noteMarker({ ...first! }, 'somewhere else'));
    expect(result.current.state.markers).toEqual(noted);

    act(() => result.current.noteMarker(first!, 'n'.repeat(250)));
    expect(result.current.state.markers[0]!.label).toBe('n'.repeat(200));

    await act(async () => {
      await result.current.endRecording();
    });
    const chapters = new TextDecoder().decode(writtenFiles.get('chapters_rec-notes.txt')?.data);
    expect(chapters).toBe(`0:00 Start\n0:12 ${'n'.repeat(200)}\n0:12 great answer\n`);
  });

  const hostReloads = () => {
    act(() => emitSignal('peer-left', { type: 'peer-left', peerId: 'p-host', role: 'host', recordingEnded: true }));
    act(() =>
      emitSignal('peer-joined', { type: 'peer-joined', peerId: 'p-host-2', ordinal: 3, role: 'host', displayName: 'Host' })
    );
  };

  it('answers null to a guest whose socket is closed, or whose host is away or back without the take, and counts nothing', async () => {
    const result = await joinGuest();
    await hostStartsTake();
    const client = vi.mocked(SignalClient).mock.results.at(-1)!.value as { send: ReturnType<typeof vi.fn> };
    const press = () => act(async () => result.current.addMarker('great answer'));

    expect(await press()).toMatchObject({ label: 'great answer', from: 'guest' });
    expect(result.current.state.markers).toHaveLength(1);

    client.send.mockReturnValueOnce(false);
    expect(await press()).toBeNull();
    expect(result.current.state.markers).toHaveLength(1);

    act(() => emitSignal('peer-left', { type: 'peer-left', peerId: 'p-host', role: 'host' }));
    expect(await press()).toBeNull();
    expect(result.current.state.markers).toHaveLength(1);

    // Back in the room, and Resume recording not pressed: the host's page would drop it.
    hostReloads();
    expect(result.current.state.remotePeers.map((p) => p.role)).toEqual(['host']);
    client.send.mockClear();
    expect(await press()).toBeNull();
    expect(client.send).not.toHaveBeenCalled();
    expect(result.current.state.markers).toHaveLength(1);
    await stopTake();
  });

  it('answers a guest its marker again once the host has resumed the take', async () => {
    const result = await joinGuest();
    await hostStartsTake();
    hostReloads();
    const press = () => act(async () => result.current.addMarker('great answer'));
    expect(await press()).toBeNull();

    // A resumed host announces the same take again.
    await hostStartsTake();
    expect(await press()).toMatchObject({ label: 'great answer', from: 'guest' });
    expect(result.current.state.markers).toHaveLength(1);
    await stopTake();
  });

  it('answers null to a host with no take running', async () => {
    const { result } = await hostRecording(1_000);
    await act(async () => {
      await result.current.endRecording();
    });
    act(() => result.current.newTake());
    expect(result.current.addMarker('')).toBeNull();
  });

  it('knows when the take began in the very render that says it records, on the clock its markers use', async () => {
    const seen: (number | undefined)[] = [];
    const { result, start } = await hostRecording(60_000, {}, () => {
      const room = useRoom('xyz-test-room');
      if (room.state.phase === 'recording') seen.push(room.state.takeStartedAt);
      return room;
    });
    expect([...new Set(seen)]).toEqual([start]);
    await act(async () => {
      await result.current.endRecording();
    });
  });

  it('knows when a guest’s own recording began', async () => {
    const before = Date.now();
    const result = await joinGuest();
    await hostStartsTake();
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.takeStartedAt).toBeGreaterThanOrEqual(before);
    expect(result.current.state.takeStartedAt).toBeLessThanOrEqual(Date.now());
    await stopTake();
  });
});

describe('private messages in useRoom', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
    vi.mocked(findTakeJournals).mockResolvedValue([]);
  });
  afterEach(() => vi.clearAllMocks());

  const hostStream = Object.assign(new EventTarget(), {
    getTracks: () => [],
    getAudioTracks: () => [{ kind: 'audio' }],
    getVideoTracks: () => [{ kind: 'video' }],
  }) as unknown as MediaStream;

  /** Joins as host with Bob, a guest, already in the room. */
  async function hostWithBob() {
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    await act(async () => {
      await result.current.join(hostStream, 'Host Hana');
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers: [{ peerId: 'p-bob', ordinal: 2, role: 'guest', displayName: 'Bob' }],
        recording: false,
      });
    });
    return result;
  }

  const fromBob = (text: unknown, over: Record<string, unknown> = {}) => ({
    type: 'private-message',
    from: 'guest',
    fromPeerId: 'p-bob',
    fromName: 'Bob',
    text,
    ...over,
  });

  it('sends a message for one person as its own type, and keeps who it went to on the sender’s line', async () => {
    const result = await hostWithBob();
    act(() => {
      result.current.sendChat('to everyone');
      result.current.sendChat('for Bob', 'p-bob');
      result.current.sendChat('for someone gone', 'p-gone');
    });

    expect(signalSent.filter((m) => m.type === 'chat' || m.type === 'private-message')).toEqual([]);
    const own = { from: 'host', ts: expect.any(Number), self: true, fromName: 'Host Hana' };
    expect(result.current.state.messages).toEqual([
      { ...own, text: 'to everyone' },
      { ...own, text: 'for Bob', private: true, toPeerId: 'p-bob', toRole: 'guest' },
      {
        ...own,
        text: 'for someone gone',
        private: true,
        toPeerId: 'p-gone',
        toRole: 'guest',
        notDeliveredTo: [{ peerId: 'p-gone', role: 'guest' }],
      },
    ]);
  });

  it('marks a private message that arrives, and takes only text of a sane size from a sender it can read', async () => {
    const result = await hostWithBob();
    act(() => {
      for (const text of [undefined, null, 7, {}, 'x'.repeat(4001)]) emitSignal('private-message', fromBob(text));
      emitSignal('private-message', fromBob('hello'));
      emitSignal('private-message', fromBob('odd sender', { from: 7, fromPeerId: 9, fromName: {} }));
    });

    expect(result.current.state.messages).toEqual([
      { from: 'guest', text: 'hello', ts: expect.any(Number), private: true, fromPeerId: 'p-bob', fromName: 'Bob' },
      { from: 'guest', text: 'odd sender', ts: expect.any(Number), private: true },
    ]);
  });

  it('takes a private message as long as the message box allows', async () => {
    const result = await hostWithBob();
    const longest = 'x'.repeat(4000);
    act(() => emitSignal('private-message', fromBob(longest)));
    expect(result.current.state.messages.map((m) => m.text)).toEqual([longest]);
  });

  it('keeps a private message out of the take’s chat file, whichever side the host was on', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();
    vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
      recordingId: 'rec-private-chat',
      take: 1,
      dir: fakeDir as never,
      hostStartMs: 10_000,
      hostWriter: { fileName: 'host_rec-private-chat.mp4' },
      guestWriter: { fileName: 'guest_rec-private-chat.mp4' },
      slotPeerIds: new Map([[0, 'p-bob']]),
      receiver: {
        digestHex: async () => 'abc',
        senderSha256: 'abc',
        guestStartHostMs: 10_500,
        syncRttMs: 10,
        bytesWritten: 1,
      },
    } as never));

    const result = await hostWithBob();
    await act(async () => {
      await result.current.startRecording();
    });

    act(() => {
      emitSignal('chat', {
        type: 'chat',
        from: 'guest',
        fromPeerId: 'p-bob',
        fromName: 'Bob',
        text: 'for the room',
        ts: 1,
      });
      emitSignal('private-message', fromBob('for the host only'));
      result.current.sendChat('from the host to Bob only', 'p-bob');
    });

    // All three are on the host's screen, two of them marked.
    expect(result.current.state.messages.map((m) => [m.text, m.private === true])).toEqual([
      ['for the room', false],
      ['for the host only', true],
      ['from the host to Bob only', true],
    ]);

    await act(async () => {
      await result.current.endRecording();
    });

    const chatContent = new TextDecoder().decode(writtenFiles.get('chat_rec-private-chat.txt')?.data);
    expect(chatContent).toContain('for the room');
    expect(chatContent).not.toContain('for the host only');
    expect(chatContent).not.toContain('from the host to Bob only');
  });

  it('keeps a line written after the stop out of the take’s chat file, while the guests’ files are still awaited', async () => {
    const { dir: fakeDir, writtenFiles } = fakeDirectory();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    try {
      vi.mocked(startHostRecording).mockImplementationOnce(async () => ({
        recordingId: 'rec-chat-after',
        take: 1,
        dir: fakeDir as never,
        hostStartMs: 10_000,
        hostWriter: { fileName: 'host_rec-chat-after.mp4' },
      } as never));
      let arrived: (r: { backup: null }) => void = () => {};
      vi.mocked(endHostRecording).mockReturnValueOnce(new Promise((resolve) => { arrived = resolve; }) as never);
      const result = await hostWithBob();
      await act(async () => {
        await result.current.startRecording();
      });
      const say = (text: string, at: number) => {
        nowSpy.mockReturnValue(at);
        act(() => emitSignal('chat', { type: 'chat', from: 'guest', fromPeerId: 'p-bob', fromName: 'Bob', text }));
      };

      say('during', 12_000);
      nowSpy.mockReturnValue(20_000);
      let ending = Promise.resolve();
      await act(async () => {
        ending = result.current.endRecording();
      });
      expect(result.current.state.phase).toBe('finalizing');
      say('after', 21_000);
      nowSpy.mockReturnValue(22_000);
      await act(async () => {
        arrived({ backup: null });
        await ending;
      });

      expect(result.current.state.messages.map((m) => m.text)).toEqual(['during', 'after']);
      expect(new TextDecoder().decode(writtenFiles.get('chat_rec-chat-after.txt')?.data)).toBe('[0:02] guest Bob: during\n');
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('guest file names on a host page', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => vi.clearAllMocks());

  const ana = { peerId: 'p-ana', ordinal: 2, role: 'guest', displayName: 'Ana' };
  const bob = { peerId: 'p-bob', ordinal: 3, role: 'guest', displayName: 'Bob' };

  const channel = (label: string) =>
    Object.assign(new EventTarget(), { label, readyState: 'open', send: () => {} }) as unknown as RTCDataChannel;
  const channelTo = (peerId: string) =>
    vi.mocked(PeerConnection).mock.calls.map(([o]) => o).reverse().find((o) => o.remotePeerId === peerId)!
      .onDataChannel!;
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  it.each([
    ['Ana first in the room', [ana, bob]],
    ['Bob first in the room', [bob, ana]],
  ])("names a guest's camera file after that guest, with %s", async (_label, peers) => {
    const opened: string[] = [];
    const handles: RecordingHandles = {
      recordingId: 'rec-names',
      take: 1,
      dir: {
        getFileHandle: async (name: string) => {
          opened.push(name);
          return { name, createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
        },
      } as unknown as NonNullable<RecordingHandles['dir']>,
    };
    vi.mocked(startHostRecording).mockImplementationOnce(async () => handles as never);
    const { result } = renderHook(() => useRoom('xyz-test-room'));
    await act(async () => {
      await result.current.join(
        { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream,
        'Host Hana'
      );
    });
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'host',
        peerId: 'p-host',
        ordinal: 1,
        peers,
        recording: false,
      });
    });
    await act(async () => {
      await result.current.startRecording();
    });

    act(() => {
      channelTo('p-bob')(channel('recording#kb'));
    });
    await settle();
    act(() => {
      channelTo('p-ana')(channel('recording#ka'));
    });
    await settle();

    expect(opened).toEqual(['guest-bob_rec-names.mp4', 'guest2-ana_rec-names.mp4']);
    expect(result.current.state.recordingError).toBeNull();
  });
});

describe('endGuestRecording: what counts as reached the host', () => {
  const real = () =>
    vi.importActual<typeof import('@/hooks/recording-controller')>('@/hooks/recording-controller');
  const recorder = (blob: Blob | null) => ({ stop: vi.fn().mockResolvedValue(blob) });
  const streamed = (drained: boolean) => ({
    drain: vi.fn().mockResolvedValue(drained),
    digestHex: vi.fn().mockResolvedValue(''),
    isAbandoned: false,
    hasQueuedChunks: false,
    lastAckedIdx: 3,
  });
  const camera = new Blob(['camera-backup']);
  const wav = new Blob(['wav-backup']);

  it('is not drained when its WAV Backup never had a channel, though the camera file streamed', async () => {
    const { endGuestRecording: end } = await real();
    const ended = await end({
      recordingId: 'r',
      sender: streamed(true),
      backup: recorder(camera),
      wavBackup: recorder(wav),
    } as never);
    expect(ended.drained).toBe(false);
    expect(ended.wavBackup).toBe(wav);
  });

  it('is drained when its take streamed to the host', async () => {
    const { endGuestRecording: end } = await real();
    const ended = await end({
      recordingId: 'r',
      sender: streamed(true),
      wavSender: streamed(true),
      backup: recorder(camera),
      wavBackup: recorder(wav),
    } as never);
    expect(ended.drained).toBe(true);
  });

  it('is drained on a Present-only device, which records no Backup', async () => {
    const { endGuestRecording: end } = await real();
    const ended = await end({ recordingId: 'r' } as never);
    expect(ended.drained).toBe(true);
  });
});

describe('what a page says about a folder, a codec and a door it does not have', () => {
  const named = (name: string) => Object.assign(new Error('the reason'), { name });
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
    vi.mocked(findTakeJournals).mockResolvedValue([]);
  });
  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each(['InvalidStateError', 'NotFoundError', 'NotAllowedError'])(
    'names no folder to a guest whose recording could not be sent (%s)',
    async (name) => {
      vi.mocked(startGuestRecording).mockImplementationOnce(() => {
        throw named(name);
      });
      const result = await joinGuest();
      await hostStartsTake();
      expect(result.current.state.recordingError).toBe('Recording failed: the reason');
    }
  );

  it('leaves the codec warning to the page when a guest’s browser records no MP4', async () => {
    const result = await joinGuest();
    // Its page has read the codec for itself by now; this answer is the take's.
    vi.mocked(pickRecordingMime).mockReturnValueOnce(null);
    await hostStartsTake();
    expect(vi.mocked(startGuestRecording)).not.toHaveBeenCalled();
    expect(result.current.state.phase).not.toBe('recording');
    expect(result.current.state.recordingError).toBeNull();
  });

  it('says so when the recorder itself refuses the codec', async () => {
    vi.mocked(startGuestRecording).mockImplementationOnce(() => {
      throw named('UnsupportedCodecError');
    });
    const result = await joinGuest();
    await hostStartsTake();
    expect(result.current.state.recordingError).toMatch(/^This browser cannot record MP4/);
  });

  const HOST = { role: 'host', peerId: 'p-host', ordinal: 1, peers: [] };

  it('shows nobody waiting once the room closed a recording host’s tab, also after End & save', async () => {
    vi.mocked(pickRecordingDirectory).mockResolvedValue(fakeDirectory().dir as never);
    const result = await joinGuest(HOST);
    await act(async () => {
      emitSignal('room-access', {
        type: 'room-access',
        locked: false,
        waitingRoom: true,
        passcode: false,
        waiting: [{ peerId: 'p-wes', displayName: 'Wes', role: 'guest' }],
      });
      await result.current.startRecording();
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.access?.waiting).toHaveLength(1);

    const { onFatalClose } = vi.mocked(SignalClient).mock.calls.at(-1)![0];
    act(() => onFatalClose?.(4006, 'signal_lost'));
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.access).toBeNull();

    await act(async () => {
      await result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('done');
    expect(result.current.state.access).toBeNull();
  });

  /** A picked photo that is ready to present: jsdom draws none. */
  function pickedPhoto() {
    const track = Object.assign(new EventTarget(), { id: 'scr1', kind: 'video', enabled: true, stop: vi.fn() });
    const stream = Object.assign(new EventTarget(), {
      id: 'screen-stream',
      getTracks: () => [track],
      getVideoTracks: () => [track],
      getAudioTracks: () => [],
    }) as unknown as MediaStream;
    const present = vi.spyOn(screenLib, 'presentFile').mockResolvedValue({ stream, stop: () => track.stop() });
    return { file: new File(['x'], 'photo.png', { type: 'image/png' }), track, stream, present };
  }

  // Only a removed page lets go here: anyone else is still in the call.
  it.each(['guest', 'host'])('keeps the devices, the connections and the share of a %s whose save fails', async (role) => {
    const { file, stream, present } = pickedPhoto();
    try {
      const isHost = role === 'host';
      if (isHost) {
        const hostWriter = { fileName: 'host_rec-host-1.mp4', size: 1, close: vi.fn() };
        vi.mocked(startHostRecording).mockResolvedValueOnce({ recordingId: 'rec-host-1', hostWriter } as never);
      }
      const result = await joinGuest(
        isHost ? { ...HOST, peers: [{ peerId: 'p-bob', ordinal: 2, role: 'guest', displayName: 'Bob' }] } : {}
      );
      await act(async () => {
        await result.current.toggleScreenShare(file);
      });
      if (isHost) await act(() => result.current.startRecording());
      else await hostStartsTake();
      expect(result.current.state.phase).toBe('recording');

      vi.mocked(isHost ? endHostRecording : endGuestRecording).mockRejectedValueOnce(new Error('disk full'));
      if (isHost) await act(() => result.current.endRecording());
      else await stopTake();
      expect(result.current.state.phase).toBe('done');
      expect(result.current.state.recordingError).toContain('(disk full)');

      expect(vi.mocked(MediaManager).mock.results[0]!.value.stop).not.toHaveBeenCalled();
      const connections = vi.mocked(PeerConnection).mock.results;
      expect(connections).toHaveLength(1);
      expect(connections[0]!.value.close).not.toHaveBeenCalled();
      expect(result.current.state.screenSharing).toBe(true);
      expect(result.current.state.localScreenStream).toBe(stream);
    } finally {
      present.mockRestore();
    }
  });

  it('stops camera, mic, screen share, and sounds board once recorders flush on Leave while drain is still pending', async () => {
    const { file, track: screenTrack, stream: screenStream, present } = pickedPhoto();
    const getDisplayMedia = vi.fn().mockResolvedValue(screenStream);
    const origMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getDisplayMedia },
      configurable: true,
    });
    const outputTrack = { kind: 'audio', id: 'mixed', stop: vi.fn() };
    const origAudioContext = (globalThis as any).AudioContext;
    (globalThis as any).AudioContext = class {
      createMediaStreamDestination() {
        return { stream: { getAudioTracks: () => [outputTrack], getTracks: () => [outputTrack] } };
      }
      createMediaStreamSource() {
        return { connect: vi.fn() };
      }
      close = vi.fn();
    };
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
    try {
      const { result } = renderHook(() => useRoom('xyz-test-room'));
      const audioTrack = { kind: 'audio', id: 'a1', enabled: true, stop: vi.fn() } as unknown as MediaStreamTrack;
      const videoTrack = { kind: 'video', id: 'v1', enabled: true, stop: vi.fn() } as unknown as MediaStreamTrack;
      const fakeStream = {
        getTracks: () => [audioTrack, videoTrack],
        getAudioTracks: () => [audioTrack],
        getVideoTracks: () => [videoTrack],
      } as unknown as MediaStream;
      await act(async () => {
        await result.current.join(fakeStream, 'Guest Alice');
      });
      act(() => {
        emitSignal('role-assigned', {
          type: 'role-assigned',
          role: 'guest',
          peerId: 'p-guest',
          ordinal: 2,
          peers: [{ peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' }],
          recording: false,
        });
      });
      await act(async () => {
        emitSignal('recording-started', { type: 'recording-started', from: 'host', recordingId: 'rec-x', kind: 'camera', filename: 'host_rec-x.mp4' });
      });
      await act(async () => {
        expect(result.current.openMediaBoard()).not.toBeNull();
        await result.current.toggleScreenShare(file);
      });
      expect(result.current.state.screenSharing).toBe(true);
      expect(result.current.state.localScreenStream).toBe(screenStream);

      let capturedCb: (() => void) | undefined;
      let finishEnd!: (v: { drained: boolean; backup: Blob | null; wavBackup?: Blob | null }) => void;
      vi.mocked(endGuestRecording).mockImplementationOnce(
        (_h, onCaptured) =>
          new Promise((resolve) => {
            capturedCb = onCaptured;
            finishEnd = resolve;
          })
      );

      let leavePromise!: Promise<void>;
      act(() => {
        leavePromise = result.current.leave();
      });
      expect(result.current.state.phase).toBe('finalizing');
      expect(capturedCb).toBeTypeOf('function');

      const sentBefore = signalSent.length;
      await act(async () => {
        capturedCb?.();
      });
      expect(vi.mocked(MediaManager).mock.results[0]!.value.stop).toHaveBeenCalled();
      expect(screenTrack.stop).toHaveBeenCalled();
      expect(outputTrack.stop).toHaveBeenCalled();
      expect(result.current.state.screenSharing).toBe(false);
      expect(result.current.state.localScreenStream).toBeNull();
      expect(result.current.state.phase).toBe('finalizing');
      expect(signalSent.some((m) => m.type === 'leave')).toBe(false);
      expect(signalSent.slice(sentBefore)).toContainEqual({
        type: 'presence',
        micOn: false,
        camOn: false,
        screenSharing: false,
      });

      const presenceBefore = signalSent.filter((m) => m.type === 'presence').length;
      await act(async () => {
        await result.current.toggleScreenShare();
        result.current.setMic(true);
        result.current.setCam(true);
      });
      expect(getDisplayMedia).not.toHaveBeenCalled();
      expect(signalSent.filter((m) => m.type === 'presence').length).toBe(presenceBefore);

      await act(async () => {
        finishEnd({ drained: true, backup: null });
        await leavePromise;
      });
      expect(signalSent.some((m) => m.type === 'leave')).toBe(true);
      expect(result.current.state.phase).toBe('left');
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: origMediaDevices,
        configurable: true,
      });
      (globalThis as any).AudioContext = origAudioContext;
      HTMLMediaElement.prototype.play = origPlay;
      present.mockRestore();
    }
  });

  describe('a host who ends a take while a guest’s file is still on its way', () => {
    /** Presses `end` during a take, with a shared photo on screen, and stops where only the guest's file is missing. */
    async function hostEnds(end: 'leave' | 'endRecording') {
      const { file, track: screenTrack, present } = pickedPhoto();
      try {
        let arrive!: () => void;
        const arrived = new Promise<void>((resolve) => (arrive = resolve));
        vi.mocked(startHostRecording).mockResolvedValueOnce({
          recordingId: 'rec-host-1',
          hostStartMs: 1_000_000,
          hostRecorder: { totalBytes: 1, stopAndFlush: async () => {} },
          hostWriter: { fileName: 'host_rec-host-1.mp4', size: 1, close: async () => {} },
          channelRef: { current: { readyState: 'open' } },
          receiver: {
            fileName: 'guest_rec-host-1.mp4',
            whenFinalized: () => arrived,
            flushAck: () => {},
            digestHex: async () => 'abc',
            senderSha256: 'abc',
            receivedFinalized: true,
            isAbandoned: false,
            bytesWritten: 1,
          },
        } as never);
        const { endHostRecording: real } = await vi.importActual<typeof import('@/hooks/recording-controller')>(
          '@/hooks/recording-controller'
        );
        vi.mocked(endHostRecording).mockImplementationOnce(real);

        const track = (kind: string) => {
          const t = { kind, enabled: true, readyState: 'live', stop: () => void (t.readyState = 'ended'), getSettings: () => ({}) };
          return t;
        };
        // A stopped microphone has no settings to read any more.
        const mic = track('audio');
        mic.getSettings = () => (mic.readyState === 'live' ? { echoCancellation: true } : {});
        const camera = track('video');
        const { result } = renderHook(() => useRoom('xyz-test-room'));
        await act(() =>
          result.current.join(
            { getTracks: () => [mic, camera], getAudioTracks: () => [mic], getVideoTracks: () => [camera] } as never,
            'Hana'
          )
        );
        await act(async () =>
          emitSignal('role-assigned', {
            ...HOST,
            type: 'role-assigned',
            recording: false,
            peers: [{ peerId: 'p-bob', ordinal: 2, role: 'guest', displayName: 'Bob' }],
          })
        );
        await act(async () => void (await result.current.toggleScreenShare(file)));
        await act(() => result.current.startRecording());
        expect(result.current.state.phase).toBe('recording');

        signalSent = [];
        let ended!: Promise<void>;
        await act(async () => {
          ended = result.current[end]();
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(result.current.state.phase).toBe('finalizing');
        const guestArrives = () =>
          act(async () => {
            arrive();
            await ended;
          });
        return {
          result,
          mic,
          camera,
          screenTrack,
          guestArrives,
          socket: vi.mocked(SignalClient).mock.results.at(-1)!.value,
          peer: vi.mocked(PeerConnection).mock.results.at(-1)!.value,
        };
      } finally {
        present.mockRestore();
      }
    }
    const presences = () => signalSent.filter((m) => m.type === 'presence');
    const reportedEcho = () => vi.mocked(buildSyncReport).mock.calls.at(-1)![0].echoCancelled?.host;

    it('turns the devices off on Leave before the file has arrived, and closes the connections only then', async () => {
      const { result, mic, camera, screenTrack, guestArrives, socket, peer } = await hostEnds('leave');
      expect([mic.readyState, camera.readyState]).toEqual(['ended', 'ended']);
      expect(screenTrack.stop).toHaveBeenCalled();
      expect(result.current.state.screenSharing).toBe(false);
      expect(presences()).toEqual([{ type: 'presence', micOn: false, camOn: false, screenSharing: false }]);
      expect(signalSent.some((m) => m.type === 'leave')).toBe(false);
      expect(socket.close).not.toHaveBeenCalled();
      expect(peer.close).not.toHaveBeenCalled();
      expect(result.current.state.recordingError).toBeNull();

      await guestArrives();
      expect(signalSent.at(-1)).toEqual({ type: 'leave', reason: 'user-exit' });
      expect(socket.close).toHaveBeenCalled();
      expect(peer.close).toHaveBeenCalled();
      expect(result.current.state.phase).toBe('left');
      expect(result.current.state.recordingError).toBeNull();
      expect(result.current.state.takes).toHaveLength(1);
      expect(reportedEcho()).toBe(true);
    });

    it('keeps the host live after End & save', async () => {
      const { result, mic, camera, screenTrack, guestArrives, socket, peer } = await hostEnds('endRecording');
      await guestArrives();
      expect(result.current.state.phase).toBe('done');
      expect([mic.readyState, camera.readyState]).toEqual(['live', 'live']);
      expect(screenTrack.stop).not.toHaveBeenCalled();
      expect(result.current.state.screenSharing).toBe(true);
      expect(presences()).toEqual([]);
      expect(socket.close).not.toHaveBeenCalled();
      expect(peer.close).not.toHaveBeenCalled();
      expect(reportedEcho()).toBe(true);
    });
  });
});
