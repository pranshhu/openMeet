import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act, within } from '@testing-library/react';
import { isServerMessage, isClientMessage, type WaitingPerson } from '@openmeet/protocol';
import { RoomView } from '@/components/RoomView';
import { RoomAccess } from '@/components/RoomAccess';
import { KnockNotice } from '@/components/KnockNotice';
import { CallStage } from '@/components/CallStage';
import { Announcer } from '@/components/Announcer';
import { useRoom } from '@/hooks/useRoom';
import { readRoomAccess } from '@/lib/room-access';
import { NBSP, laterTick, liveRegion, spoken } from './helpers/announce';
import { axe } from './helpers/axe';
import { notice } from './helpers/notices';

/**
 * The waiting room as the page sees it. The network (signal, peer, REST) is
 * replaced; the hook, the screens and the notice are the real ones.
 */

let handlers: Record<string, ((m: unknown) => void)[]> = {};
let sent: unknown[] = [];
let fatalClose: ((code: number, reason: string) => void) | null = null;
// When set, RoomView draws from this instead of the real hook.
let fake: { state: Record<string, unknown>; hook: Record<string, unknown> } | null = null;

vi.mock('@/hooks/useRoom', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useRoom')>('@/hooks/useRoom');
  return {
    ...actual,
    useRoom: (slug: string) =>
      fake ? { state: fake.state, join: vi.fn(), leave: vi.fn(), ...fake.hook } : actual.useRoom(slug),
  };
});

vi.mock('@/lib/api', () => ({
  getRoom: vi.fn().mockResolvedValue({ slug: 'abc-defg-hij', expires_at: Date.now() + 60_000 }),
  getTurnCred: vi.fn().mockResolvedValue({
    urls: ['stun:stun.example.com'],
    username: 'stub',
    credential: 'stub',
    ttl: 0,
  }),
  patchRecording: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/lib/host-token', () => ({
  getHostToken: vi.fn().mockReturnValue(null),
  storeHostToken: vi.fn(),
}));

