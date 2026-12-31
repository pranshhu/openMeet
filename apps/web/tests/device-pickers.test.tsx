import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { CallStage } from '@/components/CallStage';
import { setMirror } from '@/lib/mirror';
import { setSpeaker } from '@/lib/speaker';
import { axe } from './helpers/axe';
import { SWITCH_AFTER_TAKE } from '@/lib/switchable-media';
import { notice, notices } from './helpers/notices';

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

const MOCK_DEVICES: MediaDeviceInfo[] = [
  {
    deviceId: 'mic-default',
    kind: 'audioinput',
    label: 'Default Microphone',
    groupId: 'g1',
    toJSON: () => ({}),
  },
  {
    deviceId: 'mic-usb',
    kind: 'audioinput',
    label: 'USB Podcast Mic',
    groupId: 'g2',
    toJSON: () => ({}),
  },
  {
    deviceId: 'cam-builtin',
    kind: 'videoinput',
    label: 'FaceTime HD Camera',
    groupId: 'g3',
    toJSON: () => ({}),
  },
  {
    deviceId: 'cam-external',
    kind: 'videoinput',
    label: 'Logitech 4K Pro',
    groupId: 'g4',
    toJSON: () => ({}),
  },
];

describe('CallStage device pickers', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue(MOCK_DEVICES),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  it('renders arrow buttons next to the mic and camera buttons to list devices and call switch', async () => {
    const onSwitchMic = vi.fn().mockResolvedValue(undefined);
    const onSwitchCamera = vi.fn().mockResolvedValue(undefined);

    render(
      <CallStage
        {...baseProps}
        onSwitchMic={onSwitchMic}
        onSwitchCamera={onSwitchCamera}
      />
    );

    // Mic arrow
    const micArrow = screen.getByLabelText('Mic options');
    expect(micArrow).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(micArrow);
    });

    await waitFor(() => {
      expect(screen.getByText('USB Podcast Mic')).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByText('USB Podcast Mic'));
    });
    expect(onSwitchMic).toHaveBeenCalledWith('mic-usb');

    // Camera arrow
    const camArrow = screen.getByLabelText('Camera options');
    expect(camArrow).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(camArrow);
    });

    await waitFor(() => {
      expect(screen.getByText('Logitech 4K Pro')).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByText('Logitech 4K Pro'));
    });
    expect(onSwitchCamera).toHaveBeenCalledWith('cam-external');
  });

  it('shows Flip camera on devices reporting facingMode', async () => {
    const mobileDevices: MediaDeviceInfo[] = [
      {
        deviceId: 'cam-front',
        kind: 'videoinput',
        label: 'Front Camera',
        groupId: 'g1',
        facingMode: 'user',
        toJSON: () => ({}),
      } as any,
      {
        deviceId: 'cam-back',
        kind: 'videoinput',
        label: 'Back Camera',
        groupId: 'g2',
        facingMode: 'environment',
        toJSON: () => ({}),
      } as any,
    ];

    vi.stubGlobal('navigator', {
      userAgent: 'test-mobile',
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue(mobileDevices),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const onSwitchCamera = vi.fn().mockResolvedValue(undefined);

    render(
      <CallStage
        {...baseProps}
        onSwitchCamera={onSwitchCamera}
      />
    );

    const camArrow = screen.getByLabelText('Camera options');
    await act(async () => {
      fireEvent.click(camArrow);
    });

    await waitFor(() => {
      expect(screen.getByText(/flip camera/i)).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByText(/flip camera/i));
    });
    expect(onSwitchCamera).toHaveBeenCalledWith(expect.stringMatching(/user|environment/));
  });

  it('warns in its own words when a device switch fails, and the note can be sent away', async () => {
    const onSwitchCamera = vi.fn().mockRejectedValue(new Error('Camera is busy'));

    const { container } = render(
      <CallStage
        {...baseProps}
        onSwitchCamera={onSwitchCamera}
      />
    );

    const camArrow = screen.getByLabelText('Camera options');
    fireEvent.click(camArrow);

    await waitFor(() => {
      expect(screen.getByText('Logitech 4K Pro')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Logitech 4K Pro'));

    await waitFor(() => {
      expect(notice('warn').textContent).toBe('Couldn’t switch cameraCheck it’s plugged in, or pick another one.Dismiss');
    });
    expect(screen.queryByText(/Camera is busy/)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(notices('warn')).toEqual([]);
  });

  it.each([
    ['a microphone that cannot be opened', new Error('Requested device not found'), 'Couldn’t switch microphoneCheck it’s plugged in, or pick another one.'],
    ['a browser that switches only between takes', new Error(SWITCH_AFTER_TAKE), 'Can’t switch devices during a takeSwitch your microphone or camera after the take.'],
  ])('says what to do about %s', async (_what, reason, words) => {
    render(<CallStage {...baseProps} onSwitchMic={vi.fn().mockRejectedValue(reason)} />);
    fireEvent.click(screen.getByLabelText('Mic options'));
    fireEvent.click((await screen.findAllByRole('menuitemradio')).at(-1)!);
    await waitFor(() => expect(notice('warn').textContent).toBe(`${words}Dismiss`));
  });

  it('shows "Switch after this take" in fallback mode during a take', async () => {
    const onSwitchCamera = vi.fn().mockResolvedValue(undefined);

    render(
      <CallStage
        {...baseProps}
        phase="recording"
        roomRecording={true}
        isFallbackMedia={true}
        onSwitchCamera={onSwitchCamera}
      />
    );

    const camArrow = screen.getByLabelText('Camera options');
    fireEvent.click(camArrow);

    await waitFor(() => {
      expect(screen.getByText(/switch after this take/i)).toBeInTheDocument();
    });

    expect(onSwitchCamera).not.toHaveBeenCalled();
  });

  it('shows checkmark on the second microphone after switching to it', async () => {
    // The Web Audio destination track has no deviceId
    const destinationAudioTrack = {
      kind: 'audio',
      id: 'dest-audio-track',
      enabled: true,
      getSettings: () => ({ sampleRate: 48000, channelCount: 2 }),
    } as unknown as MediaStreamTrack;
    const localStream = Object.assign(new EventTarget(), {
      getTracks: () => [destinationAudioTrack],
      getAudioTracks: () => [destinationAudioTrack],
      getVideoTracks: () => [],
    }) as unknown as MediaStream;

    let activeMicId = 'mic-default';
    const onSwitchMic = vi.fn().mockImplementation(async (id: string) => {
      activeMicId = id;
    });

    const { rerender } = render(
      <CallStage
        {...baseProps}
        localStream={localStream}
        activeMicId={activeMicId}
        onSwitchMic={onSwitchMic}
      />
    );

    const micArrow = screen.getByLabelText('Mic options');
    await act(async () => {
      fireEvent.click(micArrow);
    });

    await waitFor(() => {
      expect(screen.getByText('Default Microphone')).toBeInTheDocument();
      expect(screen.getByText('USB Podcast Mic')).toBeInTheDocument();
    });

    const defaultMicItem = screen.getByRole('menuitemradio', { name: /default microphone/i });
    const usbMicItem = screen.getByRole('menuitemradio', { name: /usb podcast mic/i });

    expect(defaultMicItem.querySelector('svg')).toBeInTheDocument();
    expect(usbMicItem.querySelector('svg')).not.toBeInTheDocument();
    // The check icon is aria-hidden; a screen reader hears the selection from aria-checked.
    expect(defaultMicItem).toHaveAttribute('aria-checked', 'true');
    expect(usbMicItem).toHaveAttribute('aria-checked', 'false');

    await act(async () => {
      fireEvent.click(usbMicItem);
    });

    expect(onSwitchMic).toHaveBeenCalledWith('mic-usb');

    rerender(
      <CallStage
        {...baseProps}
        localStream={localStream}
        activeMicId={activeMicId}
        onSwitchMic={onSwitchMic}
      />
    );

    await act(async () => {
      fireEvent.click(micArrow);
    });

    await waitFor(() => {
      expect(screen.getByText('USB Podcast Mic')).toBeInTheDocument();
    });

    const defaultMicAfter = screen.getByRole('menuitemradio', { name: /default microphone/i });
    const usbMicAfter = screen.getByRole('menuitemradio', { name: /usb podcast mic/i });

    expect(usbMicAfter.querySelector('svg')).toBeInTheDocument();
    expect(defaultMicAfter.querySelector('svg')).not.toBeInTheDocument();
  });
});

describe('CallStage device menus from the keyboard', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue(MOCK_DEVICES),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  it('exposes the open state on the trigger and closes on Escape, handing focus back to it', async () => {
    render(<CallStage {...baseProps} onSwitchMic={vi.fn()} />);
    const micArrow = screen.getByLabelText('Mic options');
    expect(micArrow).toHaveAttribute('aria-haspopup', 'menu');
    expect(micArrow).toHaveAttribute('aria-expanded', 'false');

    await act(async () => {
      fireEvent.click(micArrow);
    });
    expect(micArrow).toHaveAttribute('aria-expanded', 'true');
    const item = await screen.findByRole('menuitemradio', { name: /usb podcast mic/i });
    item.focus();

    fireEvent.keyDown(item, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(micArrow).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(micArrow);
  });

  it('opens the microphone menu on its first entry from the keyboard; arrows, a letter, Escape and Tab', async () => {
    const onToggleMic = vi.fn();
    const { container } = render(<CallStage {...baseProps} onToggleMic={onToggleMic} onSwitchMic={vi.fn()} />);
    // The device list has arrived.
    await act(async () => {});
    const micArrow = screen.getByRole('button', { name: 'Mic options' });
    const entry = (name: RegExp) => screen.getByRole('menuitemradio', { name });

    // Enter on a focused button is a click on it.
    micArrow.focus();
    fireEvent.click(micArrow);
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(document.activeElement).toBe(entry(/default microphone/i));
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(entry(/usb podcast mic/i));
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(entry(/default microphone/i));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Test your mic' }));
    // A letter jumps, and is not the microphone's A.
    fireEvent.keyDown(document.activeElement!, { key: 'd' });
    expect(document.activeElement).toBe(entry(/default microphone/i));
    fireEvent.keyDown(document.activeElement!, { key: 'a' });
    expect(onToggleMic).not.toHaveBeenCalled();

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(micArrow);

    fireEvent.click(micArrow);
    expect(document.activeElement).toBe(entry(/default microphone/i));
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(micArrow);
  });
});

describe('CallStage speaker picker', () => {
  const WITH_OUTPUTS: MediaDeviceInfo[] = [
    ...MOCK_DEVICES,
    { deviceId: 'default', kind: 'audiooutput', label: 'Default - Speakers', groupId: 'g5', toJSON: () => ({}) },
    { deviceId: 'out-speakers', kind: 'audiooutput', label: 'Speakers', groupId: 'g5', toJSON: () => ({}) },
    { deviceId: 'out-headphones', kind: 'audiooutput', label: 'Headphones', groupId: 'g6', toJSON: () => ({}) },
  ];
  // A tile listens to its stream, so a stream handed to one is an EventTarget.
  const bob = Object.assign(new EventTarget(), { id: 'stream-bob' }) as unknown as MediaStream;
  const shared = Object.assign(new EventTarget(), { id: 'stream-screen' }) as unknown as MediaStream;
  const inCall = {
    ...baseProps,
    remoteStream: bob,
    remotePeers: [
      { peerId: 'p-bob', name: 'Bob', stream: bob, presence: { micOn: true, camOn: true, screenSharing: false } },
    ],
  };

  beforeEach(() => {
    setSpeaker('');
    localStorage.removeItem('om_speaker');
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue(WITH_OUTPUTS),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    // jsdom has no setSinkId; this one records the sink on the element, as a browser does.
    Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', {
      configurable: true,
      writable: true,
      value: vi.fn(function (this: HTMLMediaElement, id: string) {
        Object.defineProperty(this, 'sinkId', { value: id, configurable: true });
        return Promise.resolve();
      }),
    });
  });

  afterEach(() => {
    delete (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId;
    localStorage.removeItem('om_speaker');
  });

  async function openSpeakers(): Promise<HTMLElement> {
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Mic options'));
    });
    return screen.findByRole('group', { name: 'Speaker' });
  }
  const rows = (group: HTMLElement) =>
    within(group)
      .getAllByRole('menuitemradio')
      .map((row) => [row.textContent, row.getAttribute('aria-checked')]);

  it('lists the speakers under the microphones, on the system default', async () => {
    render(<CallStage {...inCall} />);
    const group = await openSpeakers();

    expect(rows(group)).toEqual([
      ['System default', 'true'],
      ['Speakers', 'false'],
      ['Headphones', 'false'],
    ]);
    const menu = screen.getByRole('menu', { name: 'Microphone and speaker' });
    expect(within(menu).queryByRole('combobox')).toBeNull();
    const mics = within(menu).getByRole('group', { name: 'Microphone' });
    expect(within(mics).getAllByRole('menuitemradio')).toHaveLength(2);
    expect(mics.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Nobody chose anything: no element was moved.
    expect(HTMLMediaElement.prototype.setSinkId).not.toHaveBeenCalled();
  });

  it('plays everyone else, and a screen they present, through the chosen output, and remembers it', async () => {
    const { container } = render(<CallStage {...inCall} remoteScreenStream={shared} />);
    const group = await openSpeakers();
    fireEvent.click(within(group).getByRole('menuitemradio', { name: 'Headphones' }));

    const videos = Array.from(container.querySelectorAll('video'));
    const sounding = videos.filter((v) => !v.muted);
    expect(sounding.map((v) => (v as { srcObject?: unknown }).srcObject)).toEqual(
      expect.arrayContaining([bob, shared])
    );
    expect(sounding.map((v) => v.sinkId)).toEqual(sounding.map(() => 'out-headphones'));
    // Your own tile is muted and plays nothing, so it stays where it is.
    const silent = videos.filter((v) => v.muted);
    expect(silent.length).toBeGreaterThan(0);
    expect(silent.map((v) => v.sinkId)).toEqual(silent.map(() => undefined));
    expect(rows(group)).toEqual([
      ['System default', 'false'],
      ['Speakers', 'false'],
      ['Headphones', 'true'],
    ]);
    expect(localStorage.getItem('om_speaker')).toBe('out-headphones');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the speaker chosen earlier', async () => {
    setSpeaker('out-speakers');
    render(<CallStage {...inCall} />);
    expect(rows(await openSpeakers())).toContainEqual(['Speakers', 'true']);
  });

  it('has no speaker row when the browser names no output, or cannot switch outputs', async () => {
    vi.mocked(navigator.mediaDevices.enumerateDevices).mockResolvedValue(MOCK_DEVICES);
    const first = render(<CallStage {...inCall} />);
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Mic options'));
    });
    // The list has arrived: the microphones are on screen.
    await screen.findByRole('menuitemradio', { name: /usb podcast mic/i });
    expect(screen.queryByRole('group', { name: 'Speaker' })).toBeNull();
    first.unmount();

    vi.mocked(navigator.mediaDevices.enumerateDevices).mockResolvedValue(WITH_OUTPUTS);
    delete (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId;
    render(<CallStage {...inCall} />);
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Mic options'));
    });
    await screen.findByRole('menuitemradio', { name: /usb podcast mic/i });
    expect(screen.queryByRole('group', { name: 'Speaker' })).toBeNull();
  });

  it('is part of the menu for the keyboard: the arrows and a letter reach it, and no shortcut fires', async () => {
    const onToggleMic = vi.fn();
    render(<CallStage {...inCall} onToggleMic={onToggleMic} />);
    await act(async () => {});
    const micArrow = screen.getByLabelText('Mic options');
    const row = (name: string | RegExp) => screen.getByRole('menuitemradio', { name });
    micArrow.focus();
    fireEvent.click(micArrow);
    expect(document.activeElement).toBe(row(/default microphone/i));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(row('System default'));
    fireEvent.keyDown(document.activeElement!, { key: 'h' });
    expect(document.activeElement).toBe(row('Headphones'));
    fireEvent.keyDown(document.activeElement!, { key: 'a' });
    expect(onToggleMic).not.toHaveBeenCalled();
  });

  it('names an output the browser gives no name by its place in the list', async () => {
    vi.mocked(navigator.mediaDevices.enumerateDevices).mockResolvedValue([
      ...WITH_OUTPUTS,
      { deviceId: 'out-unnamed', kind: 'audiooutput', label: '', groupId: 'g7', toJSON: () => ({}) },
    ]);
    render(<CallStage {...inCall} />);
    expect(rows(await openSpeakers()).map(([name]) => name)).toEqual([
      'System default',
      'Speakers',
      'Headphones',
      'Speaker 3',
    ]);
  });
});

