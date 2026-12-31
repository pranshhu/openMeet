import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RoomView } from '@/components/RoomView';

// As in tests/room-view-screens.test.tsx: the hook is replaced by a fixed state.
let state: Record<string, unknown>;
let hook: Record<string, unknown>;

vi.mock('@/hooks/useRoom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useRoom')>()),
  useRoom: () => ({ state, join: vi.fn(), leave: vi.fn(), setMic: vi.fn(), setCam: vi.fn(), ...hook }),
}));

beforeEach(() => {
  localStorage.clear();
  hook = {};
  state = {
    phase: 'done',
    role: 'guest',
    companion: false,
    localStream: null,
    localName: 'Gita',
    connectionWarning: null,
    links: {},
    syncReportUrl: null,
    chaptersUrl: null,
    backupBlobUrl: 'blob:backup',
    wavBackupBlobUrl: null,
    takes: [],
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
    summary: null,
    recordingError: null,
    incomingScript: null,
    backupUnsent: true,
    backupTransfers: [],
    lastTakeRecorded: true,
    recordedHere: true,
    sidecarFiles: null,
  };
});

describe('a take that the host confirmed', () => {
  it('reads so in the bar', () => {
    state = { ...state, backupUnsent: false };
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('button', { name: 'Your recording reached the host' })).toBeInTheDocument();
  });
});

describe('a take that did not all arrive and whose backup was not offered', () => {
  it('sends the guest to the download', () => {
    render(<RoomView slug="abc-defg-hij" />);
    expect(
      screen.getByRole('button', { name: 'Your recording may not have reached the host' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download my copy' })).toBeInTheDocument();
  });
});
