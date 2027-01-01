import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { axe } from './helpers/axe';
import { bobPeer, moreKey, moreRow, pressMore } from './helpers/call-stage';

// The starting props of tests/helpers/call-stage.ts: a host in a call, nothing recording.
const baseProps = {
  role: 'host' as const,
  phase: 'in-call' as const,
  localStream: null,
  remoteStream: null,
  remotePeers: [],
  remoteScreenStream: null,
  localScreenStream: null,
  localName: 'Alice',
  hostName: null,
  peerName: 'Bob',
  screenSharing: false,
  canRecord: true,
  roomRecording: false,
  recordBlocked: false,
  messages: [],
  peerPresence: null,
  screenShareSupported: true,
  backupUrl: null,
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

const guest = { ...baseProps, role: 'guest' as const, canRecord: false };
const announced = 'The host sent a script. Use it or ignore it in the teleprompter.';
const offer = () => screen.queryByRole('group', { name: 'Script from the host' });

beforeEach(() => localStorage.clear());

describe('CallStage: a script from the host', () => {
  it('puts a 1 on the More key and announces the script while the offer is out of sight', async () => {
    const { container, rerender } = render(<CallStage {...guest} incomingScript="Welcome to the show" />);
    expect(within(screen.getByRole('button', { name: 'More, 1 script waiting' })).getByTestId('badge')).toHaveTextContent('1');
    expect(screen.getByTestId('status-bar')).toHaveTextContent(announced);
    expect(moreRow('Teleprompter')).toHaveAccessibleDescription('The host sent a script');
    expect(await axe(container)).toHaveNoViolations();

    // Opened: the offer is in sight, so the 1 goes.
    pressMore('Teleprompter');
    expect(offer()).toBeInTheDocument();
    expect(screen.queryByTestId('badge')).toBeNull();

    // Answered: nothing is left of it.
    rerender(<CallStage {...guest} />);
    expect(offer()).toBeNull();
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent('The host sent a script');
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByTestId('badge')).toBeNull();
  });

  it('offers it inside the teleprompter and reports the answer', () => {
    const onDismissScript = vi.fn();
    render(<CallStage {...guest} incomingScript="Welcome to the show" onDismissScript={onDismissScript} />);
    pressMore('Teleprompter');
    fireEvent.click(within(offer()!).getByRole('button', { name: 'Use it' }));
    expect(onDismissScript).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Script')).toHaveValue('Welcome to the show');
  });

  it('gives the host, and only the host, a way to send the script', () => {
    const onSendScript = vi.fn(() => true);
    const { unmount } = render(<CallStage {...baseProps} remotePeers={[bobPeer]} onSendScript={onSendScript} />);
    pressMore('Teleprompter');
    fireEvent.change(screen.getByPlaceholderText(/paste your script/i), {
      target: { value: 'Intro, then the news' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send to guests' }));
    expect(onSendScript).toHaveBeenCalledWith('Intro, then the news');
    unmount();

    render(<CallStage {...guest} onSendScript={onSendScript} />);
    pressMore('Teleprompter');
    expect(screen.getByPlaceholderText(/paste your script/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send to guests' })).toBeNull();
  });

  it('says nothing on a present-only device, which has no teleprompter', () => {
    render(<CallStage {...guest} companion incomingScript="Welcome to the show" />);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent('The host sent a script');
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull();
    fireEvent.keyDown(document.body, { key: 't' });
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('offers a producer the script and gives them no way to send one', () => {
    const onSendScript = vi.fn(() => true);
    render(
      <CallStage {...guest} role="producer" incomingScript="Welcome to the show" onSendScript={onSendScript} />
    );
    expect(within(moreKey()).getByTestId('badge')).toHaveTextContent('1');
    expect(screen.getByTestId('status-bar')).toHaveTextContent(announced);

    pressMore('Teleprompter');
    expect(offer()).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/paste your script/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send to guests' })).toBeNull();
  });
});