describe('CallStage: mirror my picture', () => {
  const stream = (id: string, facingMode?: string) => {
    const mic = { kind: 'audio', enabled: true, getSettings: () => ({}) };
    const cam = { kind: 'video', enabled: true, readyState: 'live', getSettings: () => ({ facingMode }) };
    return Object.assign(new EventTarget(), {
      id,
      getTracks: () => [mic, cam],
      getAudioTracks: () => [mic],
      getVideoTracks: () => [cam],
    }) as unknown as MediaStream;
  };
  const bob = stream('bob');
  const peers = {
    remoteStream: bob,
    remotePeers: [
      { peerId: 'p-bob', name: 'Bob', stream: bob, presence: { micOn: true, camOn: true, screenSharing: false } },
    ],
  };
  const mirrored = (container: HTMLElement, of: MediaStream) => {
    const video = Array.from(container.querySelectorAll('video')).find((v) => v.srcObject === of)!;
    return video.className.includes('-scale-x-100');
  };
  const row = () => screen.getByRole('menuitemcheckbox', { name: 'Mirror my picture' });

  beforeEach(() => {
    setMirror(true);
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue(MOCK_DEVICES),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  afterEach(() => {
    setMirror(true);
    localStorage.removeItem('om_mirror');
  });

  it('flips your own tile alone, stays in the open menu and is remembered', async () => {
    const me = stream('me', 'user');
    const { container } = render(<CallStage {...baseProps} {...peers} localStream={me} />);
    expect(mirrored(container, me)).toBe(true);
    expect(mirrored(container, bob)).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Camera options' }));
    });
    expect(screen.getByRole('menu', { name: 'Camera' })).toContainElement(row());
    expect(row()).toHaveAttribute('aria-checked', 'true');
    // A real switch is not allowed inside a menu.
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(row());
    expect(row()).toHaveAttribute('aria-checked', 'false');
    expect(mirrored(container, me)).toBe(false);
    expect(mirrored(container, bob)).toBe(false);
    expect(localStorage.getItem('om_mirror')).toBe('0');
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(row());
    expect(mirrored(container, me)).toBe(true);
  });

  it('never flips a rear camera, whatever the choice', () => {
    const rear = stream('rear', 'environment');
    const { container } = render(<CallStage {...baseProps} {...peers} localStream={rear} />);
    expect(mirrored(container, rear)).toBe(false);
    act(() => setMirror(false));
    expect(mirrored(container, rear)).toBe(false);
  });

  it('is absent for a person who joined without a camera', () => {
    const micOnly = Object.assign(stream('mic'), { getVideoTracks: () => [] }) as unknown as MediaStream;
    render(<CallStage {...baseProps} {...peers} localStream={micOnly} />);
    fireEvent.click(screen.getByRole('button', { name: 'Camera off options' }));
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Mirror my picture' })).toBeNull();
  });
});
