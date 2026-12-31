import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup, within } from '@testing-library/react';
import { RoomView } from '@/components/RoomView';
import Landing from '@/app/page';
import NotFound from '@/app/not-found';
import RoomPage from '@/app/r/[slug]/page';
import { DATA_MAP_URL } from '@/components/TelemetryNotice';
import { axe } from './helpers/axe';

/**
 * Every terminal screen says what happened, offers the next step, and lets go
 * of the camera and mic. Driven through the real RoomView + useRoom + media
 * manager; only the network (signal, peer, REST) and the lobby's device
 * picker are faked.
 */

let handlers: Record<string, ((m: unknown) => void)[]> = {};
let signalOpts: { onFatalClose: (code: number) => void } | null = null;
const signalClose = vi.fn();
let joinStream: MediaStream;

vi.mock('@/lib/api', () => ({
  createRoom: vi.fn(),
  getRoom: vi.fn(),
  getTurnCred: vi.fn(),
  patchRecording: vi.fn().mockResolvedValue({}),
  getSponsors: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/host-token', () => ({
  getHostToken: vi.fn().mockReturnValue(null),
  storeHostToken: vi.fn(),
}));

vi.mock('@/lib/signal', () => ({
  SignalClient: vi.fn().mockImplementation((opts) => {
    signalOpts = opts;
    return {
      connect: vi.fn(),
      close: signalClose,
      send: vi.fn(),
      on: vi.fn((type: string, h: (m: unknown) => void) => {
        (handlers[type] ??= []).push(h);
      }),
    };
  }),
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
    connectionState: 'new',
    rawConnection: null,
    setPeerCount: vi.fn(),
    whenConnected: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock('@/components/Lobby', () => ({
  Lobby: ({ onJoin }: { onJoin: (s: MediaStream, name: string) => void }) => (
    <button onClick={() => onJoin(joinStream, 'Ana')}>Join now</button>
  ),
}));

function emit(type: string, m: unknown) {
  act(() => {
    for (const h of handlers[type] ?? []) h(m);
  });
}

function fakeTracks() {
  const audio = { kind: 'audio', enabled: true, stop: vi.fn() };
  const video = { kind: 'video', enabled: true, stop: vi.fn() };
  joinStream = Object.assign(new EventTarget(), {
    id: 'local',
    getTracks: () => [audio, video],
    getAudioTracks: () => [audio],
    getVideoTracks: () => [video],
  }) as unknown as MediaStream;
  return [audio, video];
}

async function joinRoom() {
  render(<RoomView slug="abc-defg-hij" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Join now' }));
  await waitFor(() => expect(handlers['role-assigned']).toBeDefined());
}

function roleAssigned(peers: unknown[] = []) {
  emit('role-assigned', {
    type: 'role-assigned',
    role: 'host',
    peerId: 'p-me',
    ordinal: 2,
    peers,
    recording: false,
  });
}

beforeEach(async () => {
  handlers = {};
  signalOpts = null;
  signalClose.mockClear();
  const api = await import('@/lib/api');
  vi.mocked(api.getRoom).mockResolvedValue({ slug: 'abc-defg-hij', expires_at: Date.now() + 60_000 } as never);
  vi.mocked(api.getTurnCred).mockResolvedValue({
    urls: ['stun:stun.example.com'],
    username: 'stub',
    credential: 'stub',
    ttl: 0,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('terminal status screens', () => {
  it('room full (4001): says so, offers a message for the host and Try again, releases camera and mic', async () => {
    const tracks = fakeTracks();
    await joinRoom();
    act(() => signalOpts!.onFatalClose(4001));

    expect(screen.getByRole('heading', { name: 'The room is full right now' })).toBeInTheDocument();
    expect(screen.getByText('Ask the host to make space, then try again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy a message for the host' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    for (const t of tracks) expect(t.stop).toHaveBeenCalled();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('replaced by another tab (4006): says so, offers Use this tab instead, releases camera and mic', async () => {
    const tracks = fakeTracks();
    await joinRoom();
    roleAssigned();
    act(() => signalOpts!.onFatalClose(4006));

    expect(
      screen.getByRole('heading', { name: 'This call is open in another tab or device' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use this tab instead' })).toBeInTheDocument();
    expect(screen.getByText(/^Using this tab instead disconnects the other one\./)).toBeInTheDocument();
    for (const t of tracks) expect(t.stop).toHaveBeenCalled();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('invalid or expired (4002/4003): not-found copy with a Go to openMeet link, releases camera and mic', async () => {
    const tracks = fakeTracks();
    await joinRoom();
    act(() => signalOpts!.onFatalClose(4003));

    expect(screen.getByRole('heading', { name: 'This room link doesn’t work' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to openMeet' })).toHaveAttribute('href', '/');
    for (const t of tracks) expect(t.stop).toHaveBeenCalled();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('room not found at lookup: heading and Go to openMeet link', async () => {
    const api = await import('@/lib/api');
    vi.mocked(api.getRoom).mockResolvedValue(null as never);
    render(<RoomView slug="abc-defg-hij" />);

    expect(await screen.findByRole('heading', { name: 'This room link doesn’t work' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to openMeet' })).toHaveAttribute('href', '/');
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('lookup failed: heading with a Try again action', async () => {
    const api = await import('@/lib/api');
    vi.mocked(api.getRoom).mockRejectedValue(new Error('offline'));
    render(<RoomView slug="abc-defg-hij" />);

    expect(await screen.findByRole('heading', { name: 'Can’t reach openMeet' })).toBeInTheDocument();
    expect(
      screen.getByText('Check your connection. If it’s working, openMeet may be down for a moment.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('peer left: stays in the room with the camera on screen, offers Leave, resumes if they return', async () => {
    const tracks = fakeTracks();
    await joinRoom();
    roleAssigned([{ peerId: 'p-bo', ordinal: 1, role: 'guest', displayName: 'Bo' }]);
    emit('peer-left', { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-bo' });

    expect(screen.getByRole('heading', { name: 'Everyone else left' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave' })).toBeInTheDocument();
    for (const t of tracks) expect(t.stop).not.toHaveBeenCalled();
    expect(signalClose).not.toHaveBeenCalled();

    emit('peer-joined', { type: 'peer-joined', peerId: 'p-bo2', ordinal: 3, role: 'guest', displayName: 'Bo' });
    expect(screen.queryByText('Everyone else left')).not.toBeInTheDocument();
  });

  // A warning from the connection that just ended is not about the next one.
  it('forgets a connection warning once everyone has left', async () => {
    fakeTracks();
    await joinRoom();
    roleAssigned([{ peerId: 'p-bo', ordinal: 1, role: 'guest', displayName: 'Bo' }]);
    const { PeerConnection } = await import('@/lib/peer');
    const opts = vi.mocked(PeerConnection).mock.calls.at(-1)![0] as unknown as {
      onConnectionStateChange: (cs: string) => void;
    };
    act(() => opts.onConnectionStateChange('disconnected'));
    expect(screen.getByText('Still trying. This is taking longer than usual.')).toBeInTheDocument();

    emit('peer-left', { type: 'peer-left', role: 'guest', reason: 'disconnect', peerId: 'p-bo' });
    emit('peer-joined', { type: 'peer-joined', peerId: 'p-bo2', ordinal: 3, role: 'guest', displayName: 'Bo' });
    expect(screen.getByText('Joining the call. This usually takes a few seconds.')).toBeInTheDocument();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('connecting to someone already there: the dark room with a heading and Leave, camera kept', async () => {
    const tracks = fakeTracks();
    await joinRoom();
    roleAssigned([{ peerId: 'p-bo', ordinal: 1, role: 'guest', displayName: 'Bo' }]);

    expect(screen.getByRole('heading', { name: 'Connecting to abc-defg-hij…' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave' })).toBeInTheDocument();
    for (const t of tracks) expect(t.stop).not.toHaveBeenCalled();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it('left: offers Rejoin and a way home', async () => {
    fakeTracks();
    await joinRoom();
    roleAssigned();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    });

    expect(await screen.findByRole('heading', { name: 'You left the call' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rejoin' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/');
    expect(screen.getByText(/You can close this tab/)).toBeInTheDocument();
  });
});

describe('terminal screens on the dark theme', () => {
  function onDarkPage(container: HTMLElement) {
    expect(container.firstElementChild).toHaveClass('theme-dark');
    expect(screen.getByRole('link', { name: 'openMeet home' })).toHaveAttribute('href', '/');
  }

  it('room not found: the heading takes focus, and Go to openMeet stays a link', async () => {
    const api = await import('@/lib/api');
    vi.mocked(api.getRoom).mockResolvedValue(null as never);
    const { container } = render(<RoomView slug="abc-defg-hij" />);

    const heading = await screen.findByRole('heading', { level: 1, name: 'This room link doesn’t work' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute('tabindex', '-1');
    onDarkPage(container);
    expect(screen.getByRole('link', { name: 'Go to openMeet' })).toHaveAttribute('href', '/');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('checking: a status with no heading, on the dark page', async () => {
    const api = await import('@/lib/api');
    vi.mocked(api.getRoom).mockReturnValue(new Promise(() => {}) as never);
    const { container } = render(<RoomView slug="abc-defg-hij" />);

    expect(screen.getByRole('status')).toHaveTextContent('Checking room…');
    expect(screen.queryByRole('heading')).toBeNull();
    onDarkPage(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('left: the heading takes focus; Rejoin stays a button and Back to home a link', async () => {
    fakeTracks();
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Join now' }));
    await waitFor(() => expect(handlers['role-assigned']).toBeDefined());
    roleAssigned();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    });

    const heading = await screen.findByRole('heading', { level: 1, name: 'You left the call' });
    await waitFor(() => expect(heading).toHaveFocus());
    onDarkPage(container);
    expect(screen.getByRole('button', { name: 'Rejoin' })).toHaveAttribute('type', 'button');
    expect(screen.getByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('removed: the heading takes focus; Back to the lobby stays a button and Back to home a link', async () => {
    fakeTracks();
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Join now' }));
    await waitFor(() => expect(handlers['role-assigned']).toBeDefined());
    act(() => signalOpts!.onFatalClose(4007));

    const heading = screen.getByRole('heading', { level: 1, name: 'The host removed you from this call' });
    await waitFor(() => expect(heading).toHaveFocus());
    onDarkPage(container);
    expect(screen.getByRole('button', { name: 'Back to the lobby' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('unknown addresses', () => {
  const REPO = 'https://github.com/pranshhu/openMeet';

  it('the 404 page says so and links home', async () => {
    const { container } = render(<NotFound />);
    expect(screen.getByRole('heading', { level: 1, name: 'This page doesn’t exist' })).toBeInTheDocument();
    expect(screen.getByText('Check the address, or start a new room.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to openMeet' })).toHaveAttribute('href', '/');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('the 404 page draws the quiet links of a Desk page, each opening in a new tab', () => {
    render(<NotFound />);
    const header = within(screen.getByRole('banner'));
    const footer = within(screen.getByRole('contentinfo'));
    const links = [
      [header.getByRole('link', { name: 'Source' }), REPO],
      [header.getByRole('link', { name: 'Self-host' }), `${REPO}#self-hosting`],
      [footer.getByRole('link', { name: 'Privacy' }), DATA_MAP_URL],
      [footer.getByRole('link', { name: 'Source on GitHub' }), REPO],
      [footer.getByRole('link', { name: 'Self-host on Cloudflare' }), `${REPO}#self-hosting`],
    ] as const;
    for (const [link, href] of links) {
      expect(link).toHaveAttribute('href', href);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  it('the 404 footer tells a visitor what the build reports, with a link to the data map', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', 'phc_test');
    render(<NotFound />);
    const footer = within(screen.getByRole('contentinfo'));
    expect(footer.getByText(/Error reports and page-load timings go to Sentry\./)).toBeInTheDocument();
    expect(
      footer.getByText(/Page views go to PostHog, which stores nothing in this browser\. No room links or media are sent\./),
    ).toBeInTheDocument();
    expect(footer.getByRole('link', { name: /^What is sent to Sentry and PostHog/ })).toHaveAttribute('href', DATA_MAP_URL);
  });

  it('the 404 footer says nothing about reporting in a build with neither key', () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
    render(<NotFound />);
    const footer = within(screen.getByRole('contentinfo'));
    expect(footer.queryByText(/Sentry|PostHog/)).toBeNull();
    expect(footer.queryByRole('link', { name: /^What is sent to/ })).toBeNull();
    expect(footer.getAllByRole('link', { name: /^Privacy/ })).toHaveLength(1);
  });

  it('a room address with no slug shows the 404 page instead of a blank one', async () => {
    window.history.pushState({}, '', '/r/');
    render(<RoomPage />);
    expect(await screen.findByRole('heading', { name: 'This page doesn’t exist' })).toBeInTheDocument();
  });
});

describe('a host tab taking over an empty room', () => {
  // The DO closes the replaced host socket and announces it; that announcement
  // can reach the new tab before or after its own role-assigned.
  it.each([
    ['before role-assigned', true],
    ['after role-assigned', false],
  ])('ignores the peer-left for the replaced host (%s) and waits as host', async (_, before) => {
    const tracks = fakeTracks();
    await joinRoom();
    const replaced = { type: 'peer-left', role: 'host', reason: 'disconnect', peerId: 'p-old-tab' };
    if (before) emit('peer-left', replaced);
    roleAssigned();
    if (!before) emit('peer-left', replaced);

    expect(screen.queryByText('Everyone else left')).not.toBeInTheDocument();
    expect(screen.getByText('Waiting for others to join')).toBeInTheDocument();
    for (const t of tracks) expect(t.stop).not.toHaveBeenCalled();
  });
});

describe('branding', () => {
  it('the landing page uses the same Logo as the room screens, beside the Source and Self-host links', async () => {
    const { container } = render(<Landing />);
    expect(container.querySelector('header img')).toBeNull();
    expect(container.querySelector('header')?.textContent).toBe('openMeetSourceSelf-host');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('removed by the host (4007)', () => {
  it('says so, offers the lobby and a way home, releases camera and mic', async () => {
    const tracks = fakeTracks();
    await joinRoom();
    act(() => signalOpts!.onFatalClose(4007));

    expect(screen.getByRole('heading', { name: 'The host removed you from this call' })).toBeInTheDocument();
    expect(screen.getByText(/^This tab can’t rejoin until the call has ended\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to the lobby' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/');
    for (const t of tracks) expect(t.stop).toHaveBeenCalled();
  });
});
