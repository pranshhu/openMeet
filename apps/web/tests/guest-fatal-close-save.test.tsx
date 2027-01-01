import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, act } from '@testing-library/react';
import { renderHook } from '@testing-library/react';
import { useRoom } from '@/hooks/useRoom';
import { CallStage } from '@/components/CallStage';
import { RoomView } from '@/components/RoomView';
import { BackupRecorder } from '@/lib/backup-recorder';
import { endGuestRecording, startGuestRecording } from '@/hooks/recording-controller';
import { PeerConnection } from '@/lib/peer';
import { MediaManager } from '@/lib/media';

let signalHandlers: Record<string, ((m: any) => void)[]> = {};
let signalSent: any[] = [];
let onFatalCloseCallback: ((code: number, reason: string) => void) | null = null;
let endGuestRecordingCalled = false;
let lastPeerOpts: any = null;

vi.mock('@/lib/api', () => ({
  getTurnCred: vi.fn().mockResolvedValue({ iceServers: [] }),
  getRoom: vi.fn().mockResolvedValue({ slug: 'test-room', expires_at: Date.now() + 10000 }),
  patchRecording: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/lib/host-token', () => ({
  getHostToken: vi.fn().mockReturnValue(null),
}));

vi.mock('@/lib/signal', () => ({
  SignalClient: vi.fn().mockImplementation((opts) => {
    onFatalCloseCallback = opts.onFatalClose ?? null;
    return {
      connect: vi.fn(),
      close: vi.fn(),
      reconnect: vi.fn(),
      send: vi.fn((m) => signalSent.push(m)),
      on: vi.fn((type: string, handler: (m: any) => void) => {
        (signalHandlers[type] ??= []).push(handler);
      }),
    };
  }),
}));

vi.mock('@/components/Lobby', () => ({
  Lobby: ({ onJoin }: { onJoin: (s: MediaStream, name: string) => void }) => {
    const stream = Object.assign(new EventTarget(), { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] });
    return <button onClick={() => onJoin(stream as unknown as MediaStream, 'Guest Bob')}>Join now</button>;
  },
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
  PeerConnection: vi.fn().mockImplementation((opts) => {
    lastPeerOpts = opts;
    return {
      start: vi.fn(),
      close: vi.fn(),
      setLocalStream: vi.fn(),
      setLocalStreamAfterFirstOffer: vi.fn(),
      addTrack: vi.fn(),
      removeTrack: vi.fn(),
      createControlChannel: vi.fn(),
      addTransceiver: vi.fn(),
      restartIce: vi.fn(),
      connectionState: 'connected',
      rawConnection: null,
      setPeerCount: vi.fn(),
      whenConnected: vi.fn().mockResolvedValue(undefined),
      createRecordingChannel: vi.fn().mockReturnValue({
        readyState: 'open',
        addEventListener: vi.fn(),
        send: vi.fn(),
        close: vi.fn(),
      }),
      createRecordingAudioChannel: vi.fn().mockReturnValue(undefined),
    };
  }),
}));

vi.mock('@/lib/recorder', async () => {
  const actual = await vi.importActual<typeof import('@/lib/recorder')>('@/lib/recorder');
  return { ...actual, pickRecordingMime: vi.fn().mockReturnValue('video/mp4') };
});

