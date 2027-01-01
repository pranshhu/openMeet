import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { WaitingPerson } from '@openmeet/protocol';
import { RoomView } from '@/components/RoomView';
import { WaitingRoom } from '@/components/WaitingRoom';
import { CallStage } from '@/components/CallStage';
import { axe } from './helpers/axe';
import { notice } from './helpers/notices';

/**
 * What a host sees while alone: the people at the door and the room controls,
 * on the waiting screen and in the People panel. RoomView is drawn with the
 * hook replaced by a fixed state.
 */

let state: Record<string, unknown>;
let hook: Record<string, unknown>;

vi.mock('@/hooks/useRoom', () => ({
  useRoom: () => ({ state, join: vi.fn(), leave: vi.fn(), setMic: vi.fn(), setCam: vi.fn(), ...hook }),
}));

const stream = Object.assign(new EventTarget(), {
  getTracks: () => [],
  getAudioTracks: () => [],
  getVideoTracks: () => [],
}) as unknown as MediaStream;

const person = (over: Partial<WaitingPerson> = {}): WaitingPerson => ({
  peerId: 'w-1',
  displayName: 'Wanda',
  role: 'guest',
  ...over,
});

const access = (waiting: WaitingPerson[] = [person()]) => ({ locked: false, waitingRoom: true, passcode: false, waiting });

beforeEach(() => {
  hook = { admitPeer: vi.fn(), setRoomAccess: vi.fn() };
  state = {
    phase: 'waiting',
    door: null,
    role: 'host',
    companion: false,
    localStream: stream,
    localName: 'Ana',
    connectionWarning: null,
    links: {},
    takes: [],
    remotePeers: [],
    remoteStream: null,
    access: access(),
  };
});

