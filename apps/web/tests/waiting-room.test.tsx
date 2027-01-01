import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { Role } from '@openmeet/protocol';
import { WaitingRoom } from '@/components/WaitingRoom';
import { Announcer } from '@/components/Announcer';
import { axe } from './helpers/axe';
import { spoken } from './helpers/announce';

const QUIET = 'Did you create this room? You can host it only in the browser where you made it.';

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState({}, '', '/');
});

describe('WaitingRoom', () => {
  it('renders host copy for host, on the dark theme, with no badge and no quiet line', async () => {
    const { container } = render(<WaitingRoom role="host" localStream={null} localName="Host" onLeave={vi.fn()} />);
    expect(container.firstElementChild).toHaveClass('theme-dark');
    expect(screen.getByRole('heading', { level: 1, name: 'Invite your guests' })).toBeInTheDocument();
    expect(screen.getByRole('heading').closest('[role="status"]')).toHaveTextContent(/^Invite your guests$/);
    expect(screen.getByText('They appear here as soon as they join.').closest('.bg-surface')).toHaveClass('border');
    expect(screen.queryByText(/The host (may )?records? this call/)).toBeNull();
    expect(screen.queryByText(QUIET)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders guest copy for guest: the host has not started the call yet, with no quiet line', async () => {
    const { container } = render(<WaitingRoom role="guest" localStream={null} localName="Guest" onLeave={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 1, name: 'The host hasn’t started the call yet' })).toBeInTheDocument();
    expect(screen.getByText('You’ll join as soon as they arrive. Keep this tab open.')).toBeInTheDocument();
    expect(screen.queryByText(QUIET)).toBeNull();
    expect(screen.queryByText(/Hang tight|Waiting for the host to join/)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('draws the heading at 28 px and the text at 16 px', () => {
    render(<WaitingRoom role="guest" localStream={null} localName="Guest" onLeave={vi.fn()} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('text-[length:var(--fs-28)]');
    expect(screen.getByText('You’ll join as soon as they arrive. Keep this tab open.')).toHaveClass('text-base/6');
  });

  // jsdom lays nothing out. A field is wider by itself than a small phone, so the box takes its width from the page.
  it.each([
    ['guest', 'max-w-sm'],
    ['host', 'max-w-100'],
  ] as const)('keeps the box under the picture no wider than a phone, for a %s', (role, limit) => {
    render(<WaitingRoom role={role} localStream={null} localName="Bo" onLeave={vi.fn()} title="Enter the room passcode" />);
    const box = screen.getByRole('heading', { level: 1 }).closest('[role="status"]')!.parentElement!;
    expect(box).toHaveClass('w-full', 'min-w-0', limit);
  });

  // jsdom lays nothing out. In a narrow picture the two keys leave the name no room beside them.
  it('puts your own name at the top of a narrow picture, with the whole width, and beside the keys in a wide one', () => {
    render(<WaitingRoom role="guest" localStream={null} localName="Sam Rivera" onLeave={vi.fn()} />);
    expect(screen.getByTitle('Sam Rivera (You)')).toHaveClass(
      '@max-[32rem]:top-2',
      '@max-[32rem]:bottom-auto!',
      'max-w-[calc(100%-1rem)]',
      '@[32rem]:max-w-[calc(50%-4.5rem)]'
    );
  });

  describe('the recording badge in the top bar', () => {
    const badge = () => within(screen.getByRole('banner')).queryByText(/^The host (may record|records) this call$/);

    it.each<[Role | null, boolean]>([
      ['guest', true],
      ['host', false],
      ['producer', false],
      [null, false],
    ])('for role %s: %s', (role, shown) => {
      render(<WaitingRoom role={role} localStream={null} localName="Bo" onLeave={vi.fn()} />);
      if (shown) expect(badge()).toHaveTextContent('The host may record this call');
      else expect(badge()).toBeNull();
    });

    // The guest's own browser records from the moment the Room answers, before the call screen is up.
    it('shows a guest REC while a take runs, said once in a live region that was there before it', async () => {
      const page = (recording: boolean) => (
        <WaitingRoom role="guest" localStream={null} localName="Bo" onLeave={vi.fn()} afterTake recording={recording} />
      );
      const { container, rerender } = render(page(false));
      const live = badge()!.closest('[aria-live="polite"]');
      expect(live).not.toBeNull();
      rerender(page(true));
      expect(badge()).toBeNull();
      expect(live).toHaveTextContent(/^RecordingREC$/);
      expect(container.querySelector('[aria-live="polite"]')).toBe(live);
      expect(await axe(container)).toHaveNoViolations();
      rerender(page(false));
      expect(screen.queryByText('REC')).toBeNull();
      expect(badge()).toHaveTextContent('The host records this call');
    });

    it('shows a host no badge while a take runs', () => {
      render(<WaitingRoom role="host" localStream={null} localName="Bo" onLeave={vi.fn()} recording />);
      expect(screen.queryByText('REC')).toBeNull();
    });

    it('says the host records this call once a take has run', async () => {
      const { container } = render(
        <WaitingRoom role="guest" localStream={null} localName="Bo" onLeave={vi.fn()} afterTake />
      );
      expect(badge()).toHaveTextContent('The host records this call');
      expect(within(screen.getByRole('banner')).getByRole('link', { name: 'openMeet home' })).toHaveAttribute('href', '/');
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  describe('Leave', () => {
    it('is a quiet 48 px link button after what a guest is given to do', () => {
      const onLeave = vi.fn();
      render(
        <WaitingRoom role="guest" localStream={null} localName="Bo" onLeave={onLeave} extra={<button type="button">Join</button>} />
      );
      const leave = screen.getByRole('button', { name: 'Leave' });
      expect(leave).toHaveClass('min-h-12', 'underline', 'text-fg-2');
      const join = screen.getByRole('button', { name: 'Join' });
      expect(join.compareDocumentPosition(leave) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(leave);
      expect(onLeave).toHaveBeenCalledTimes(1);
    });

    it('comes last for a host: the heading, the note, the card, the folder, Continue alone, Leave', () => {
      const choose = vi.fn(async () => {});
      render(
        <WaitingRoom
          role="host"
          localStream={null}
          localName="Host"
          onLeave={vi.fn()}
          note="A note."
          folder={{ name: 'Podcast', refused: false, choose }}
          onContinueAlone={vi.fn()}
        />
      );
      const leave = screen.getByRole('button', { name: 'Leave' });
      expect(leave).toHaveClass('min-h-12');
      const inOrder = [
        screen.getByRole('heading', { level: 1 }),
        screen.getByText('A note.'),
        screen.getByRole('button', { name: 'Copy invite message' }),
        screen.getByRole('button', { name: 'Change' }),
        screen.getByRole('button', { name: 'Continue alone' }),
        leave,
      ];
      inOrder.slice(1).forEach((el, i) => {
        expect(inOrder[i]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      });
      expect(screen.getByRole('group', { name: 'Recordings save to' })).toHaveTextContent('Podcast ready');
      fireEvent.click(screen.getByRole('button', { name: 'Change' }));
      expect(choose).toHaveBeenCalledTimes(1);
    });
  });

  it('waiting for the host: says so, with the quiet line at once and no callout', async () => {
    vi.useFakeTimers();
    const { container } = render(
      <WaitingRoom role="guest" localStream={null} localName="Bo" onLeave={vi.fn()} waitingFor="host" />
    );
    expect(screen.getByRole('heading', { level: 1, name: 'The host hasn’t started the call yet' })).toBeInTheDocument();
    expect(screen.getByText('You’ll join as soon as they arrive. Keep this tab open.')).toBeInTheDocument();
    expect(screen.getByText(QUIET)).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.queryByText('Still waiting?')).toBeNull();
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  });

  describe('waiting to be let in', () => {
    const letIn = () => (
      <WaitingRoom role="guest" localStream={null} localName="Bo" onLeave={vi.fn()} waitingFor="let-in" />
    );

    it('says the host was told, and breaks the heading and the text where a phone does', () => {
      render(letIn());
      const heading = screen.getByRole('heading', { level: 1, name: 'Waiting for the host to let you in' });
      expect(heading).toHaveTextContent(/^Waiting for the host to let you in$/);
      expect(heading.querySelector('br')).toHaveClass('sm:hidden');
      const text = screen.getByText(/^The host has been told you’re here\. Keep this tab open\.$/);
      expect(text.querySelector('br')).toHaveClass('sm:hidden');
    });

    it('after 45 s, and not before, offers a message for the host, says so, and adds the quiet line', async () => {
      vi.useFakeTimers();
      render(<Announcer />);
      const said = spoken();
      const { container } = render(letIn());
      expect(screen.queryByText(QUIET)).toBeNull();

      act(() => vi.advanceTimersByTime(44_999));
      expect(screen.queryByText('Still waiting?')).toBeNull();
      expect(said()).toEqual([]);

      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByText('Still waiting?')).toBeInTheDocument();
      expect(screen.getByText('The host may not have seen your request.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Copy a message for the host' })).toHaveClass('min-h-10', 'bg-control');
      expect(screen.getByText(QUIET)).toBeInTheDocument();
      expect(said()).toEqual(['Still waiting? The host may not have seen your request.']);
      vi.useRealTimers();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('copies the door message with the room link and no query, and says Copied', async () => {
      vi.useFakeTimers();
      window.history.replaceState({}, '', '/r/xyz-abcd-pqr/?producer=1');
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      try {
        render(letIn());
        act(() => vi.advanceTimersByTime(45_000));
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Copy a message for the host' }));
        });
        expect(writeText).toHaveBeenCalledWith(
          `Hi, I’m Bo at the door of ${location.origin}/r/xyz-abcd-pqr/. Could you let me in?`
        );
        expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
      } finally {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });

    it('says it could not copy when the browser refuses', async () => {
      vi.useFakeTimers();
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: () => Promise.reject(new Error('denied')) },
        configurable: true,
      });
      try {
        render(letIn());
        act(() => vi.advanceTimersByTime(45_000));
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Copy a message for the host' }));
        });
        expect(screen.getByRole('button', { name: 'Couldn’t copy' })).toBeInTheDocument();
      } finally {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });

    it('starts the 45 s again when a guest comes back to the door', () => {
      vi.useFakeTimers();
      const { rerender } = render(letIn());
      act(() => vi.advanceTimersByTime(45_000));
      expect(screen.getByText('Still waiting?')).toBeInTheDocument();
      rerender(<WaitingRoom role="guest" localStream={null} localName="Bo" onLeave={vi.fn()} title="Connecting…" />);
      expect(screen.queryByText('Still waiting?')).toBeNull();
      rerender(letIn());
      expect(screen.queryByText('Still waiting?')).toBeNull();
      act(() => vi.advanceTimersByTime(45_000));
      expect(screen.getByText('Still waiting?')).toBeInTheDocument();
    });
  });

  it('hands the card what the Room said and what the host chooses, and draws it for no one else', () => {
    const access = { locked: false, waitingRoom: true, passcode: false, waiting: [] };
    const onAccess = vi.fn();
    const page = (role: Role) => (
      <WaitingRoom role={role} localStream={null} localName="Host" onLeave={vi.fn()} access={access} onAccess={onAccess} />
    );
    const { rerender } = render(page('host'));
    expect(screen.getByText(/Guests wait until you let them in\.$/, { selector: 'p' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Nobody new' }));
    expect(onAccess.mock.calls).toEqual([[{ locked: true }]]);

    for (const role of ['guest', 'producer'] as const) {
      rerender(page(role));
      expect(screen.getByText('You’ll join as soon as they arrive. Keep this tab open.')).toBeInTheDocument();
      expect(screen.queryByText('Who can join')).toBeNull();
      expect(screen.queryByRole('button', { name: /^Copy/ })).toBeNull();
    }
  });

  it('draws the notices in a row of their own between the header and the page', () => {
    render(<WaitingRoom role="host" localStream={null} localName="Host" onLeave={vi.fn()} notices={<p>Knock</p>} />);
    const row = screen.getByText('Knock').parentElement!;
    expect(row.previousElementSibling).toBe(screen.getByRole('banner'));
    expect(row.nextElementSibling).toBe(screen.getByRole('main'));
    // Outside the page's own landmarks, so it is one itself.
    expect(screen.getByRole('region', { name: 'Notices' })).toBe(row);
    expect(row).toHaveClass('items-center');
    expect(row.className).not.toMatch(/absolute|fixed/);
  });

  it('copies origin and pathname without query string', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    window.history.pushState({}, '', '/r/xyz-abcd-pqr/?producer=1');

    render(<WaitingRoom role="host" localStream={null} localName="Host" onLeave={vi.fn()} />);
    const copyBtn = screen.getByRole('button', { name: 'Copy link only' });
    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(writeText).toHaveBeenCalledWith(`${location.origin}/r/xyz-abcd-pqr/`);
    expect(copyBtn).toHaveTextContent('Link copied');
  });

  // A plain-http self-host has no clipboard, and a denied permission rejects:
  // either way the button says what to do instead, and never "Link copied".
  it.each([
    ['there is no clipboard', undefined],
    ['the browser refuses the write', { writeText: () => Promise.reject(new Error('denied')) }],
  ])('says so when the invite link cannot be copied: %s', async (_why, clipboard) => {
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
    try {
      render(<WaitingRoom role="host" localStream={null} localName="Host" onLeave={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Copy link only' }));

      expect(await screen.findByRole('button', { name: 'Couldn’t copy' })).toBeInTheDocument();
      expect(screen.getByText('Use the address bar.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Link copied' })).toBeNull();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('a camera turned off in the lobby shows the initial, and the mic can be muted while waiting', () => {
    const audio = { kind: 'audio', enabled: true };
    const video = { kind: 'video', enabled: false };
    const stream = Object.assign(new EventTarget(), {
      getTracks: () => [audio, video],
      getAudioTracks: () => [audio],
      getVideoTracks: () => [video],
    }) as unknown as MediaStream;
    const onToggleMic = vi.fn();

    const { container } = render(
      <WaitingRoom
        role="host"
        localStream={stream}
        localName="Host"
        onLeave={vi.fn()}
        onToggleMic={onToggleMic}
        onToggleCam={vi.fn()}
      />
    );
    expect(screen.getByText('H')).toBeInTheDocument();
    expect(container.querySelector('video')).toHaveClass('opacity-0');
    expect(screen.getByRole('button', { name: 'Turn on camera' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Turn off microphone' }));
    expect(onToggleMic).toHaveBeenCalledWith(false);
    expect(screen.getByRole('button', { name: 'Turn on microphone' })).toBeInTheDocument();
  });

  it.each([
    [true, 'Turn off camera'],
    [false, 'Turn on camera'],
  ])('during a rear camera share the button says what comes back (%s) and the picture shows no camera', async (camAfterShare, name) => {
    const video = { kind: 'video', enabled: false };
    const stream = Object.assign(new EventTarget(), {
      getTracks: () => [video],
      getAudioTracks: () => [],
      getVideoTracks: () => [video],
    }) as unknown as MediaStream;
    const room = (kept: boolean | null) => (
      <WaitingRoom role="guest" localStream={stream} localName="Ana" onLeave={vi.fn()} onToggleCam={vi.fn()} camAfterShare={kept} />
    );
    const { container, rerender } = render(room(camAfterShare));
    expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(container.querySelector('video')).toHaveClass('opacity-0');
    expect(await axe(container)).toHaveNoViolations();

    // The share has ended: the picture is what the button says.
    rerender(room(null));
    expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(container.querySelector('video')!.classList.contains('opacity-0')).toBe(!camAfterShare);
  });

  it('shows no device toggles for a stream without tracks (present-only)', () => {
    const empty = Object.assign(new EventTarget(), { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] }) as unknown as MediaStream;
    render(
      <WaitingRoom
        role="guest"
        localStream={empty}
        localName="Screen"
        onLeave={vi.fn()}
        onToggleMic={vi.fn()}
        onToggleCam={vi.fn()}
      />
    );
    expect(screen.getByText('S')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /microphone|camera/ })).not.toBeInTheDocument();
  });

  // Mirrored like the lobby preview (display only); a rear camera shows the world.
  it.each([
    ['user', true],
    ['environment', false],
  ])('mirrors the self-view only for a front camera (%s)', (facingMode, mirrored) => {
    const video = { kind: 'video', enabled: true, getSettings: () => ({ facingMode }) };
    const stream = Object.assign(new EventTarget(), {
      getTracks: () => [video],
      getAudioTracks: () => [],
      getVideoTracks: () => [video],
    }) as unknown as MediaStream;
    const { container } = render(<WaitingRoom role="host" localStream={stream} localName="Host" onLeave={vi.fn()} />);
    expect(container.querySelector('video')!.classList.contains('-scale-x-100')).toBe(mirrored);
  });
});