vi.mock('@/lib/backup-recorder', async () => {
  return {
    BackupRecorder: vi.fn().mockImplementation(() => ({
      start: vi.fn(),
      stop: vi.fn().mockResolvedValue(new Blob(['backup-bytes'])),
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
      sender: {
        lastAckedIdx: 5,
        drain: vi.fn().mockResolvedValue(true),
        rebind: vi.fn(),
        hold: vi.fn(),
        giveUp: vi.fn(),
      },
    }),
    startScreenRecording: vi.fn().mockResolvedValue(undefined),
    endGuestRecording: vi.fn().mockImplementation(async () => {
      endGuestRecordingCalled = true;
      return {
        drained: true,
        backup: new Blob(['backup-bytes']),
      };
    }),
  };
});

function emitSignal(type: string, payload: any) {
  for (const handler of signalHandlers[type] ?? []) {
    handler(payload);
  }
}

const HOST = { peerId: 'p-host', ordinal: 1, role: 'host', displayName: 'Host' };

/** A guest in a take the host started: joined, told its role, and recording. */
async function recordingGuest(peers = [HOST]) {
  const { result } = renderHook(() => useRoom('xyz-test-room'));
  const fakeAudio = { id: 'a1', kind: 'audio', enabled: true, stop: vi.fn() } as unknown as MediaStreamTrack;
  const fakeVideo = { id: 'v1', kind: 'video', enabled: true, stop: vi.fn() } as unknown as MediaStreamTrack;
  const fakeStream = Object.assign(new EventTarget(), {
    getTracks: () => [fakeAudio, fakeVideo],
    getAudioTracks: () => [fakeAudio],
    getVideoTracks: () => [fakeVideo],
  }) as unknown as MediaStream;

  await act(async () => {
    await result.current.join(fakeStream, 'Guest Bob');
  });
  act(() => {
    emitSignal('role-assigned', {
      type: 'role-assigned',
      role: 'guest',
      peerId: 'p-guest',
      ordinal: 2,
      peers,
      recording: false,
    });
  });
  await act(async () => {
    emitSignal('recording-started', {
      type: 'recording-started',
      from: 'host',
      recordingId: 'rec-host-5',
      kind: 'camera',
      filename: 'host_rec-host-5.mp4',
    });
  });
  expect(result.current.state.phase).toBe('recording');
  return result;
}

describe('guest fatal close hold and stop-and-save action', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    onFatalCloseCallback = null;
    endGuestRecordingCalled = false;
    lastPeerOpts = null;
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('provides working Stop and save my recording action for guest on fatal close hold', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));

    const fakeAudio = { id: 'a1', kind: 'audio', enabled: true } as unknown as MediaStreamTrack;
    const fakeVideo = { id: 'v1', kind: 'video', enabled: true } as unknown as MediaStreamTrack;
    const fakeStream = {
      getTracks: () => [fakeAudio, fakeVideo],
      getAudioTracks: () => [fakeAudio],
      getVideoTracks: () => [fakeVideo],
    } as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Guest Bob');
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
        recordingId: 'rec-host-1',
        kind: 'camera',
        filename: 'host_rec-host-1.mp4',
      });
    });

    expect(result.current.state.phase).toBe('recording');

    // Signalling closes with a fatal code (e.g. 4001 or 4006) during the take
    act(() => {
      onFatalCloseCallback?.(4001, 'room_full');
    });

    // Phase stays in recording (fatal-close hold)
    expect(result.current.state.phase).toBe('recording');
    // Banner copy must match what the button does
    expect(result.current.state.recordingError).toBe(
      'The connection to the room ended. Press Stop and save my recording to keep this recording.'
    );
    expect(result.current.state.recordingReason).toBe('disconnected');

    // Call endRecording (as triggered by the "Stop and save my recording" button)
    await act(async () => {
      await result.current.endRecording();
    });

    // Must not be a no-op: finalizes the local recording and backup
    expect(endGuestRecordingCalled).toBe(true);
    expect(result.current.state.phase).toBe('done');
    // Removal that must fail this test: clearing, in the guest's part of endTake, what asks to keep the take.
    expect(result.current.state.recordingError).toBeNull();
    expect(result.current.state.backupBlobUrl).toBeTruthy();
  });

  it('renders Stop and save my recording button on CallStage for guest on fatal close hold', () => {
    const onEnd = vi.fn();
    render(
      <CallStage
        hostName={null}
        role="guest"
        phase="recording"
        localStream={null}
        remoteStream={null}
        remotePeers={[]}
        remoteScreenStream={null}
        localScreenStream={null}
        localName="Guest"
        screenSharing={false}
        canRecord={false}
        roomRecording={true}
        recordBlocked={false}
        messages={[]}
        screenShareSupported={true}
        backupUrl={null}
        wavBackupUrl={null}
        recordingError="The connection to the room ended. Press Stop and save my recording to keep this recording."
        recordingReason="disconnected"
        recordingWho={null}
        recordUnavailableReason={null}
        syncReportUrl={null}
        onToggleMic={vi.fn()}
        onToggleCam={vi.fn()}
        onRecord={vi.fn()}
        onEnd={onEnd}
        onLeave={vi.fn()}
        onSendChat={vi.fn()}
        slug="test-slug"
        onMark={vi.fn()}
        markerCount={0}
        chaptersUrl={null}
        summary={null}
        takes={[]}
        onNewTake={vi.fn()}
        onDiscardTake={vi.fn()}
        onOpenMediaBoard={() => null}
        onToggleScreen={vi.fn()}
        capabilities={{}}
      />
    );

    expect(screen.getByText('You were disconnected from the room')).toBeInTheDocument();
    expect(screen.getByText('Save your recording now. Keep this tab open: your copy is only here.')).toBeInTheDocument();

    // The same step in the notice and in the bar.
    screen.getByRole('button', { name: 'Save my recording' }).click();
    expect(onEnd).toHaveBeenCalledTimes(1);
    screen.getByRole('button', { name: 'Stop and save my recording' }).click();
    expect(onEnd).toHaveBeenCalledTimes(2);
  });
});

