import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { ReactionBadge } from '@/components/ReactionBadge';
import { ReactionMenu } from '@/components/ReactionMenu';
import { RoomView } from '@/components/RoomView';
import { OWN_REACTION, REACTION_SHOWN_MS, type ShownReactions } from '@/lib/reactions';
import { axe } from './helpers/axe';
import { moreRow, pressMore } from './helpers/call-stage';

// RoomView is drawn from a fixed state, as in room-view-screens.test.tsx.
let state: Record<string, unknown>;
let hook: Record<string, unknown>;

vi.mock('@/hooks/useRoom', () => ({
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

describe('ReactionBadge', () => {
  it('shows the picture under its name, and takes itself away when its time is up', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(100_000);
      render(<ReactionBadge reaction="thumbs-up" at={100_000} />);
      expect(screen.getByRole('img', { name: 'Thumbs up' })).toHaveTextContent('👍');
      // Taps go through it, and it is still for a person who asked for reduced motion.
      expect(screen.getByRole('img', { name: 'Thumbs up' })).toHaveClass('pointer-events-none');
      expect(screen.getByText('👍')).toHaveClass('animate-bounce', 'motion-reduce:animate-none');

      act(() => {
        vi.advanceTimersByTime(REACTION_SHOWN_MS - 1);
      });
      expect(screen.getByRole('img', { name: 'Thumbs up' })).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.queryByRole('img', { name: 'Thumbs up' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // A new layout draws new tiles: an old reaction must not play again on them.
  it('shows the rest of a reaction when it is drawn again, and nothing of an old one', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(100_000);
      const late = render(<ReactionBadge reaction="clap" at={100_000 - REACTION_SHOWN_MS + 1000} />);
      expect(screen.getByRole('img', { name: 'Clap' })).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByRole('img', { name: 'Clap' })).toBeNull();
      late.unmount();

      render(<ReactionBadge reaction="clap" at={100_000 - 60_000} />);
      expect(screen.queryByRole('img', { name: 'Clap' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // A time ahead of this page's clock shows for REACTION_SHOWN_MS at most, not for the whole gap.
  it('takes a reaction whose time is ahead of this clock away after REACTION_SHOWN_MS', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(100_000);
      render(<ReactionBadge reaction="heart" at={100_000 + 60_000} />);
      expect(screen.getByRole('img', { name: 'Heart' })).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(REACTION_SHOWN_MS);
      });
      expect(screen.queryByRole('img', { name: 'Heart' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('draws each code as its own emoji', () => {
    const now = Date.now();
    render(
      <>
        <ReactionBadge reaction="thumbs-up" at={now} />
        <ReactionBadge reaction="clap" at={now} />
        <ReactionBadge reaction="laugh" at={now} />
        <ReactionBadge reaction="heart" at={now} />
      </>
    );
    expect(screen.getAllByRole('img').map((b) => b.textContent)).toEqual(['👍', '👏', '😂', '❤️']);
  });
});

describe('ReactionMenu', () => {
  it('is a row of the four reactions by name at every width, 48 px high on a phone, with no button to open it', () => {
    const { container } = render(<ReactionMenu onReact={vi.fn()} />);
    const choices = screen.getAllByRole('menuitem');
    expect(choices.map((b) => b.getAttribute('aria-label'))).toEqual(['Thumbs up', 'Clap', 'Laugh', 'Heart']);
    expect(choices.map((b) => b.textContent)).toEqual(['👍', '👏', '😂', '❤️']);
    for (const choice of choices) expect(choice).toHaveClass('h-12', 'sm:h-11', 'sm:w-11');
    expect(container.firstElementChild).toHaveClass('flex');
    expect(container.firstElementChild).not.toHaveClass('hidden');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('hands back the chosen reaction', () => {
    const onReact = vi.fn();
    render(<ReactionMenu onReact={onReact} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clap' }));
    expect(onReact.mock.calls).toEqual([['clap']]);
  });
});

describe('CallStage: reactions', () => {
  it("draws a reaction on its sender's tile, and on nobody else's", () => {
    const reactions: ShownReactions = new Map([
      ['p-bob', { reaction: 'clap', at: Date.now() }],
      ['p-carol', { reaction: 'laugh', at: Date.now() }],
    ]);
    render(<CallStage {...props} reactions={reactions} />);

    expect(within(tileOf('Bob')).getByRole('img', { name: 'Clap' })).toBeInTheDocument();
    expect(within(tileOf('Bob')).queryByRole('img', { name: 'Laugh' })).toBeNull();
    expect(within(tileOf('Carol')).getByRole('img', { name: 'Laugh' })).toBeInTheDocument();
    expect(within(tileOf('Carol')).queryByRole('img', { name: 'Clap' })).toBeNull();
    expect(within(tileOf('Alice (you)')).queryByRole('img')).toBeNull();
  });

  it("draws this person's own reaction on their own tile, beside a raised hand", () => {
    const reactions: ShownReactions = new Map([[OWN_REACTION, { reaction: 'heart', at: Date.now() }]]);
    render(<CallStage {...props} handRaised reactions={reactions} />);

    const own = within(tileOf('Alice (you)'));
    expect(own.getByRole('img', { name: 'Heart' })).toBeInTheDocument();
    expect(own.getByRole('img', { name: 'Hand raised' })).toBeInTheDocument();
    expect(within(tileOf('Bob')).queryByRole('img', { name: 'Heart' })).toBeNull();
  });

  it('shows a second reaction from the same person after the first has gone', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(500_000);
      const first: ShownReactions = new Map([['p-bob', { reaction: 'clap', at: 500_000 }]]);
      const { rerender } = render(<CallStage {...props} reactions={first} />);
      expect(within(tileOf('Bob')).getByRole('img', { name: 'Clap' })).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(REACTION_SHOWN_MS);
      });
      expect(within(tileOf('Bob')).queryByRole('img', { name: 'Clap' })).toBeNull();

      const second: ShownReactions = new Map([['p-bob', { reaction: 'heart', at: 500_000 + REACTION_SHOWN_MS }]]);
      rerender(<CallStage {...props} reactions={second} />);
      expect(within(tileOf('Bob')).getByRole('img', { name: 'Heart' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers the reactions under Raise hand in the More menu, and only with a way to send them', async () => {
    const onReact = vi.fn();
    const { container } = render(<CallStage {...props} onSetHandRaised={vi.fn()} onReact={onReact} />);
    expect(moreRow('Raise hand').nextElementSibling).toBe(moreRow('Thumbs up').parentElement);
    expect(await axe(container)).toHaveNoViolations();
    pressMore('Heart');
    expect(onReact).toHaveBeenCalledWith('heart');
    cleanup();

    render(<CallStage {...props} onSetHandRaised={vi.fn()} />);
    expect(moreRow('Raise hand')).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Heart' })).toBeNull();
    cleanup();

    render(<CallStage {...props} role="producer" onSetHandRaised={vi.fn()} onReact={vi.fn()} />);
    expect(moreRow('Volume')).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Heart' })).toBeNull();
  });
});

describe('RoomView: reactions', () => {
  beforeEach(() => {
    hook = { setHandRaised: vi.fn(), sendReaction: vi.fn() };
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
      handRaised: false,
      reactions: new Map([[OWN_REACTION, { reaction: 'laugh', at: Date.now() }]]),
    };
  });

  it('hands the call the reactions and the way to send one', () => {
    render(<RoomView slug="abc-defg-hij" />);
    expect(within(tileOf('Ana (you)')).getByRole('img', { name: 'Laugh' })).toBeInTheDocument();

    pressMore('Thumbs up');
    expect(hook.sendReaction).toHaveBeenCalledWith('thumbs-up');
  });
});
