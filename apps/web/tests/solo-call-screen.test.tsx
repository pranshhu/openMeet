import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RoomView } from '@/components/RoomView';
import { takeEntry } from './helpers/call-stage';
import { WaitingRoom } from '@/components/WaitingRoom';
import { axe } from './helpers/axe';

/**
 * The screens of a host with nobody else in the room. The hook is replaced by
 * a fixed state, as in room-view-screens.test.tsx.
 */

let state: Record<string, unknown>;
let hook: Record<string, unknown>;

vi.mock('@/hooks/useRoom', () => ({
  useRoom: () => ({ state, join: vi.fn(), leave: vi.fn(), setMic: vi.fn(), setCam: vi.fn(), ...hook }),
}));

/** What recordCapability reads to call a browser able to record and to save to a folder. */
function canRecord() {
  vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
  vi.stubGlobal('showDirectoryPicker', () => {});
}

beforeEach(() => {
  hook = {};
  state = {
    phase: 'waiting',
    role: 'host',
    companion: false,
    localStream: null,
    localName: 'Ana',
    remoteStream: null,
    remotePeers: [],
    remoteScreenStream: null,
    localScreenStream: null,
    screenSharing: false,
    peerRecording: false,
    capabilities: {},
    finalizingGuests: [],
    messages: [],
    markers: [],
    takes: [],
    summary: null,
    recordingError: null,
    connectionWarning: null,
    links: {},
    countdownEndsAt: null,
    syncReportUrl: null,
    chaptersUrl: null,
    backupBlobUrl: null,
    wavBackupBlobUrl: null,
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('WaitingRoom: continue alone', () => {
  it('is a 44 px button that asks to go on', () => {
    const onContinueAlone = vi.fn();
    render(
      <WaitingRoom role="host" localStream={null} localName="Ana" onLeave={vi.fn()} onContinueAlone={onContinueAlone} />
    );
    const button = screen.getByRole('button', { name: 'Continue alone' });
    expect(button.className).toMatch(/\bmin-h-11\b/);
    fireEvent.click(button);
    expect(onContinueAlone).toHaveBeenCalledTimes(1);
  });

  it('is absent when the page gives no way on', () => {
    render(<WaitingRoom role="host" localStream={null} localName="Ana" onLeave={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Continue alone' })).toBeNull();
  });
});

describe('a host who can record, with nobody else in the room', () => {
  it('goes on from the waiting room to the call screen, where Record and the invite link are', () => {
    canRecord();
    hook.recordWithCountdown = vi.fn();
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Waiting for others to join' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Continue alone' }));

    expect(screen.queryByRole('heading', { name: 'Waiting for others to join' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy invite link' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    expect(hook.recordWithCountdown).toHaveBeenCalledTimes(1);
  });

  it('stays on the call screen while someone connects and after everyone has left', async () => {
    canRecord();
    const { container, rerender } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue alone' }));

    for (const phase of ['connecting', 'peer-left', 'waiting']) {
      state = { ...state, phase };
      rerender(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByRole('button', { name: 'Start recording' })).toBeInTheDocument();
      expect(screen.queryByText('Connecting to abc-defg-hij…')).toBeNull();
      expect(screen.queryByText('Everyone else left')).toBeNull();
      expect(screen.queryByText('Waiting for others to join')).toBeNull();
      expect(await axe(container)).toHaveNoViolations();
    }
  });

  it('is offered the way on again when everyone else has left', () => {
    canRecord();
    Object.assign(state, { phase: 'peer-left' });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Everyone else left' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Continue alone' }));
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeInTheDocument();
  });

  // The waiting room never showed this notice; the call screen does, whoever
  // else is in the room.
  it('is shown the interrupted take of this room once on the call screen', () => {
    canRecord();
    hook.saveRecordingFromCall = vi.fn();
    Object.assign(state, { resumeOffer: { take: 1, canResume: false } });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByText(/Recording was interrupted/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Continue alone' }));
    expect(
      screen.getByText('This browser still has Take 1. Record is off until you choose.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume recording' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save what was recorded' }));
    expect(hook.saveRecordingFromCall).toHaveBeenCalledTimes(1);
  });

  const cases: { who: string; extra: Record<string, unknown>; able: boolean }[] = [
    { who: 'a guest', extra: { role: 'guest' }, able: true },
    { who: 'a host on a present-only device', extra: { companion: true }, able: true },
    { who: 'a host whose browser cannot record', extra: {}, able: false },
  ];
  it.each(cases)('keeps the waiting room as it is for $who', ({ extra, able }) => {
    if (able) canRecord();
    Object.assign(state, extra);
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByRole('button', { name: 'Continue alone' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Leave' })).toBeInTheDocument();
  });
});

describe('another take with nobody else in the room', () => {
  const summary = {
    files: { host: 'host_1.mp4' },
    fileList: [{ name: 'host_1.mp4', kind: 'video' as const }],
    audioMasters: { host: null },
    screenFiles: [],
    alignment: '',
    backupNote: '',
    integrity: { ok: true, text: 'Every file is complete.' },
    warnings: [],
    lost: [],
    markers: [],
    commands: [],
  };
  const done = {
    phase: 'done',
    summary,
    takes: [takeEntry({ take: 1 })],
  };

  it('starts it from the panel and keeps the call screen up while it counts', () => {
    canRecord();
    hook.newTake = vi.fn();
    hook.recordWithCountdown = vi.fn();
    Object.assign(state, done);
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);

    fireEvent.click(screen.getByRole('button', { name: 'Record another take' }));
    expect(hook.newTake).toHaveBeenCalledTimes(1);
    expect(hook.recordWithCountdown).toHaveBeenCalledTimes(1);

    // What newTake does to the phase when nobody else is in the room.
    state = { ...state, phase: 'waiting', summary: null };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByText('Waiting for others to join')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeInTheDocument();
  });

  it('still shows a host who had guests the waiting room once they have all left', () => {
    canRecord();
    hook.newTake = vi.fn();
    hook.recordWithCountdown = vi.fn();
    Object.assign(state, done, {
      // The tile listens on the stream it is given, so it has to be a target.
      remoteStream: Object.assign(new EventTarget(), {
        getTracks: () => [],
        getVideoTracks: () => [],
        getAudioTracks: () => [],
      }) as unknown as MediaStream,
      remotePeers: [{ peerId: 'p-bob', name: 'Bob', stream: null, role: 'guest' }],
    });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: 'Record another take' }));

    state = { ...state, phase: 'peer-left', summary: null, remoteStream: null, remotePeers: [] };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Everyone else left' })).toBeInTheDocument();
  });
});