describe('a guest the host removes during a take', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    onFatalCloseCallback = null;
    endGuestRecordingCalled = false;
    lastPeerOpts = null;
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('keeps the call screen, is told the host did it, and can still stop and save', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));

    const fakeAudio = { id: 'a1', kind: 'audio', enabled: true } as unknown as MediaStreamTrack;
    const fakeVideo = { id: 'v1', kind: 'video', enabled: true } as unknown as MediaStreamTrack;
    const fakeStream = Object.assign(new EventTarget(), {
      getTracks: () => [fakeAudio, fakeVideo],
      getAudioTracks: () => [fakeAudio],
      getVideoTracks: () => [fakeVideo],
    }) as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Guest Bob');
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
        recordingId: 'rec-host-2',
        kind: 'camera',
        filename: 'host_rec-host-2.mp4',
      });
    });
    expect(result.current.state.phase).toBe('recording');

    act(() => {
      onFatalCloseCallback?.(4007, 'removed');
    });

    // Held: the Stop and save button is the only thing that ends this capture.
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.recordingError).toBe(
      'The host removed you from this call. Press Stop and save my recording to keep this recording.'
    );
    expect(result.current.state.recordingReason).toBe('removed');

    await act(async () => {
      await result.current.endRecording();
    });
    expect(endGuestRecordingCalled).toBe(true);
    // Saved, so the removed screen follows, and it lets go of camera and mic.
    expect(result.current.state.phase).toBe('removed');
    expect(vi.mocked(MediaManager).mock.results[0]!.value.stop).toHaveBeenCalled();
    expect(result.current.state.backupBlobUrl).toBeTruthy();
  });

  // The save that Leave makes takes back what was said of the removal.
  it('who presses Leave call is not sent back into the call by the page after it', async () => {
    vi.mocked(BackupRecorder).mockImplementationOnce(
      () =>
        ({
          start: vi.fn(),
          stop: vi.fn().mockResolvedValue(new Blob(['backup-bytes'])),
          markFinalized: vi.fn(),
          wholeOnDisk: true,
        }) as never
    );
    vi.mocked(endGuestRecording).mockResolvedValueOnce({ drained: false, backup: new Blob(['backup-bytes']) } as never);
    render(<RoomView slug="xyz-test-room" />);
    const join = await screen.findByRole('button', { name: 'Join now' });
    await act(async () => void fireEvent.click(join));
    act(() => {
      emitSignal('role-assigned', {
        type: 'role-assigned',
        role: 'guest',
        peerId: 'p-guest',
        ordinal: 2,
        peers: [HOST],
        recording: false,
      });
    });
    await act(async () => {
      emitSignal('recording-started', {
        type: 'recording-started',
        from: 'host',
        recordingId: 'rec-host-6',
        kind: 'camera',
        filename: 'host_rec-host-6.mp4',
      });
    });
    act(() => onFatalCloseCallback?.(4007, 'removed'));
    expect(screen.getByText('The host removed you from this call')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Leave call' }));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Leave' })));
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      'Part of your recording may not have reached Host'
    );
    expect(screen.getByText('Your recording is in this browser. Download it now.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rejoin' })).toBeNull();
  });

  it('is not ended a second time when the room closes on them again while it saves', async () => {
    const { result } = renderHook(() => useRoom('xyz-test-room'));

    const fakeAudio = { id: 'a1', kind: 'audio', enabled: true } as unknown as MediaStreamTrack;
    const fakeVideo = { id: 'v1', kind: 'video', enabled: true } as unknown as MediaStreamTrack;
    const fakeStream = Object.assign(new EventTarget(), {
      getTracks: () => [fakeAudio, fakeVideo],
      getAudioTracks: () => [fakeAudio],
      getVideoTracks: () => [fakeVideo],
    }) as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Guest Bob');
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
        recordingId: 'rec-host-4',
        kind: 'camera',
        filename: 'host_rec-host-4.mp4',
      });
    });
    act(() => {
      onFatalCloseCallback?.(4007, 'removed');
    });

    // Stop and save, with the tail still on its way out.
    let finish!: (r: { drained: boolean; backup: Blob }) => void;
    vi.mocked(endGuestRecording).mockImplementationOnce(() => new Promise((r) => (finish = r)));
    let saved!: Promise<void>;
    act(() => {
      saved = result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('finalizing');

    // A terminal close can also arrive while the save runs. It must not end
    // the capture a second time.
    await act(async () => {
      onFatalCloseCallback?.(4007, 'removed');
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(vi.mocked(endGuestRecording)).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish({ drained: true, backup: new Blob(['backup-bytes']) });
      await saved;
    });
    expect(result.current.state.phase).toBe('removed');
    expect(result.current.state.backupBlobUrl).toBeTruthy();
  });

  it('clears remote peers, stream, and screens when removed mid-take', async () => {
    const result = await recordingGuest();
    const remoteCam = Object.assign(new EventTarget(), { id: 'cam-host' }) as unknown as MediaStream;
    const remoteScr = Object.assign(new EventTarget(), { id: 'scr-host' }) as unknown as MediaStream;
    act(() => {
      lastPeerOpts.onRemoteStream(remoteCam);
      lastPeerOpts.onRemoteScreen(remoteScr);
    });
    expect(result.current.state.remotePeers).toHaveLength(1);
    expect(result.current.state.remoteStream).toBe(remoteCam);
    expect(result.current.state.remoteScreens).toHaveLength(1);
    expect(result.current.state.remoteScreenStream).toBe(remoteScr);

    act(() => {
      onFatalCloseCallback?.(4007, 'removed');
    });

    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.remotePeers).toEqual([]);
    expect(result.current.state.remoteStream).toBeNull();
    expect(result.current.state.remoteScreens).toEqual([]);
    expect(result.current.state.remoteScreenStream).toBeNull();
  });

  it('closes every connection at once, and goes on capturing until Stop and save', async () => {
    const result = await recordingGuest([HOST, { peerId: 'p-ann', ordinal: 3, role: 'guest', displayName: 'Ann' }]);
    const connections = vi.mocked(PeerConnection).mock.results.map((r) => r.value);
    expect(connections).toHaveLength(2);
    for (const c of connections) expect(c.close).not.toHaveBeenCalled();

    act(() => {
      onFatalCloseCallback?.(4007, 'removed');
    });
    for (const c of connections) expect(c.close).toHaveBeenCalled();

    const media = vi.mocked(MediaManager).mock.results[0]!.value;
    const recorder = vi.mocked(startGuestRecording).mock.results[0]!.value.guestRecorder!;
    expect(result.current.state.phase).toBe('recording');
    expect(endGuestRecordingCalled).toBe(false);
    expect(recorder.stopAndFlush).not.toHaveBeenCalled();
    expect(vi.mocked(BackupRecorder).mock.results[0]!.value.stop).not.toHaveBeenCalled();
    expect(media.stop).not.toHaveBeenCalled();
    const tracks = result.current.state.localStream!.getTracks();
    expect(tracks).toHaveLength(2);
    for (const track of tracks) expect(track.stop).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.endRecording();
    });
    expect(result.current.state.phase).toBe('removed');
    expect(result.current.state.backupBlobUrl).toBeTruthy();
    expect(media.stop).toHaveBeenCalled();
  });

  it('marks a chat line written after the removal as delivered to nobody', async () => {
    const result = await recordingGuest();
    act(() => {
      onFatalCloseCallback?.(4007, 'removed');
    });
    act(() => {
      result.current.sendChat('hello');
    });
    expect(result.current.state.messages).toHaveLength(1);
    expect(result.current.state.messages[0]).toMatchObject({ text: 'hello', self: true, notDeliveredTo: [] });
  });

  it('takes the countdown of the next take down at the removal', async () => {
    const result = await recordingGuest();
    act(() => {
      emitSignal('peer-left', { type: 'peer-left', role: 'host', reason: 'disconnect', peerId: 'p-host', recordingEnded: true });
      emitSignal('recording-countdown', { type: 'recording-countdown', seconds: 3 });
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.countdownEndsAt).not.toBeNull();

    act(() => {
      onFatalCloseCallback?.(4007, 'removed');
    });
    expect(result.current.state.countdownEndsAt).toBeNull();
  });

  it('shows the removed screen with the error when its save fails', async () => {
    const screenTrack = Object.assign(new EventTarget(), { id: 'scr1', kind: 'video', enabled: true, stop: vi.fn() });
    const screenStream = Object.assign(new EventTarget(), {
      id: 'screen-stream',
      getTracks: () => [screenTrack],
      getVideoTracks: () => [screenTrack],
      getAudioTracks: () => [],
    }) as unknown as MediaStream;
    const origMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getDisplayMedia: vi.fn().mockResolvedValue(screenStream) },
      configurable: true,
    });
    try {
      const { result } = renderHook(() => useRoom('xyz-test-room'));
      const fakeAudio = { id: 'a1', kind: 'audio', enabled: true } as unknown as MediaStreamTrack;
      const fakeVideo = { id: 'v1', kind: 'video', enabled: true } as unknown as MediaStreamTrack;
      const fakeStream = Object.assign(new EventTarget(), {
        getTracks: () => [fakeAudio, fakeVideo],
        getAudioTracks: () => [fakeAudio],
        getVideoTracks: () => [fakeVideo],
      }) as unknown as MediaStream;

      await act(async () => {
        await result.current.join(fakeStream, 'Guest Bob');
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
        await result.current.toggleScreenShare();
      });
      expect(result.current.state.screenSharing).toBe(true);

      await act(async () => {
        emitSignal('recording-started', {
          type: 'recording-started',
          from: 'host',
          recordingId: 'rec-host-5',
          kind: 'camera',
          filename: 'host_rec-host-5.mp4',
        });
      });
      expect(result.current.state.phase).toBe('recording');

      act(() => {
        onFatalCloseCallback?.(4007, 'removed');
      });
      vi.mocked(endGuestRecording).mockRejectedValueOnce(new Error('disk full'));
      await act(async () => {
        await result.current.endRecording();
      });

      expect(result.current.state.phase).toBe('removed');
      expect(result.current.state.recordingError).toBe('Sending your recording didn’t finish (disk full).');
      expect(result.current.state.recordingReason).toBe('send-failed');
      expect(vi.mocked(MediaManager).mock.results[0]!.value.stop).toHaveBeenCalled();
      expect(result.current.state.screenSharing).toBe(false);
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: origMediaDevices,
        configurable: true,
      });
    }
  });

  it('stops keeping anything for the host at the removal, on every stream of its take', async () => {
    const gaveUp = () => ({ giveUp: vi.fn() });
    const senders = { sender: gaveUp(), wavSender: gaveUp(), screenSender: gaveUp() };
    vi.mocked(startGuestRecording).mockReturnValueOnce({ recordingId: 'rec-test-2', ...senders } as never);
    await recordingGuest();
    for (const s of Object.values(senders)) expect(s.giveUp).not.toHaveBeenCalled();

    act(() => {
      onFatalCloseCallback?.(4007, 'removed');
    });
    for (const s of Object.values(senders)) expect(s.giveUp).toHaveBeenCalledTimes(1);
  });

  // The host pressed End & save and then removed this guest, whose page was
  // still saving. The removal arrives after the save began, so the streams are
  // given up under the save and the removal is read when the save ends.
  it('removed while the save the host asked for is running: its streams give up and the removed screen follows', async () => {
    const gaveUp = () => ({ giveUp: vi.fn() });
    const senders = { sender: gaveUp(), wavSender: gaveUp(), screenSender: gaveUp() };
    vi.mocked(startGuestRecording).mockReturnValueOnce({ recordingId: 'rec-test-4', ...senders } as never);
    const result = await recordingGuest();

    let finish!: (r: { drained: boolean; backup: Blob }) => void;
    vi.mocked(endGuestRecording).mockImplementationOnce(() => new Promise((r) => (finish = r)));
    await act(async () => {
      emitSignal('recording-stop', { type: 'recording-stop', from: 'host', recordingId: 'rec-host-5' });
    });
    expect(result.current.state.phase).toBe('finalizing');
    for (const s of Object.values(senders)) expect(s.giveUp).not.toHaveBeenCalled();

    act(() => {
      onFatalCloseCallback?.(4007, 'removed');
    });
    // Still the one save: the removal neither ends the capture again nor waits.
    expect(result.current.state.phase).toBe('finalizing');
    expect(vi.mocked(endGuestRecording)).toHaveBeenCalledTimes(1);
    for (const s of Object.values(senders)) expect(s.giveUp).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish({ drained: false, backup: new Blob(['backup-bytes']) });
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(result.current.state.phase).toBe('removed');
    expect(result.current.state.backupBlobUrl).toBeTruthy();
    expect(vi.mocked(MediaManager).mock.results[0]!.value.stop).toHaveBeenCalled();
  });
});

