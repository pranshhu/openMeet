import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { RoomView } from '@/components/RoomView';
import type { useRoom } from '@/hooks/useRoom';
import { axe } from './helpers/axe';

/**
 * A phone shares its rear camera and everyone else leaves and comes back
 * meanwhile, so the Camera button is drawn anew. The network (signal, peer,
 * REST) is replaced; the hook, the screens and the media are the real ones.
 */

let room: ReturnType<typeof useRoom>;
let handlers: Record<string, ((m: unknown) => void)[]> = {};
let sent: { type: string; camOn?: boolean; screenSharing?: boolean }[] = [];
let peers: {
  opts: { onConnectionStateChange: (cs: RTCPeerConnectionState) => void };
  replaceCameraTrack: ReturnType<typeof vi.fn>;
}[] = [];

// The real hook, held so that a test can join without the lobby.
vi.mock('@/hooks/useRoom', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useRoom')>('@/hooks/useRoom');
  return { ...actual, useRoom: (slug: string) => (room = actual.useRoom(slug)) };
});

vi.mock('@/lib/api', () => ({
  getRoom: vi.fn().mockResolvedValue({ slug: 'abc-defg-hij', expires_at: Date.now() + 60_000 }),
  getTurnCred: vi.fn().mockResolvedValue({ urls: [], username: 'stub', credential: 'stub', ttl: 0 }),
  patchRecording: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/lib/host-token', () => ({ getHostToken: vi.fn().mockReturnValue(null), storeHostToken: vi.fn() }));

vi.mock('@/lib/signal', () => ({
  SignalClient: vi.fn().mockImplementation(() => ({
    connect: vi.fn(),
    close: vi.fn(),
    reconnect: vi.fn(),
    send: vi.fn((m) => sent.push(m)),
    on: vi.fn((type: string, h: (m: unknown) => void) => {
      (handlers[type] ??= []).push(h);
    }),
  })),
}));

vi.mock('@/lib/peer', () => ({
  PeerConnection: vi.fn().mockImplementation((opts) => {
    const peer = {
      opts,
      start: vi.fn(),
      close: vi.fn(),
      setLocalStream: vi.fn(),
      setLocalStreamAfterFirstOffer: vi.fn(),
      createControlChannel: vi.fn(),
      addTrack: vi.fn(),
      removeTrack: vi.fn(),
      replaceCameraTrack: vi.fn(),
      restartIce: vi.fn(),
      connectionState: 'connected',
      rawConnection: null,
      setPeerCount: vi.fn(),
      whenConnected: vi.fn().mockResolvedValue(undefined),
    };
    peers.push(peer);
    return peer;
  }),
}));

const track = (kind: 'audio' | 'video', id: string, facingMode = 'user') => ({
  kind,
  id,
  enabled: true,
  readyState: 'live',
  stop: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  getSettings: () => ({ deviceId: `${id}-device`, facingMode }),
});
const streamOf = (...tracks: ReturnType<typeof track>[]) => new MediaStream(tracks as unknown as MediaStreamTrack[]);

beforeEach(() => {
  handlers = {};
  sent = [];
  peers = [];
  // No getDisplayMedia, as on a phone. Every opened camera is a track of its own, and it starts enabled.
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)',
    mediaDevices: {
      getUserMedia: vi.fn(async ({ video }: { video?: MediaTrackConstraints }) =>
        video?.facingMode === 'environment'
          ? streamOf(track('video', 'rear', 'environment'))
          : streamOf(track('video', 'front-again'))
      ),
      enumerateDevices: vi.fn().mockResolvedValue([]),
    },
  });
  // A host is offered "Continue alone" only where it can record.
  vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
  vi.stubGlobal('showDirectoryPicker', vi.fn());
});

afterEach(() => {
  cleanup(); // the call screen lets go of navigator.mediaDevices as it unmounts
  vi.unstubAllGlobals();
});

const emit = (type: string, m: object) => act(async () => handlers[type]?.forEach((h) => h({ type, ...m })));
const connect = () => act(async () => peers.at(-1)!.opts.onConnectionStateChange('connected'));
const click = (name: string | RegExp, role = 'button') =>
  act(async () => void fireEvent.click(screen.getByRole(role, { name })));

