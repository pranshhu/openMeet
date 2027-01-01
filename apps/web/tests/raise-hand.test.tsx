import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { PresenceBadge } from '@/components/PresenceBadge';
import { RoomView } from '@/components/RoomView';
import { axe } from './helpers/axe';
import { moreKey, moreRow, pressMore } from './helpers/call-stage';

// RoomView is drawn from a fixed state, as in room-view-screens.test.tsx.
let state: Record<string, unknown>;
let hook: Record<string, unknown>;

vi.mock('@/hooks/useRoom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useRoom')>()),
  useRoom: () => ({ state, join: vi.fn(), leave: vi.fn(), setMic: vi.fn(), setCam: vi.fn(), ...hook }),
}));

// EventTargets, because a tile listens on the stream it is given.
const bob = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
const carol = Object.assign(new EventTarget(), { id: 'stream-carol' }) as unknown as MediaStream;
const on = { micOn: true, camOn: true, screenSharing: false };

const props = {
  role: 'guest' as const,
  phase: 'in-call' as const,
  localStream: null,
  remoteStream: bob,
  remotePeers: [
    { peerId: 'p-bob', name: 'Bob', stream: bob, presence: on },
    { peerId: 'p-carol', name: 'Carol', stream: carol, presence: on },
  ],
  remoteScreenStream: null,
  localScreenStream: null,
  localName: 'Alice',
  hostName: null,
  screenSharing: false,
  canRecord: false,
  roomRecording: false,
  recordBlocked: false,
  messages: [],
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

/** The tile whose name tag reads exactly `name`. */
const tileOf = (name: string) => screen.getByText(name).parentElement!;
const HAND = { name: 'Hand raised' };

describe('PresenceBadge: raised hand', () => {
  it('names a raised hand, and shows none while the hand is down', () => {
    const { rerender } = render(<PresenceBadge {...on} handRaised />);
    expect(screen.getByRole('img', HAND)).toBeInTheDocument();
    expect(screen.getByRole('img', HAND)).toHaveAttribute('title', 'Hand raised');
    rerender(<PresenceBadge {...on} />);
    expect(screen.queryByRole('img', HAND)).toBeNull();
  });

  it('puts the hand first among the marks', () => {
    render(<PresenceBadge camOn={false} screenSharing={false} handRaised />);
    expect(screen.getAllByRole('img')[0]).toHaveAccessibleName('Hand raised');
  });
});

describe('CallStage: raise hand', () => {
  it('raises the hand from the More menu, and lowers it from the same row, ticked meanwhile', async () => {
    const spy = vi.fn();
    const { container, rerender } = render(<CallStage {...props} onSetHandRaised={spy} />);
    const raise = moreRow('Raise hand');
    expect(raise.querySelector('svg path')).not.toBeNull();
    expect(raise).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(raise);
    expect(spy).toHaveBeenLastCalledWith(true);

    rerender(<CallStage {...props} handRaised onSetHandRaised={spy} />);
    const lower = moreRow('Raise hand');
    expect(lower).toHaveAttribute('aria-checked', 'true');
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(lower);
    expect(spy).toHaveBeenLastCalledWith(false);
  });

  it("marks the person's own tile while their hand is up", () => {
    const { rerender } = render(<CallStage {...props} />);
    expect(within(tileOf('Alice (you)')).queryByRole('img', HAND)).toBeNull();

    rerender(<CallStage {...props} handRaised />);
    expect(within(tileOf('Alice (you)')).getByRole('img', HAND)).toBeInTheDocument();
    // Nothing else is said about their own tile: no muted or camera mark.
    expect(within(tileOf('Alice (you)')).getAllByRole('img')).toHaveLength(1);
    expect(within(tileOf('Bob')).queryByRole('img', HAND)).toBeNull();
  });

  it("marks every other person's tile from their presence, and says who is waiting", () => {
    const raised = { ...on, handRaised: true };
    const { rerender } = render(
      <CallStage
        {...props}
        remotePeers={[
          { peerId: 'p-bob', name: 'Bob', stream: bob, presence: raised },
          { peerId: 'p-carol', name: 'Carol', stream: carol, presence: on },
        ]}
      />
    );
    expect(within(tileOf('Bob')).getByRole('img', HAND)).toBeInTheDocument();
    expect(within(tileOf('Carol')).queryByRole('img', HAND)).toBeNull();
    expect(within(tileOf('Alice (you)')).queryByRole('img', HAND)).toBeNull();
    const said = within(screen.getByTestId('status-bar')).getByText('Hand raised: Bob');
    expect(said.className).toMatch(/\bsr-only\b/);

    rerender(
      <CallStage
        {...props}
        remotePeers={[
          { peerId: 'p-bob', name: 'Bob', stream: bob, presence: raised },
          { peerId: 'p-carol', name: 'Carol', stream: carol, presence: raised },
        ]}
      />
    );
    expect(within(screen.getByTestId('status-bar')).getByText('Hand raised: Bob, Carol')).toBeInTheDocument();

    rerender(<CallStage {...props} />);
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent('Hand raised');
  });

  it('says a raiser with no name as a guest', () => {
    render(
      <CallStage
        {...props}
        remotePeers={[{ peerId: 'p-anon', name: null, stream: carol, presence: { ...on, handRaised: true } }]}
      />
    );
    expect(within(screen.getByTestId('status-bar')).getByText('Hand raised: A guest')).toBeInTheDocument();
  });

  // A producer and a present-only device have no tile. One that sends the flag
  // anyway must not be announced as waiting.
  it('reads out nobody who has no tile', () => {
    const raised = { ...on, handRaised: true };
    render(
      <CallStage
        {...props}
        remotePeers={[
          { peerId: 'p-bob', name: 'Bob', stream: bob, presence: on },
          { peerId: 'p-pat', name: 'Pat', stream: null, role: 'producer' as const, presence: raised },
          { peerId: 'p-dana', name: 'Dana', stream: null, role: 'guest' as const, companion: true, presence: raised },
        ]}
      />
    );
    expect(screen.getByTestId('status-bar')).not.toHaveTextContent('Hand raised');
    expect(screen.queryByRole('img', HAND)).toBeNull();
  });

  it('has no row for a producer or a present-only device, and one at every width for everyone else', () => {
    const row = () => screen.queryByRole('menuitemcheckbox', { name: 'Raise hand' });
    render(<CallStage {...props} role="producer" onSetHandRaised={vi.fn()} />);
    fireEvent.click(moreKey());
    expect(row()).toBeNull();
    cleanup();

    render(<CallStage {...props} companion onSetHandRaised={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^More/ })).toBeNull();
    cleanup();

    render(<CallStage {...props} />);
    fireEvent.click(moreKey());
    expect(row()).toBeNull();
    cleanup();

    for (const handRaised of [false, true]) {
      render(<CallStage {...props} handRaised={handRaised} onSetHandRaised={vi.fn()} />);
      expect(moreRow('Raise hand').closest('.hidden')).toBeNull();
      cleanup();
    }
  });

  // The first other person and the rest are drawn from two feeds.
  it('marks the tile of a second other person too', () => {
    render(
      <CallStage
        {...props}
        remotePeers={[
          { peerId: 'p-bob', name: 'Bob', stream: bob, presence: on },
          { peerId: 'p-carol', name: 'Carol', stream: carol, presence: { ...on, handRaised: true } },
        ]}
      />
    );
    expect(within(tileOf('Carol')).getByRole('img', HAND)).toBeInTheDocument();
    expect(within(tileOf('Bob')).queryByRole('img', HAND)).toBeNull();
  });

  it('offers the row and the reactions while a take records', () => {
    render(<CallStage {...props} phase="recording" onSetHandRaised={vi.fn()} onReact={vi.fn()} />);
    expect(moreRow('Raise hand')).toBeEnabled();
    expect(moreRow('Heart')).toBeEnabled();
  });
});

describe('RoomView: raise hand', () => {
  beforeEach(() => {
    hook = { setHandRaised: vi.fn() };
    state = {
      phase: 'in-call',
      role: 'guest',
      companion: false,
      localStream: null,
      localName: 'Ana',
      connectionWarning: null,
      links: {},
      syncReportUrl: null,
      chaptersUrl: null,
      backupBlobUrl: null,
      wavBackupBlobUrl: null,
      peerRecording: false,
      remoteStream: null,
      remotePeers: [],
      remoteScreenStream: null,
      localScreenStream: null,
      screenSharing: false,
      capabilities: {},
      finalizingGuests: [],
      messages: [],
      markers: [],
      takes: [],
      summary: null,
      recordingError: null,
      drained: true,
      sidecarFiles: null,
      handRaised: true,
    };
  });

  it('hands the call the hand and its switch', () => {
    render(<RoomView slug="abc-defg-hij" />);
    expect(within(tileOf('Ana (you)')).getByRole('img', HAND)).toBeInTheDocument();
    pressMore('Raise hand');
    expect(hook.setHandRaised).toHaveBeenCalledWith(false);
  });
});