describe('a guest the host removes while their capture is still starting', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    onFatalCloseCallback = null;
    endGuestRecordingCalled = false;
    lastPeerOpts = null;
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('ends the capture, lets go of camera and mic, and shows the removed screen', async () => {
    // The connection to the host never comes up, so the capture never reaches 'recording'.
    vi.mocked(PeerConnection).mockImplementationOnce(
      () =>
        ({
          start: vi.fn(),
          close: vi.fn(),
          setLocalStream: vi.fn(),
          setLocalStreamAfterFirstOffer: vi.fn(),
          createControlChannel: vi.fn(),
          addTransceiver: vi.fn(),
          restartIce: vi.fn(),
          connectionState: 'connecting',
          rawConnection: null,
          setPeerCount: vi.fn(),
          whenConnected: vi.fn(() => new Promise(() => {})),
        }) as never
    );
    const { result } = renderHook(() => useRoom('xyz-test-room'));

    const fakeAudio = { id: 'a1', kind: 'audio', enabled: true } as unknown as MediaStreamTrack;
    const fakeVideo = { id: 'v1', kind: 'video', enabled: true } as unknown as MediaStreamTrack;
    const fakeStream = Object.assign(new EventTarget(), {
      getTracks: () => [fakeAudio, fakeVideo],
      getAudioTracks: () => [fakeAudio],
      getVideoTracks: () => [fakeVideo],
    }) as unknown as MediaStream;

    await act(async () => {
      await result.current.join(fakeStream, 'Guest Bob');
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
        recordingId: 'rec-host-3',
        kind: 'camera',
        filename: 'host_rec-host-3.mp4',
      });
      await new Promise((r) => setTimeout(r, 50));
    });
    // Captured into this browser's backup already, with no call screen to stop it from.
    expect(vi.mocked(BackupRecorder).mock.results[0]!.value.start).toHaveBeenCalled();
    expect(result.current.state.phase).not.toBe('recording');

    await act(async () => {
      onFatalCloseCallback?.(4007, 'removed');
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(endGuestRecordingCalled).toBe(true);
    expect(result.current.state.phase).toBe('removed');
    expect(vi.mocked(MediaManager).mock.results[0]!.value.stop).toHaveBeenCalled();
  });
});