describe('WaitingRoom extra', () => {
  const props = { role: 'host' as const, localStream: stream, localName: 'Ana', onLeave: vi.fn() };

  it('draws what it is given under the buttons', () => {
    render(<WaitingRoom {...props} extra={<p>Extra line</p>} />);
    const leave = screen.getByRole('button', { name: 'Leave' });
    const extra = screen.getByText('Extra line');
    expect(leave.compareDocumentPosition(extra) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(extra.closest('main')?.contains(leave)).toBe(true);
    expect(extra.parentElement).toHaveClass('items-center', 'lg:items-start');
  });

  it('has no extra container without it', () => {
    const { container } = render(<WaitingRoom {...props} />);
    const plain = container.querySelectorAll('*').length;
    const { container: withExtra } = render(<WaitingRoom {...props} extra={<p>Extra line</p>} />);
    // The line itself and the one container around it.
    expect(withExtra.querySelectorAll('*').length).toBe(plain + 2);
  });
});

describe.each(['waiting', 'peer-left'] as const)('a host alone, phase %s', (phase) => {
  beforeEach(() => {
    state.phase = phase;
  });

  it('sees who is waiting and the room controls, and answers them through the hook', async () => {
    const { container } = render(<RoomView slug="abc-defg-hij" />);

    expect(notice('knock')).toHaveTextContent('Wanda wants to join');
    // At the top, over the page: the tray belongs to the call.
    expect(screen.getByRole('main')).not.toContainElement(notice('knock'));
    expect(screen.queryByTestId('notice-tray')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
    expect(screen.getByRole('radio', { name: 'Ask me first' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Let Wanda in' }));
    expect(hook.admitPeer).toHaveBeenCalledWith('w-1', true);
    fireEvent.click(screen.getByRole('button', { name: 'Refuse Wanda' }));
    expect(hook.admitPeer).toHaveBeenLastCalledWith('w-1', false);

    // Wanda waits, so opening the door asks first.
    fireEvent.click(screen.getByRole('radio', { name: 'Anyone with the link' }));
    expect(hook.setRoomAccess).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Let in' }));
    expect(hook.setRoomAccess).toHaveBeenCalledWith({ locked: false, waitingRoom: false });
    fireEvent.click(screen.getByRole('radio', { name: 'Nobody new' }));
    expect(hook.setRoomAccess).toHaveBeenLastCalledWith({ locked: true });
  });

  it('shows the controls alone when nobody waits', () => {
    state.access = access([]);
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByText(/wants to join/)).toBeNull();
    expect(screen.getByRole('radiogroup', { name: 'Who can join' })).toBeInTheDocument();
    // No empty row between the header and the page.
    expect(screen.getByRole('banner').nextElementSibling).toBe(screen.getByRole('main'));
  });

  it('keeps the same picture while somebody knocks and after', () => {
    state.access = access([]);
    const { container, rerender } = render(<RoomView slug="abc-defg-hij" />);
    const video = container.querySelector('video');
    expect(video).not.toBeNull();
    for (const waiting of [[person()], []]) {
      state = { ...state, access: access(waiting) };
      rerender(<RoomView slug="abc-defg-hij" />);
      expect(screen.queryAllByText(/wants to join/)).toHaveLength(waiting.length);
      expect(container.querySelector('video')).toBe(video);
    }
  });

  it('shows a guest neither the rows nor the controls', () => {
    Object.assign(state, { role: 'guest', access: access() });
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.queryByText(/wants to join/)).toBeNull();
    expect(screen.queryByText('Who can join')).toBeNull();
    expect(screen.queryByRole('button', { name: /Let .* in/ })).toBeNull();
  });

  it('shows a host the Room has sent no access neither', () => {
    state.access = null;
    render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('button', { name: 'Copy invite message' })).toBeInTheDocument();
    expect(screen.queryByText(/wants to join/)).toBeNull();
    expect(screen.queryByText('Who can join')).toBeNull();
  });
});

describe('a host connecting', () => {
  it('sees the rows and the controls under the spinner’s note', async () => {
    state.phase = 'connecting';
    const { container } = render(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('heading', { name: 'Connecting to abc-defg-hij…' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    expect(screen.getByRole('button', { name: 'Let Wanda in' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Who can join' })).toBeInTheDocument();
  });
});

describe('the folder of a host alone', () => {
  const folderRow = () => screen.queryByRole('group', { name: 'Recordings save to' });
  afterEach(() => vi.unstubAllGlobals());
  /** A browser that can record and save. */
  const canSave = () => {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('showDirectoryPicker', () => {});
  };

  it.each(['waiting', 'connecting', 'peer-left'])('is there in phase %s, also before the Room has said its access', (phase) => {
    canSave();
    hook.chooseFolder = vi.fn();
    Object.assign(state, { phase, access: null, folderName: null, folderRefused: false });
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    expect(folderRow()).toHaveTextContent('Not chosen yet');
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    expect(hook.chooseFolder).toHaveBeenCalledTimes(1);

    // An alert about something else does not blame the folder.
    state = { ...state, folderName: 'Podcast', recordingError: 'The connection to the room was lost.' };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(folderRow()).toHaveTextContent('Podcast ready');
    expect(screen.queryByRole('alert')).toBeNull();
    state = { ...state, folderRefused: true };
    rerender(<RoomView slug="abc-defg-hij" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Permission to write to that folder was denied. Still using Podcast.');
  });

  it('is not there where nothing can be saved, on a present-only device and for a guest', () => {
    const { rerender } = render(<RoomView slug="abc-defg-hij" />);
    expect(folderRow()).toBeNull();
    canSave();
    for (const over of [{ companion: true }, { companion: false, role: 'guest' }]) {
      state = { ...state, ...over };
      rerender(<RoomView slug="abc-defg-hij" />);
      expect(folderRow()).toBeNull();
    }
  });
});

describe('CallStage with nobody else in the call', () => {
  const baseProps = {
    role: 'host' as const,
    phase: 'in-call' as const,
    localStream: null,
    remoteStream: null,
    remotePeers: [],
    remoteScreenStream: null,
    localScreenStream: null,
    localName: 'Ana',
    peerName: null,
    hostName: null,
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
    onMutePeer: vi.fn(),
    onRoomAccess: vi.fn(),
    onAdmit: vi.fn(),
  };

  it('offers People to a host with room access, and the panel holds their own row and the controls', () => {
    render(<CallStage {...baseProps} roomAccess={access([])} />);
    fireEvent.click(screen.getByRole('button', { name: 'People' }));
    const panel = screen.getByRole('tabpanel', { name: 'People' });
    expect(within(panel).getByRole('radiogroup', { name: 'Who can join' })).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'In the call · 1' })).toBeInTheDocument();
    expect(within(panel).getAllByRole('listitem')).toHaveLength(1);
  });

  it('offers no People button without room access', () => {
    render(<CallStage {...baseProps} />);
    expect(screen.queryByRole('button', { name: 'People' })).toBeNull();
  });

  it('says how many wait on the People button, open or not', () => {
    render(
      <CallStage
        {...baseProps}
        roomAccess={access([person(), person({ peerId: 'w-2', displayName: 'Walt' })])}
      />
    );
    const button = screen.getByRole('button', { name: 'People, 2 waiting to join' });
    expect(within(button).getByTestId('badge')).toHaveTextContent('2');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'People, 2 waiting to join' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('names the button People, with no dot, while nobody waits', () => {
    render(<CallStage {...baseProps} roomAccess={access([])} />);
    expect(within(screen.getByRole('button', { name: 'People' })).queryByTestId('badge')).toBeNull();
  });
});