vi.mock('@/lib/signal', () => ({
  SignalClient: vi.fn().mockImplementation((opts: { onFatalClose?: (code: number, reason: string) => void }) => {
    fatalClose = opts.onFatalClose ?? null;
    return {
      connect: vi.fn(),
      close: vi.fn(),
      reconnect: vi.fn(),
      send: vi.fn((m: unknown) => sent.push(m)),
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

function emit(type: string, m: unknown) {
  act(() => {
    for (const h of handlers[type] ?? []) h(m);
  });
}

async function joinAs() {
  const audio = { kind: 'audio', enabled: true, stop: vi.fn() };
  const video = { kind: 'video', enabled: true, stop: vi.fn() };
  const stream = Object.assign(new EventTarget(), {
    id: 'local',
    getTracks: () => [audio, video],
    getAudioTracks: () => [audio],
    getVideoTracks: () => [video],
  }) as unknown as MediaStream;
  const { result } = renderHook(() => useRoom('abc-defg-hij'));
  await act(async () => {
    await result.current.join(stream, 'Ana');
  });
  return result;
}

const seatAs = (role: 'host' | 'guest') =>
  emit('role-assigned', {
    type: 'role-assigned',
    role,
    peerId: 'p-me',
    ordinal: 2,
    peers: [],
    recording: false,
  });

beforeEach(() => {
  handlers = {};
  sent = [];
  fatalClose = null;
  fake = null;
});

const person = (over: Partial<WaitingPerson> = {}): WaitingPerson => ({
  peerId: 'w-1',
  displayName: 'Wanda',
  role: 'guest',
  ...over,
});

describe('readRoomAccess, the waiting room part', () => {
  it('reads the waiting room only from a message that says waitingRoom: true', () => {
    expect(readRoomAccess({ locked: false, waitingRoom: true, passcode: false, waiting: [] })).toEqual({
      locked: false,
      waitingRoom: true,
      passcode: false,
      waiting: [],
    });
    for (const v of [false, 1, 'true', null, undefined, [true]]) {
      expect(readRoomAccess({ locked: false, waitingRoom: v, waiting: [] }).waitingRoom).toBe(false);
    }
    expect(readRoomAccess(null)).toEqual({ locked: false, waitingRoom: false, passcode: false, waiting: [] });
    expect(readRoomAccess({ locked: true })).toEqual({ locked: true, waitingRoom: false, passcode: false, waiting: [] });
  });

  it('keeps the first eight people and drops the rest', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ peerId: `w-${i}`, displayName: `W${i}`, role: 'guest' }));
    const read = readRoomAccess({ waiting: many }).waiting;
    expect(read.map((w) => w.peerId)).toEqual(['w-0', 'w-1', 'w-2', 'w-3', 'w-4', 'w-5', 'w-6', 'w-7']);
  });

  it('drops an entry without a usable peerId, and anything that is not an object', () => {
    const read = readRoomAccess({
      waiting: [
        { displayName: 'No id', role: 'guest' },
        { peerId: '', displayName: 'Empty id' },
        { peerId: 7, displayName: 'Number id' },
        { peerId: 'x'.repeat(65), displayName: 'Long id' },
        null,
        'w-str',
        42,
        { peerId: 'x'.repeat(64), displayName: 'Longest id' },
        { peerId: 'w-ok', displayName: 'Ok' },
      ],
    }).waiting;
    expect(read.map((w) => w.displayName)).toEqual(['Longest id', 'Ok']);
  });

  it('cuts a long name to 64, reads a name that is not text as empty, and reads the role and the companion flag', () => {
    const read = readRoomAccess({
      waiting: [
        { peerId: 'a', displayName: 'n'.repeat(100), role: 'producer', companion: true },
        { peerId: 'b', displayName: 12, role: 'host', companion: 'true' },
        { peerId: 'c', role: 'weird', companion: false },
      ],
    }).waiting;
    expect(read).toEqual([
      { peerId: 'a', displayName: 'n'.repeat(64), role: 'producer', companion: true },
      { peerId: 'b', displayName: '', role: 'guest' },
      { peerId: 'c', displayName: '', role: 'guest' },
    ]);
  });

  it('reads a waiting list that is not an array as empty', () => {
    for (const v of ['w-1', 5, { 0: { peerId: 'w-1' } }, null]) {
      expect(readRoomAccess({ waiting: v }).waiting).toEqual([]);
    }
  });
});

describe('the waiting room in the protocol guards', () => {
  it('knows `door` as a server message and `admit` as a client message', () => {
    expect(isServerMessage({ type: 'door', state: 'waiting' })).toBe(true);
    expect(isClientMessage({ type: 'admit', peerId: 'w-1', admit: true })).toBe(true);
  });
});

describe('the waiting room in the hook', () => {
  it('knows no door until the Room sends one, sets it on `door`, and clears it on `role-assigned`', async () => {
    const result = await joinAs();
    expect(result.current.state.door).toBeNull();

    emit('door', { type: 'door', state: 'waiting' });
    expect(result.current.state.door).toBe('waiting');
    expect(result.current.state.phase).toBe('connecting');

    seatAs('guest');
    expect(result.current.state.door).toBeNull();
  });

  it('sets no door for a state it does not know', async () => {
    const result = await joinAs();
    emit('door', { type: 'door', state: 'open' });
    emit('door', { type: 'door' });
    expect(result.current.state.door).toBeNull();
  });

  it('clears the door when the Room closes the socket for good', async () => {
    const result = await joinAs();
    emit('door', { type: 'door', state: 'waiting' });
    act(() => fatalClose!(4008, 'refused'));
    expect(result.current.state.phase).toBe('refused');
    expect(result.current.state.door).toBeNull();
    expect(result.current.state.refusal).toBe('refused');
  });

  it('reads a refusal that says busy, and keeps no reason it does not know', async () => {
    const busy = await joinAs();
    act(() => fatalClose!(4008, 'busy'));
    expect(busy.current.state.refusal).toBe('busy');

    const other = await joinAs();
    act(() => fatalClose!(4008, 'something else'));
    expect(other.current.state.refusal).toBeNull();
  });

  it('keeps the waiting room and the list a host is told', async () => {
    const result = await joinAs();
    seatAs('host');
    emit('room-access', { type: 'room-access', locked: false, waitingRoom: true, passcode: false, waiting: [person()] });
    expect(result.current.state.access).toEqual({ locked: false, waitingRoom: true, passcode: false, waiting: [person()] });
  });

  it('sends `admit` with the id and the answer, and `room-access` with the waiting room', async () => {
    const result = await joinAs();
    seatAs('host');
    sent = [];

    act(() => result.current.admitPeer('w-1', true));
    act(() => result.current.admitPeer('w-2', false));
    act(() => result.current.setRoomAccess({ waitingRoom: true }));
    expect(sent).toEqual([
      { type: 'admit', peerId: 'w-1', admit: true },
      { type: 'admit', peerId: 'w-2', admit: false },
      { type: 'room-access', waitingRoom: true },
    ]);
  });
});

describe('the screens of a person at the door', () => {
  const baseState = {
    role: 'guest',
    companion: false,
    localStream: null,
    localName: 'Bo',
    remoteStream: null,
    remotePeers: [],
    messages: [],
    recordingError: null,
    backupBlobUrl: null,
    wavBackupBlobUrl: null,
    connectionWarning: null,
    links: {},
    takes: [],
  };

  for (const phase of ['connecting', 'waiting', 'peer-left']) {
    it(`says it is waiting for the host to let them in, without a spinner, in the ${phase} phase`, async () => {
      fake = { state: { ...baseState, phase, door: 'waiting' }, hook: {} };
      const { container } = render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByRole('heading', { name: 'Waiting for the host to let you in' })).toBeInTheDocument();
      expect(screen.getByText(/^The host has been told you’re here\. Keep this tab open\.$/)).toBeInTheDocument();
      expect(screen.queryByText(/one at a time/)).toBeNull();
      expect(within(screen.getByRole('banner')).getByText('The host may record this call')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Leave' })).toBeInTheDocument();
      expect(container.querySelector('.animate-spin')).toBeNull();
      expect(await axe(container)).toHaveNoViolations();
    });
  }

  it('after 45 s at the door offers a message for the host, with the person’s name and the room link', async () => {
    vi.useFakeTimers();
    window.history.replaceState({}, '', '/r/abc-defg-hij/');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      fake = { state: { ...baseState, phase: 'connecting', door: 'waiting' }, hook: {} };
      render(<RoomView slug="abc-defg-hij" />);
      expect(screen.queryByText('Still waiting?')).toBeNull();
      act(() => vi.advanceTimersByTime(45_000));
      expect(screen.getByText('Still waiting?')).toBeInTheDocument();
      expect(
        screen.getByText('Did you create this room? You can host it only in the browser where you made it.')
      ).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy a message for the host' }));
      });
      expect(writeText).toHaveBeenCalledWith(
        `Hi, I’m Bo at the door of ${location.origin}/r/abc-defg-hij/. Could you let me in?`
      );
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
      window.history.replaceState({}, '', '/');
      vi.useRealTimers();
    }
  });

  it('draws the guest’s badge at the door before the role is given, and none off a producer link', () => {
    fake = { state: { ...baseState, role: null, phase: 'connecting', door: 'waiting' }, hook: {} };
    const { unmount } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('The host may record this call')).toBeInTheDocument();
    unmount();

    window.history.replaceState({}, '', '/r/abc-defg-hij/?producer=1');
    try {
      render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByRole('heading', { name: 'Waiting for the host to let you in' })).toBeInTheDocument();
      expect(screen.queryByText(/The host (may record|records) this call/)).toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('tells a guest with no waiting room that the host has not started, with the quiet line at once', async () => {
    fake = { state: { ...baseState, phase: 'waiting', door: null }, hook: {} };
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'The host hasn’t started the call yet' })).toBeInTheDocument();
    expect(screen.getByText('You’ll join as soon as they arrive. Keep this tab open.')).toBeInTheDocument();
    expect(
      screen.getByText('Did you create this room? You can host it only in the browser where you made it.')
    ).toBeInTheDocument();
    expect(screen.getByText('The host may record this call')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps the spinner of the plain connecting screen when there is no door, and gives it a name', async () => {
    fake = { state: { ...baseState, phase: 'connecting', door: null }, hook: {} };
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Connecting to abc-defg-hij…' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Loading' })).toHaveClass('animate-spin');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('keeps the microphone and camera buttons', () => {
    const audio = { kind: 'audio', enabled: true };
    const video = { kind: 'video', enabled: true, getSettings: () => ({}) };
    const localStream = Object.assign(new EventTarget(), {
      getAudioTracks: () => [audio],
      getVideoTracks: () => [video],
    }) as unknown as MediaStream;
    const setMic = vi.fn();
    fake = { state: { ...baseState, phase: 'connecting', door: 'waiting', localStream }, hook: { setMic, setCam: vi.fn() } };
    render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off microphone' }));
    expect(setMic).toHaveBeenCalledWith(false);
    expect(screen.getByRole('button', { name: 'Turn off camera' })).toBeInTheDocument();
  });

  it('says the host did not let them in, with a way to try again and a way out', async () => {
    fake = { state: { ...baseState, phase: 'refused', refusal: 'refused', door: null }, hook: {} };
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'The host didn’t let you in' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveTextContent('You asked to join as Bo.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Leave' })).toHaveAttribute('href', '/');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('says the waiting list is full, with a way to try again and a way out', async () => {
    fake = { state: { ...baseState, phase: 'refused', refusal: 'busy', door: null }, hook: {} };
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Too many people are waiting' })).toBeInTheDocument();
    expect(screen.getByText('The room’s waiting list is full. Try again in a minute.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Leave' })).toHaveAttribute('href', '/');
    expect(await axe(document.body)).toHaveNoViolations();
  });
});