describe('a guest the room closes on for good during a take', () => {
  beforeEach(() => {
    signalHandlers = {};
    signalSent = [];
    onFatalCloseCallback = null;
    endGuestRecordingCalled = false;
    lastPeerOpts = null;
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // The host's stop cannot reach a closed tab, and the call screen draws the
  // backup links only once this flag is false.
  it.each([
    ['another tab took its place', 4006],
    ['the room refused it', 4001],
    ['the host removed it', 4007],
  ])('stops saying the room is recording once %s (%i)', async (_, code) => {
    const result = await recordingGuest();
    expect(result.current.state.peerRecording).toBe(true);

    act(() => {
      onFatalCloseCallback?.(code, '');
    });
    // Held: this tab's own capture is still running, and its phase says so.
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.peerRecording).toBe(false);

    await act(async () => {
      await result.current.endRecording();
    });
    expect(result.current.state.peerRecording).toBe(false);
    expect(result.current.state.backupBlobUrl).toBeTruthy();
  });

  // A room that expired closes every socket and leaves the connections between
  // the pages up, so what is queued can still reach the host.
  it('keeps its streams to the host when the close is not a removal', async () => {
    const sender = { giveUp: vi.fn() };
    vi.mocked(startGuestRecording).mockReturnValueOnce({ recordingId: 'rec-test-3', sender } as never);
    const result = await recordingGuest();

    act(() => {
      onFatalCloseCallback?.(4003, '');
    });
    expect(result.current.state.phase).toBe('recording');
    expect(result.current.state.remotePeers).toHaveLength(1);
    expect(sender.giveUp).not.toHaveBeenCalled();
    expect(vi.mocked(PeerConnection).mock.results[0]!.value.close).not.toHaveBeenCalled();
  });
});
