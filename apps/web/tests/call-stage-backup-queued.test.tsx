import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { guestFile } from './helpers/call-stage';

const baseProps = {
  role: 'guest' as const,
  phase: 'done' as const,
  localStream: null,
  remoteStream: null,
  remotePeers: [],
  remoteScreenStream: null,
  localScreenStream: null,
  localName: 'Gita',
  peerName: 'Hana',
  screenSharing: false,
  canRecord: false,
  roomRecording: false,
  recordBlocked: false,
  messages: [],
  peerPresence: null,
  screenShareSupported: true,
  backupUrl: 'blob:backup',
  wavBackupUrl: null,
  syncReportUrl: null,
  recordingError: null,
  recordingReason: null,
  recordingWho: null,
  recordUnavailableReason: null,
  onToggleMic: vi.fn(),
  onToggleCam: vi.fn(),
  onRecord: vi.fn(),
  onEnd: vi.fn(),
  onLeave: vi.fn(),
  onSendChat: vi.fn(),
  slug: 'abc-defg-hij',
  onMark: vi.fn(),
  markerCount: 0,
  chaptersUrl: null,
  summary: null,
  takes: [],
  onNewTake: vi.fn(),
  onDiscardTake: vi.fn(),
  onOpenMediaBoard: vi.fn(() => null),
  onToggleScreen: vi.fn(),
  capabilities: {},
};

const QUEUED = 'Your backup of this take holds all of it and was offered to the host.';

describe('CallStage: a take whose backup was offered to the host', () => {
  it('tells the guest the backup holds all of it, and keeps the download', () => {
    render(<CallStage {...baseProps} drained={false} backupQueued />);
    expect(screen.getByText(QUEUED)).toBeInTheDocument();
    expect(screen.queryByText(/may not have reached the host/)).toBeNull();
    expect(screen.queryByText(/Sent to the host\./)).toBeNull();
    expect(screen.getByRole('link', { name: 'Download your backup' })).toBeInTheDocument();
  });

  // A rejoin reloads the page, which loses a backup that is only in the tab.
  it.each([
    ['its camera backup', { backupUrl: 'blob:backup' }],
    ['its WAV backup alone', { backupUrl: null, wavBackupUrl: 'blob:wav' }],
    ['a shared screen alone', { backupUrl: null, lastTakeBackups: [guestFile()] }],
  ])('sends the guest to the download when nothing was offered and this tab has %s', (_what, props) => {
    render(<CallStage {...baseProps} drained={false} {...props} />);
    expect(screen.queryByText(QUEUED)).toBeNull();
    expect(
      screen.getByText('Some of your recording may not have reached the host — download your backup.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/rejoin/)).toBeNull();
  });

  it('names no download when this tab has none of the last take', () => {
    render(<CallStage {...baseProps} drained={false} backupUrl={null} earlierTakeBackups={[guestFile()]} />);
    expect(screen.getByText('Some of your recording may not have reached the host.')).toBeInTheDocument();
  });

  it('says a take that all arrived was sent, whatever the flag', () => {
    render(<CallStage {...baseProps} drained backupQueued />);
    expect(screen.getByText(/Sent to the host\./)).toBeInTheDocument();
    expect(screen.queryByText(QUEUED)).toBeNull();
  });
});