/** In a call with one other person, the camera as given, sharing the rear camera. */
async function shareRearCamera(role: 'host' | 'guest', camOn: boolean) {
  const other = { ordinal: 1, role: role === 'host' ? 'guest' : 'host', displayName: 'Bo' };
  const view = render(<RoomView slug="abc-defg-hij" />);
  await act(async () => {});
  await act(async () => room.join(streamOf(track('audio', 'mic'), track('video', 'front')), 'Ana'));
  await emit('role-assigned', { role, peerId: 'me', ordinal: 2, peers: [{ peerId: 'bo-1', ...other }], recording: false });
  await connect();
  if (!camOn) await click(button(true));
  await click(/present a photo, video or your rear camera$/i);
  await click('Rear camera', 'menuitem');
  return {
    ...view,
    otherLeaves: () => emit('peer-left', { peerId: 'bo-1' }),
    async otherReturns() {
      await emit('peer-joined', { peerId: 'bo-2', ...other });
      await connect();
    },
  };
}

// The call bar puts the word on the key first ("Camera, turn off camera"); the waiting screen does not.
const button = (camOn: boolean) => (camOn ? /turn off camera$/i : /turn on camera$/i);
const stopShare = /stop sharing$/i;
const cameraButton = () => screen.getByRole('button', { name: /turn (on|off) camera$/i });

describe('the Camera button drawn anew during a rear camera share', () => {
  const routes = [
    { was: false, press: true, kept: true, name: 'off before, pressed on' },
    { was: true, press: false, kept: true, name: 'on before, not pressed' },
    { was: false, press: false, kept: false, name: 'off before, not pressed' },
    { was: true, press: true, kept: false, name: 'on before, pressed off' },
  ];

  it.each(routes)('says what comes back when the other person reloads: $name', async ({ was, press, kept }) => {
    const { otherLeaves, otherReturns } = await shareRearCamera('guest', was);
    if (press) await click(button(was));

    await otherLeaves();
    expect(screen.getByRole('heading', { name: 'Everyone else left' })).toBeInTheDocument();
    expect(cameraButton()).toHaveAccessibleName(button(kept));

    await otherReturns();
    expect(cameraButton()).toHaveAccessibleName(button(kept));
    expect(sent.filter((m) => m.type === 'presence').at(-1)).toMatchObject({ camOn: false, screenSharing: true });

    await click(stopShare);
    expect(cameraButton()).toHaveAccessibleName(button(kept));
    expect(sent.filter((m) => m.type === 'presence').at(-1)).toMatchObject({ camOn: kept, screenSharing: false });
    expect(peers.at(-1)!.replaceCameraTrack.mock.calls.map(([t]) => [t.id, t.enabled])).toEqual([['front-again', kept]]);
  });

  it.each(routes)('says the same to a host who goes on alone: $name', async ({ was, press, kept }) => {
    const { otherLeaves } = await shareRearCamera('host', was);
    if (press) await click(button(was));
    await otherLeaves();
    await click('Continue alone');
    expect(screen.getByRole('button', { name: stopShare })).toBeInTheDocument();
    expect(cameraButton()).toHaveAccessibleName(button(kept));
  });

  it('shows no picture on the waiting screen until the share ends, and keeps a press made there', async () => {
    const { container, otherLeaves, otherReturns } = await shareRearCamera('guest', true);
    await otherLeaves();
    expect(cameraButton()).toHaveAccessibleName(button(true));
    expect(container.querySelector('video')).toHaveClass('opacity-0');
    expect(await axe(container)).toHaveNoViolations();

    await click(button(true));
    await otherReturns();
    expect(cameraButton()).toHaveAccessibleName(button(false));
  });

  it('follows a press made after the share, not the choice kept during it', async () => {
    const { container, otherLeaves, otherReturns } = await shareRearCamera('guest', false);
    await click(stopShare);
    await click(button(false));

    await otherLeaves();
    expect(cameraButton()).toHaveAccessibleName(button(true));
    expect(container.querySelector('video')).not.toHaveClass('opacity-0');

    await otherReturns();
    expect(cameraButton()).toHaveAccessibleName(button(true));
  });
});
