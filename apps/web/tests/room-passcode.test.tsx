import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act, within } from '@testing-library/react';
import { isServerMessage, isClientMessage, type ServerMessage } from '@openmeet/protocol';
import { RoomView } from '@/components/RoomView';
import { RoomAccess } from '@/components/RoomAccess';
import { PasscodeForm } from '@/components/PasscodeForm';
import { Icon } from '@/components/Icon';
import { useRoom } from '@/hooks/useRoom';
import { readRoomAccess } from '@/lib/room-access';
import { axe } from './helpers/axe';

/**
 * The room passcode as the page sees it. The network (signal, peer, REST) is
 * replaced for the hook and the screens; the client of the signalling socket
 * is tested on its own against a fake socket.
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

vi.mock('@/lib/signal', async () => {
  const actual = await vi.importActual<typeof import('@/lib/signal')>('@/lib/signal');
  return {
    ...actual,
    SignalClient: vi.fn().mockImplementation((opts: { onFatalClose?: (code: number, reason: string) => void }) => {
      fatalClose = opts.onFatalClose ?? null;
      return {
        connect: vi.fn(),
        close: vi.fn(),
        reconnect: vi.fn(),
        send: vi.fn((m: unknown) => sent.push(m)),
        rejoin: vi.fn((passcode: string) => sent.push({ rejoin: passcode })),
        on: vi.fn((type: string, h: (m: unknown) => void) => {
          (handlers[type] ??= []).push(h);
        }),
      };
    }),
  };
});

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

const { SignalClient: RealSignalClient } = await vi.importActual<typeof import('@/lib/signal')>('@/lib/signal');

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

beforeEach(() => {
  handlers = {};
  sent = [];
  fatalClose = null;
  fake = null;
});

class FakeWS {
  static instances: FakeWS[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeWS.instances.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close() {
    this.readyState = 3;
  }
  fireOpen() {
    this.readyState = 1;
    this.onopen?.();
  }
  fireMessage(m: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  fireClose(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code, reason: '' });
  }
  joins() {
    return this.sent.map((s) => JSON.parse(s) as Record<string, unknown>).filter((m) => m.type === 'join');
  }
}

describe('SignalClient and the passcode', () => {
  beforeEach(() => {
    FakeWS.instances = [];
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const client = () =>
    new RealSignalClient({
      slug: 'xyz-abcd-pqr',
      wsBase: 'ws://localhost:8787',
      displayName: 'Alice',
      userAgent: 'ua',
      clientId: 'tab-1',
      wsFactory: () => new FakeWS() as unknown as WebSocket,
    });

  it('sends a first join with no passcode, and rejoin sends a join with it on the open socket', () => {
    const c = client();
    c.connect();
    const ws = FakeWS.instances[0]!;
    ws.fireOpen();
    expect(ws.joins()).toEqual([{ type: 'join', displayName: 'Alice', userAgent: 'ua', clientId: 'tab-1' }]);

    c.rejoin('tuesday7');
    expect(ws.joins()).toHaveLength(2);
    expect(ws.joins()[1]).toEqual({
      type: 'join',
      displayName: 'Alice',
      userAgent: 'ua',
      clientId: 'tab-1',
      passcode: 'tuesday7',
    });
    c.close();
  });

  it('carries the passcode in the join of a reconnect', () => {
    const c = client();
    c.connect();
    FakeWS.instances[0]!.fireOpen();
    c.rejoin('tuesday7');
    FakeWS.instances[0]!.fireClose();
    vi.advanceTimersByTime(60_000);
    const second = FakeWS.instances[1]!;
    second.fireOpen();
    expect(second.joins()[0]).toMatchObject({ type: 'join', passcode: 'tuesday7' });
    c.close();
  });

  it('forgets the passcode when the Room asks for one again, so a wrong one is not sent twice', () => {
    const c = client();
    c.connect();
    const first = FakeWS.instances[0]!;
    first.fireOpen();
    c.rejoin('wrong-one');
    first.fireMessage({ type: 'door', state: 'passcode', wrong: true });
    first.fireClose();
    vi.advanceTimersByTime(60_000);
    const second = FakeWS.instances[1]!;
    second.fireOpen();
    expect(second.joins()[0]).not.toHaveProperty('passcode');
    c.close();
  });

  it('keeps the passcode through a door that says waiting', () => {
    const c = client();
    c.connect();
    const first = FakeWS.instances[0]!;
    first.fireOpen();
    c.rejoin('tuesday7');
    first.fireMessage({ type: 'door', state: 'waiting' });
    first.fireClose();
    vi.advanceTimersByTime(60_000);
    const second = FakeWS.instances[1]!;
    second.fireOpen();
    expect(second.joins()[0]).toMatchObject({ passcode: 'tuesday7' });
    c.close();
  });
});

describe('the passcode in the protocol guards and readRoomAccess', () => {
  it('knows both door states and a join and room-access that carry a passcode', () => {
    expect(isServerMessage({ type: 'door', state: 'passcode', wrong: true })).toBe(true);
    expect(isClientMessage({ type: 'room-access', passcode: null })).toBe(true);
    expect(isClientMessage({ type: 'join', displayName: 'A', userAgent: 'u', passcode: 'tuesday7' })).toBe(true);
  });

  it('reads a passcode only from a message that says passcode: true', () => {
    expect(readRoomAccess({ locked: false, waitingRoom: false, passcode: true, waiting: [] }).passcode).toBe(true);
    for (const v of [false, 1, 'true', null, undefined, ['x'], 'tuesday7']) {
      expect(readRoomAccess({ passcode: v }).passcode).toBe(false);
    }
    expect(readRoomAccess(null).passcode).toBe(false);
  });
});

describe('the passcode in the hook', () => {
  it('maps the two door messages to two states, and role-assigned clears them', async () => {
    const result = await joinAs();
    emit('door', { type: 'door', state: 'passcode' });
    expect(result.current.state.door).toBe('passcode');
    emit('door', { type: 'door', state: 'passcode', wrong: true });
    expect(result.current.state.door).toBe('wrong-passcode');
    emit('door', { type: 'door', state: 'passcode', wrong: 'yes' });
    expect(result.current.state.door).toBe('passcode');
    emit('door', { type: 'door', state: 'passcode', wrong: true });
    emit('role-assigned', { type: 'role-assigned', role: 'guest', peerId: 'p-me', ordinal: 2, peers: [], recording: false });
    expect(result.current.state.door).toBeNull();
  });

  it('sends the passcode through the socket with sendPasscode', async () => {
    const result = await joinAs();
    sent = [];
    act(() => result.current.sendPasscode('tuesday7'));
    expect(sent).toEqual([{ rejoin: 'tuesday7' }]);
  });

  it('sends room-access with a passcode, or null', async () => {
    const result = await joinAs();
    emit('role-assigned', { type: 'role-assigned', role: 'host', peerId: 'p-me', ordinal: 2, peers: [], recording: false });
    sent = [];
    act(() => result.current.setRoomAccess({ passcode: 'tuesday7' }));
    act(() => result.current.setRoomAccess({ passcode: null }));
    expect(sent).toEqual([
      { type: 'room-access', passcode: 'tuesday7' },
      { type: 'room-access', passcode: null },
    ]);
  });

  it('keeps whether the host set a passcode', async () => {
    const result = await joinAs();
    emit('role-assigned', { type: 'role-assigned', role: 'host', peerId: 'p-me', ordinal: 2, peers: [], recording: false });
    emit('room-access', { type: 'room-access', locked: false, waitingRoom: false, passcode: true, waiting: [] });
    expect(result.current.state.access?.passcode).toBe(true);
  });

  it('reads the refusal of a room whose passcode was tried too often', async () => {
    const result = await joinAs();
    emit('door', { type: 'door', state: 'passcode', wrong: true });
    act(() => fatalClose!(4008, 'passcode'));
    expect(result.current.state.phase).toBe('refused');
    expect(result.current.state.refusal).toBe('passcode');
    expect(result.current.state.door).toBeNull();
  });
});

describe('the screens of a person asked for a passcode', () => {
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
    it(`draws the form, with the focus in the field and no spinner, in the ${phase} phase`, async () => {
      fake = { state: { ...baseState, phase, door: 'passcode' }, hook: {} };
      const { container } = render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByRole('heading', { name: 'Enter the room passcode' })).toBeInTheDocument();
      expect(screen.getByText('The host gave you this with the link.')).toBeInTheDocument();
      expect(screen.queryByText(/This room needs a passcode|Ask the host for it/)).toBeNull();
      const field = screen.getByLabelText('Passcode');
      expect(field).toHaveAttribute('type', 'password');
      expect(field).toHaveAttribute('aria-invalid', 'false');
      expect(field).not.toHaveAttribute('aria-describedby');
      expect(field).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Join' })).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('button', { name: 'Show passcode' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Leave' })).toBeInTheDocument();
      expect(screen.getByText('The host may record this call')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(container.querySelector('.animate-spin')).toBeNull();
      expect(await axe(container)).toHaveNoViolations();
    });
  }

  it('draws the field, then Join, then Leave', () => {
    fake = { state: { ...baseState, phase: 'connecting', door: 'passcode' }, hook: {} };
    render(<RoomView slug="abc-defg-hij" />);
    const order = [
      screen.getByLabelText('Passcode'),
      screen.getByRole('button', { name: 'Join' }),
      screen.getByRole('button', { name: 'Leave' }),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('draws no badge for a producer at the door', () => {
    window.history.replaceState({}, '', '/r/abc-defg-hij/?producer=1');
    try {
      fake = { state: { ...baseState, role: null, phase: 'connecting', door: 'passcode' }, hook: {} };
      render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByRole('heading', { name: 'Enter the room passcode' })).toBeInTheDocument();
      expect(screen.queryByText(/The host (may record|records) this call/)).toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('draws the guest’s badge for a person whose role is not given yet, with no producer link', () => {
    fake = { state: { ...baseState, role: null, phase: 'connecting', door: 'passcode' }, hook: {} };
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByText('The host may record this call')).toBeInTheDocument();
  });

  it('says the passcode did not work after a wrong one, with the field emptied, focused and marked', async () => {
    fake = { state: { ...baseState, phase: 'connecting', door: 'wrong-passcode' }, hook: {} };
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/^That passcode didn’t work\. Try again\.$/);
    expect(alert.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    const field = screen.getByLabelText('Passcode');
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field.getAttribute('aria-describedby')).toBe(alert.id);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('hands what was typed to sendPasscode', () => {
    const sendPasscode = vi.fn();
    fake = { state: { ...baseState, phase: 'connecting', door: 'passcode' }, hook: { sendPasscode } };
    render(<RoomView slug="abc-defg-hij" />);
    fireEvent.change(screen.getByLabelText('Passcode'), { target: { value: 'tuesday7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(sendPasscode).toHaveBeenCalledTimes(1);
    expect(sendPasscode).toHaveBeenCalledWith('tuesday7');
  });

  it('does not draw the form while the host is asked to let the person in', () => {
    fake = { state: { ...baseState, phase: 'connecting', door: 'waiting' }, hook: {} };
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByLabelText('Passcode')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Waiting for the host to let you in' })).toBeInTheDocument();
  });

  for (const phase of ['in-call', 'recording']) {
    it(`keeps the call screen of a person in the ${phase} phase, with no field`, () => {
      fake = {
        state: {
          ...baseState,
          phase,
          door: 'passcode',
          remoteScreenStream: null,
          localScreenStream: null,
          screenSharing: false,
          peerRecording: false,
          capabilities: {},
          finalizingGuests: [],
          markers: [],
          summary: null,
          syncReportUrl: null,
          chaptersUrl: null,
          drained: true,
          sidecarFiles: null,
          access: null,
        },
        hook: {},
      };
      render(<RoomView slug="abc-defg-hij" />);
      expect(screen.queryByLabelText('Passcode')).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Enter the room passcode' })).toBeNull();
    });
  }

  describe('too many wrong tries', () => {
    const lockedOut = { ...baseState, phase: 'refused', refusal: 'passcode', door: null };
    // The 48 px chip around the key icon, found by the key's own path.
    const keyGlyph = (root: HTMLElement) => {
      const { container, unmount } = render(<Icon name="key" />);
      const d = container.querySelector('path')!.getAttribute('d');
      unmount();
      const path = Array.from(root.querySelectorAll('path')).find((p) => p.getAttribute('d') === d);
      return path?.closest('svg')?.parentElement ?? null;
    };
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'clipboard');
      window.history.replaceState({}, '', '/');
    });

    it('says so with the key glyph, a message for the host to copy, Try again and Leave', async () => {
      fake = { state: lockedOut, hook: {} };
      const { container } = render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByRole('heading', { level: 1, name: 'Too many wrong tries' })).toBeInTheDocument();
      expect(screen.getByText('Ask the host to send the passcode again, then try once more.')).toBeInTheDocument();
      expect(screen.queryByText(/Too many wrong passcodes|Wait ten minutes/)).toBeNull();
      const mark = keyGlyph(container)!;
      expect(mark).toHaveAttribute('aria-hidden', 'true');
      expect(mark).toHaveClass('size-12');
      const copy = screen.getByRole('button', { name: 'Copy a message for the host' });
      expect(copy).toHaveClass('min-h-12', 'bg-primary');
      expect(copy.querySelector('svg')).not.toBeNull();
      const again = screen.getByRole('button', { name: 'Try again' });
      expect(again).toHaveClass('min-h-12', 'bg-transparent');
      const leave = screen.getByRole('link', { name: 'Leave' });
      expect(leave).toHaveAttribute('href', '/');
      expect(leave).toHaveClass('underline', 'text-fg-2');
      expect(screen.queryByRole('link', { name: 'Back to home' })).toBeNull();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('copies the locked-out message with the room link, no query and no passcode, and says Copied', async () => {
      window.history.replaceState({}, '', '/r/abc-defg-hij/?producer=1');
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      fake = { state: lockedOut, hook: {} };
      render(<RoomView slug="abc-defg-hij" />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy a message for the host' }));
      });
      expect(writeText).toHaveBeenCalledWith(
        `Hi, I’m Bo. I typed the passcode for ${location.origin}/r/abc-defg-hij/ wrong too many times. Could you send it to me again?`
      );
      expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    });

    it('says it could not copy when the browser refuses', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: () => Promise.reject(new Error('denied')) },
        configurable: true,
      });
      fake = { state: lockedOut, hook: {} };
      render(<RoomView slug="abc-defg-hij" />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy a message for the host' }));
      });
      expect(screen.getByRole('button', { name: 'Couldn’t copy' })).toBeInTheDocument();
    });

    it('keeps its words and its key off the other refusals', async () => {
      fake = { state: { ...lockedOut, refusal: 'locked' }, hook: {} };
      const { container } = render(<RoomView slug="abc-defg-hij" />);
      expect(screen.getByRole('heading', { name: 'This room is locked' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Leave' })).toHaveAttribute('href', '/');
      expect(screen.queryByText(/passcode/)).toBeNull();
      expect(keyGlyph(container)).toBeNull();
      expect(await axe(document.body)).toHaveNoViolations();
    });
  });
});

describe('PasscodeForm', () => {
  it('submits what was typed, empties the field and keeps the focus in it', () => {
    const onSubmit = vi.fn();
    render(<PasscodeForm wrong={false} onSubmit={onSubmit} />);
    const field = screen.getByLabelText('Passcode');
    expect(field).toHaveAttribute('maxlength', '64');
    expect(field).toHaveAttribute('autocomplete', 'off');
    fireEvent.change(field, { target: { value: 'tuesday7' } });
    expect(screen.getByRole('button', { name: 'Join' })).not.toHaveAttribute('aria-disabled');
    screen.getByRole('button', { name: 'Join' }).focus();
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('tuesday7');
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
  });

  it('submits on Enter, and does not submit an empty field, by Join or by Enter', () => {
    const onSubmit = vi.fn();
    render(<PasscodeForm wrong={false} onSubmit={onSubmit} />);
    const field = screen.getByLabelText('Passcode');
    fireEvent.submit(field.closest('form')!);
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'tuesday7' } });
    fireEvent.submit(field.closest('form')!);
    expect(onSubmit).toHaveBeenCalledWith('tuesday7');
  });

  it('has a full-width, 48 px primary Join that submits the form', () => {
    render(<PasscodeForm wrong={false} onSubmit={vi.fn()} />);
    const join = screen.getByRole('button', { name: 'Join' });
    expect(join).toHaveAttribute('type', 'submit');
    expect(join).toHaveClass('min-h-12', 'w-full');
  });

  it('shows the passcode only when asked, and hides it again', async () => {
    const { container } = render(
      <div className="theme-dark">
        <PasscodeForm wrong={false} onSubmit={vi.fn()} />
      </div>
    );
    const field = screen.getByLabelText('Passcode');
    expect(field).toHaveAttribute('type', 'password');
    const show = screen.getByRole('button', { name: 'Show passcode' });
    expect(show).toHaveAttribute('type', 'button');
    expect(show).toHaveTextContent(/^Show$/);
    expect(show).toHaveClass('min-h-8', 'bg-transparent');
    // On a phone with large text the word took the whole field.
    expect(within(show).getByText('Show')).toHaveClass('max-[20rem]:hidden');

    fireEvent.click(show);
    expect(field).toHaveAttribute('type', 'text');
    const hide = screen.getByRole('button', { name: 'Hide passcode' });
    expect(hide).toHaveTextContent(/^Hide$/);
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(hide);
    expect(field).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Show passcode' })).toBeInTheDocument();
  });

  it('draws the visibility icon for Show and visibility_off for Hide', () => {
    const { container: icons } = render(<Icon name="visibility" />);
    const { container: offIcons } = render(<Icon name="visibility_off" />);
    const path = (root: Element) => root.querySelector('path')?.getAttribute('d');
    render(<PasscodeForm wrong={false} onSubmit={vi.fn()} />);
    const show = screen.getByRole('button', { name: 'Show passcode' });
    expect(path(show)).toBe(path(icons));
    fireEvent.click(show);
    expect(path(screen.getByRole('button', { name: 'Hide passcode' }))).toBe(path(offIcons));
  });
});

describe('Passcode in the People panel', () => {
  const none = { locked: false, waitingRoom: false, passcode: false, waiting: [] };
  const flip = () => fireEvent.click(screen.getByRole('switch', { name: 'Ask guests for a passcode' }));

  it('shows a field and a Set passcode button, off under six characters, once the switch is on', () => {
    const onChange = vi.fn();
    render(<RoomAccess access={none} onChange={onChange} />);
    flip();
    const field = screen.getByLabelText('Passcode');
    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveAttribute('maxlength', '64');
    expect(field).toHaveAttribute('autocomplete', 'off');
    expect(field).toHaveAccessibleDescription(
      '6 to 64 characters. Guests type it before they join. openMeet can’t show it again, so keep a copy.'
    );
    expect(screen.queryByRole('button', { name: 'Remove passcode' })).toBeNull();

    const set = screen.getByRole('button', { name: 'Set passcode' });
    fireEvent.change(field, { target: { value: 'abcde' } });
    expect(set).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(set);
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: 'abcdef' } });
    expect(set).not.toHaveAttribute('aria-disabled');
    fireEvent.click(set);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ passcode: 'abcdef' });
  });

  it('keeps showing the field after a click, until the Room says a passcode is set, and then empties it', () => {
    const { rerender } = render(<RoomAccess access={none} onChange={vi.fn()} />);
    flip();
    fireEvent.change(screen.getByLabelText('Passcode'), { target: { value: 'abcdef' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set passcode' }));
    expect(screen.getByLabelText('Passcode')).toHaveValue('abcdef');

    rerender(<RoomAccess access={{ ...none, passcode: true }} onChange={vi.fn()} />);
    expect(screen.queryByLabelText('Passcode')).toBeNull();
    rerender(<RoomAccess access={none} onChange={vi.fn()} />);
    expect(screen.queryByLabelText('Passcode')).toBeNull();
    flip();
    expect(screen.getByLabelText('Passcode')).toHaveValue('');
  });

  it('says a passcode is set, and Remove passcode asks for null', () => {
    const onChange = vi.fn();
    render(<RoomAccess access={{ ...none, passcode: true }} onChange={onChange} />);
    expect(screen.getByText('A passcode is set. openMeet can’t show it again.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Passcode')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set passcode' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove passcode' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ passcode: null });
    expect(screen.getByText('A passcode is set. openMeet can’t show it again.')).toBeInTheDocument();
  });
});