describe('Ask me first in Room access', () => {
  it('is not marked in a locked room, and unlocks the room to ask', () => {
    const onChange = vi.fn();
    render(<RoomAccess access={{ locked: true, waitingRoom: true, passcode: false, waiting: [] }} onChange={onChange} />);
    const ask = screen.getByRole('radio', { name: 'Ask me first' });
    expect(ask).not.toBeChecked();
    expect(ask).toHaveAccessibleDescription('Guests wait until you let them in.');
    expect(screen.getByRole('radio', { name: 'Nobody new' })).toBeChecked();

    fireEvent.click(ask);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ locked: false, waitingRoom: true });
    expect(ask).not.toBeChecked();
  });

  it('is not marked while people walk in, and asks for the waiting room', () => {
    const onChange = vi.fn();
    render(<RoomAccess access={{ locked: false, waitingRoom: false, passcode: false, waiting: [] }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Ask me first' }));
    expect(onChange).toHaveBeenCalledWith({ locked: false, waitingRoom: true });
    fireEvent.click(screen.getByRole('radio', { name: 'Nobody new' }));
    expect(onChange).toHaveBeenLastCalledWith({ locked: true });
  });
});

describe('KnockNotice', () => {
  it('draws a knock for a waiting person, and its buttons answer with the id', async () => {
    const onAdmit = vi.fn();
    const { container } = render(<KnockNotice role="host" waiting={[person()]} onAdmit={onAdmit} />);

    expect(notice('knock')).toHaveTextContent('Wanda wants to join');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Let in Wanda' }));
    expect(onAdmit).toHaveBeenLastCalledWith('w-1', true);
    fireEvent.click(screen.getByRole('button', { name: 'Refuse Wanda' }));
    expect(onAdmit).toHaveBeenLastCalledWith('w-1', false);
    expect(onAdmit).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Let in Wanda' })).toHaveTextContent(/^Let in$/);
    expect(screen.getByRole('button', { name: 'Refuse Wanda' })).toHaveTextContent(/^Refuse$/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('names a person with no name Guest, and a producer or a Present-only device as the People panel does', () => {
    const { container } = render(
      <KnockNotice
        role="host"
        waiting={[
          person({ peerId: 'a', displayName: '' }),
          person({ peerId: 'b', displayName: 'Pia Moss', role: 'producer' }),
          person({ peerId: 'c', displayName: 'Cam', companion: true }),
        ]}
        onAdmit={vi.fn()}
      />
    );
    // The initials before each title are the person's own, never the label's "(Producer)".
    expect(Array.from(container.querySelectorAll('[data-kind="knock"]')).map((n) => n.textContent)).toEqual([
      'GGuest wants to joinLet inRefuse',
      'PMPia Moss (Producer) wants to joinLet inRefuse',
      'CCam · Present only wants to joinLet inRefuse',
    ]);
    expect(screen.getByRole('button', { name: 'Let in Pia Moss (Producer)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refuse Guest' })).toBeInTheDocument();
  });

  it('draws three rows and “and 2 more waiting” for five people, none of them a live region', () => {
    const five = Array.from({ length: 5 }, (_, i) => person({ peerId: `w-${i}`, displayName: `W${i}` }));
    render(<KnockNotice role="host" waiting={five} onAdmit={vi.fn()} />);
    expect(screen.getAllByRole('button', { name: /^Let in ./ })).toHaveLength(3);
    expect(screen.getByText('and 2 more waiting')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Let in W3' })).toBeNull();
    expect(screen.getByText('and 2 more waiting')).not.toHaveAttribute('role');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says nothing about more when three or fewer wait, and draws nothing when nobody does', () => {
    const three = Array.from({ length: 3 }, (_, i) => person({ peerId: `w-${i}`, displayName: `W${i}` }));
    const { container, rerender } = render(<KnockNotice role="host" waiting={three} onAdmit={vi.fn()} />);
    expect(screen.queryByText(/more waiting/)).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Let in ./ })).toHaveLength(3);

    rerender(<KnockNotice role="host" waiting={[]} onAdmit={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('draws nothing while the people are listed elsewhere, the count included, and still says them', () => {
    const five = Array.from({ length: 5 }, (_, i) => person({ peerId: `w-${i}`, displayName: `W${i}` }));
    const page = (listed: boolean) => (
      <>
        <KnockNotice role="host" waiting={five} onAdmit={vi.fn()} listed={listed} />
        <Announcer />
      </>
    );
    const { rerender } = render(page(true));
    expect(document.querySelector('[data-kind]')).toBeNull();
    expect(liveRegion().textContent).toBe('W0, W1, W2, W3, W4 want to join');
    rerender(page(false));
    expect(screen.getByText('and 2 more waiting')).toBeInTheDocument();
  });

  it('draws nothing for a guest', () => {
    const { container } = render(<KnockNotice role="guest" waiting={[person()]} onAdmit={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('KnockNotice speaks each knock once', () => {
  const wanda = person();
  const bo = person({ peerId: 'w-2', displayName: 'Bo' });
  const noName = person({ peerId: 'w-3', displayName: '' });
  const page = (role: 'host' | 'guest' | null, waiting: WaitingPerson[], heard?: Set<string>) => (
    <>
      <KnockNotice role={role} waiting={waiting} heard={heard} onAdmit={vi.fn()} />
      <Announcer />
    </>
  );

  it('says "<name> wants to join", politely, for a person who knocks, and for no one it has already said', async () => {
    const { rerender } = render(page('host', []));
    const said = spoken();
    expect(liveRegion()).toBeEmptyDOMElement();

    rerender(page('host', [wanda]));
    rerender(page('host', [person()]));
    expect(said()).toEqual(['Wanda wants to join']);
    await laterTick();

    rerender(page('host', [wanda, bo]));
    rerender(page('host', [bo]));
    expect(said()).toEqual(['Wanda wants to join', 'Bo wants to join']);
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
  });

  it('says the people who knock in the same update in one announcement, by the names the notices show', () => {
    const { rerender } = render(page('host', []));
    const said = spoken();
    rerender(
      page('host', [
        noName,
        person({ peerId: 'w-4', displayName: 'Pia', role: 'producer' }),
        person({ peerId: 'w-5', displayName: 'Cam', companion: true }),
      ])
    );
    expect(said()).toEqual(['Guest, Pia (Producer), Cam · Present only want to join']);
    expect(liveRegion().textContent).toBe('Guest, Pia (Producer), Cam · Present only want to join');
  });

  it('says the people who are already waiting when it first draws', () => {
    render(<Announcer />);
    const said = spoken();
    render(<KnockNotice role="host" waiting={[wanda, bo]} onAdmit={vi.fn()} />);
    expect(said()).toEqual(['Wanda, Bo want to join']);
  });

  it('goes by the peer id: a person who knocks again under a new id is said again', async () => {
    const { rerender } = render(page('host', []));
    const said = spoken();
    rerender(page('host', [wanda]));
    rerender(page('host', []));
    await laterTick();
    rerender(page('host', [person({ peerId: 'w-9' })]));
    expect(said()).toEqual(['Wanda wants to join', `Wanda wants to join${NBSP}`]);
  });

  it('keeps a set of its own when none is given, which a notice mounted afresh does not have', () => {
    const { unmount } = render(page('host', [wanda]));
    expect(liveRegion().textContent).toBe('Wanda wants to join');
    unmount();

    render(page('host', [wanda]));
    expect(liveRegion().textContent).toBe('Wanda wants to join');
  });

  it('shares what it has said with the next notice given the same set: the call replacing the screen', async () => {
    render(<Announcer />);
    const said = spoken();
    const heard = new Set<string>();

    const door = render(<KnockNotice role="host" waiting={[wanda, bo]} heard={heard} onAdmit={vi.fn()} />);
    expect(said()).toEqual(['Wanda, Bo want to join']);
    door.unmount();
    await laterTick();

    const call = render(<KnockNotice role="host" waiting={[bo]} heard={heard} onAdmit={vi.fn()} />);
    expect(said()).toEqual(['Wanda, Bo want to join']);
    call.rerender(<KnockNotice role="host" waiting={[bo, noName]} heard={heard} onAdmit={vi.fn()} />);
    expect(said()).toEqual(['Wanda, Bo want to join', 'Guest wants to join']);
  });

  it('says nothing for a guest, however many wait, and says them once the role is host', () => {
    const { rerender } = render(page('guest', [wanda, bo]));
    expect(liveRegion()).toBeEmptyDOMElement();
    expect(liveRegion('assertive')).toBeEmptyDOMElement();

    rerender(page(null, [wanda, bo]));
    expect(liveRegion()).toBeEmptyDOMElement();

    const said = spoken();
    rerender(page('host', [wanda, bo]));
    expect(said()).toEqual(['Wanda, Bo want to join']);
  });
});

describe('CallStage and the notice', () => {
  const stage = {
    phase: 'in-call' as const,
    localStream: null,
    remoteStream: null,
    remotePeers: [],
    remoteScreenStream: null,
    localScreenStream: null,
    localName: 'Ana',
    peerName: 'Bo',
    hostName: null,
    screenSharing: false,
    canRecord: false,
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
  const access = { locked: false, waitingRoom: true, passcode: false, waiting: [person()] };

  it('draws the row for a host, and passes the answer on', () => {
    const onAdmit = vi.fn();
    render(<CallStage {...stage} role="host" roomAccess={access} onAdmit={onAdmit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Let in Wanda' }));
    expect(onAdmit).toHaveBeenCalledWith('w-1', true);
  });

  it('draws the row during a take too', () => {
    render(<CallStage {...stage} role="host" phase="recording" roomAccess={access} onAdmit={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Refuse Wanda' })).toBeInTheDocument();
  });

  it('draws no row for a guest, and says nothing about the people who wait', () => {
    render(
      <>
        <CallStage {...stage} role="guest" roomAccess={access} onAdmit={vi.fn()} />
        <Announcer />
      </>
    );
    expect(screen.queryByText(/wants to join/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Let in Wanda' })).toBeNull();
    expect(liveRegion()).toBeEmptyDOMElement();
    expect(liveRegion('assertive')).toBeEmptyDOMElement();
  });

  it('says a person at the door once to the host, and the row it draws is not a live region', () => {
    render(
      <>
        <CallStage {...stage} role="host" roomAccess={access} onAdmit={vi.fn()} />
        <Announcer />
      </>
    );
    expect(liveRegion().textContent).toBe('Wanda wants to join');
    const row = notice('knock');
    expect(row).toHaveTextContent('Wanda wants to join');
    expect(screen.getByTestId('notice-tray').contains(row)).toBe(true);
    expect(row.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
  });

  it('hands the set of heard knocks to its notice, so people it holds are not said again', () => {
    const heard = new Set(['w-1']);
    render(
      <>
        <CallStage {...stage} role="host" roomAccess={access} onAdmit={vi.fn()} heardKnocks={heard} />
        <Announcer />
      </>
    );
    expect(screen.getByRole('button', { name: 'Let in Wanda' })).toBeInTheDocument();
    expect(liveRegion()).toBeEmptyDOMElement();
  });

  it('draws no row when nobody waits', () => {
    render(<CallStage {...stage} role="host" roomAccess={{ ...access, waiting: [] }} onAdmit={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Let in ./ })).toBeNull();
  });

  const hostInCall = {
    phase: 'in-call',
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
    syncReportUrl: null,
    chaptersUrl: null,
    backupBlobUrl: null,
    wavBackupBlobUrl: null,
    drained: true,
    sidecarFiles: null,
  };
  const hostWaiting = {
    phase: 'waiting',
    door: null,
    role: 'host',
    companion: false,
    localStream: null,
    localName: 'Ana',
    connectionWarning: null,
    links: {},
    takes: [],
    remotePeers: [],
    remoteStream: null,
  };

  it('is reached from the call screen: RoomView hands the host’s answer to admitPeer', () => {
    const admitPeer = vi.fn();
    fake = { state: { ...hostInCall, access }, hook: { admitPeer } };
    render(<RoomView slug="abc-defg-hij" />);
    fireEvent.click(screen.getByRole('button', { name: 'Refuse Wanda' }));
    expect(admitPeer).toHaveBeenCalledWith('w-1', false);
  });

  it('says each person at the door once: two knock, one is let in, and the call replaces the waiting screen', async () => {
    const wanda = person();
    const bo = person({ peerId: 'w-2', displayName: 'Bo' });
    const at = (...waiting: WaitingPerson[]) => ({ ...access, waiting });

    render(<Announcer />);
    const said = spoken();
    fake = { state: { ...hostWaiting, access: at(wanda) }, hook: {} };
    const room = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Invite your guests' })).toBeInTheDocument();
    expect(screen.queryByText(/The host (may record|records) this call/)).toBeNull();
    expect(said()).toEqual(['Wanda wants to join']);
    await laterTick();

    fake.state = { ...hostWaiting, access: at(wanda, bo) };
    room.rerender(<RoomView slug="abc-defg-hij" />);
    expect(said()).toEqual(['Wanda wants to join', 'Bo wants to join']);
    await laterTick();

    fake.state = { ...hostInCall, access: at(bo) };
    room.rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByRole('heading', { name: 'Invite your guests' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Refuse Bo' })).toBeInTheDocument();
    expect(said()).toEqual(['Wanda wants to join', 'Bo wants to join']);

    fake.state = {
      ...hostInCall,
      access: at(bo, person({ peerId: 'w-3', displayName: 'Cy' }), person({ peerId: 'w-4', displayName: 'Dee' })),
    };
    room.rerender(<RoomView slug="abc-defg-hij" />);
    expect(said()).toEqual(['Wanda wants to join', 'Bo wants to join', 'Cy, Dee want to join']);
    expect(liveRegion().textContent).toBe('Cy, Dee want to join');
  });

  describe('a knock in a hidden tab', () => {
    let hidden = false;
    let tones: number[] = [];
    // What the chime uses of Web Audio; each tone is its frequency, at the moment it starts.
    class ChimeContext {
      currentTime = 0;
      destination = {};
      resume = () => Promise.resolve();
      close = () => Promise.resolve();
      createGain = () => ({ gain: { value: 0, setValueAtTime: vi.fn() }, connect: vi.fn() });
      createOscillator = () => {
        const osc = {
          type: 'sine',
          frequency: { value: 0 },
          connect: vi.fn(),
          stop: vi.fn(),
          start: () => tones.push(osc.frequency.value),
        };
        return osc;
      };
    }
    const show = (visible: boolean) =>
      act(() => {
        hidden = !visible;
        document.dispatchEvent(new Event('visibilitychange'));
      });
    const at = (...waiting: WaitingPerson[]) => ({ ...access, waiting });
    const wanda = person();
    const bo = person({ peerId: 'w-2', displayName: 'Bo' });
    const cy = person({ peerId: 'w-3', displayName: 'Cy' });
    const dee = person({ peerId: 'w-4', displayName: 'Dee' });

    let room: ReturnType<typeof render> | null = null;

    beforeEach(() => {
      hidden = false;
      tones = [];
      room = null;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      vi.stubGlobal('AudioContext', ChimeContext);
    });
    afterEach(() => {
      Reflect.deleteProperty(document, 'hidden');
      vi.unstubAllGlobals();
    });

    async function knocks(hostState: Record<string, unknown>, ...waiting: WaitingPerson[]) {
      fake = { state: { ...hostState, access: at(...waiting) }, hook: {} };
      if (!room) room = render(<RoomView slug="abc-defg-hij" />);
      else room.rerender(<RoomView slug="abc-defg-hij" />);
      await act(async () => {});
    }

    it('chimes once per run of new knocks and names them in the title: two knock, one is let in, the call replaces the screen', async () => {
      hidden = true;
      await knocks(hostWaiting, wanda);
      expect(tones).toEqual([660]);
      expect(document.title).toBe('(1) Wanda wants to join');

      await knocks(hostWaiting, wanda, bo);
      expect(tones).toEqual([660, 660]);
      expect(document.title).toBe('(2) 2 people want to join');

      await knocks(hostInCall, bo);
      expect(screen.getByRole('button', { name: 'Refuse Bo' })).toBeInTheDocument();
      expect(tones).toEqual([660, 660]);
      expect(document.title).toBe('(1) Bo wants to join');

      await knocks(hostInCall, bo, cy, dee);
      expect(tones).toEqual([660, 660, 660]);
      expect(document.title).toBe('(3) 3 people want to join');

      show(true);
      expect(document.title).toBe('In a call · openMeet');
    });

    it('chimes also while the list in People draws them', async () => {
      hidden = true;
      render(<KnockNotice role="host" waiting={[wanda]} onAdmit={vi.fn()} listed />);
      await act(async () => {});
      expect(tones).toEqual([660]);
    });

    it('never chimes in a visible tab, nor when that tab is hidden later', async () => {
      await knocks(hostWaiting, wanda);
      await knocks(hostWaiting, wanda, bo);
      await knocks(hostInCall, bo, cy);
      expect(document.title).toBe('In a call · openMeet');
      show(false);
      await act(async () => {});
      expect(tones).toEqual([]);
      expect(document.title).toBe('(2) 2 people want to join');
    });

    it('never chimes for a guest whose call holds a waiting list', async () => {
      hidden = true;
      render(<CallStage {...stage} role="guest" roomAccess={at(wanda, bo)} onAdmit={vi.fn()} />);
      await act(async () => {});
      expect(tones).toEqual([]);
    });
  });

  it('tells the host on the waiting screen whether guests wait at the door', () => {
    fake = { state: { ...hostWaiting, access: { ...access, waiting: [] } }, hook: {} };
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('They appear here as soon as they join. Guests wait until you let them in.')).toBeInTheDocument();

    fake.state = { ...hostWaiting, access: { ...access, waitingRoom: false, waiting: [] } };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('They appear here as soon as they join.')).toBeInTheDocument();
  });
});
