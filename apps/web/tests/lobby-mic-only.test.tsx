import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { Lobby } from '@/components/Lobby';
import { NO_CAMERA, cameraConstraints, deviceConstraints } from '@/lib/media';
import { axe } from './helpers/axe';

type Track = {
  kind: 'audio' | 'video';
  enabled: boolean;
  stop: ReturnType<typeof vi.fn>;
  getSettings: () => Record<string, unknown>;
};

const micTrack = (): Track => ({
  kind: 'audio',
  enabled: true,
  stop: vi.fn(),
  getSettings: () => ({ deviceId: 'mic1', sampleRate: 48000 }),
});
const camTrack = (): Track => ({
  kind: 'video',
  enabled: true,
  stop: vi.fn(),
  getSettings: () => ({ deviceId: 'cam1', width: 1280, height: 720, frameRate: 30 }),
});

function streamOf(...tracks: Track[]): MediaStream {
  return Object.assign(new EventTarget(), {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  }) as unknown as MediaStream;
}

const DEVICES = [
  { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
  { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
];

function stubMedia(getUserMedia: ReturnType<typeof vi.fn>, getDisplayMedia?: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('navigator', {
    userAgent: 'test',
    mediaDevices: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue(DEVICES), getDisplayMedia },
  });
}

const openTrouble = () => {
  const summary = screen.getByText('Trouble with camera or mic?').closest('summary')!;
  const details = summary.closest('details')!;
  if (!details.open) fireEvent.click(summary);
  return details;
};
const openMore = () => {
  const summary = screen.getByText('More ways to join').closest('summary')!;
  const details = summary.closest('details')!;
  if (!details.open) fireEvent.click(summary);
  return details;
};
const blockedMicOnlyButton = () => within(screen.getByRole('alert')).getByRole('button', { name: 'Use microphone only' });
const rowMicOnlyButton = () => {
  openTrouble();
  return within(screen.getByText('Trouble with camera or mic?').closest('details')!).getByRole('button', {
    name: 'Use microphone only',
  });
};
const useCameraButton = () => screen.getByRole('button', { name: 'Use camera' });
const micOnlyChip = () => screen.queryByText('Microphone only');
const pressUseCameraOnceEnabled = async () => {
  await waitFor(() => expect(useCameraButton()).not.toHaveAttribute('aria-disabled'));
  fireEvent.click(useCameraButton());
};
const speakersBox = () => screen.getByRole('checkbox', { name: 'I’m on speakers (reduce echo)' });
const joinNow = () => screen.getByRole('button', { name: /join now/i });
const submitJoin = () => fireEvent.submit(screen.getByPlaceholderText(/your name/i).closest('form')!);

describe('deviceConstraints with no camera', () => {
  it('asks for the microphone alone', () => {
    const c = deviceConstraints('mic-1', NO_CAMERA, '720p', 25);
    expect(c.video).toBe(false);
    expect(c.audio).toMatchObject({
      deviceId: { exact: 'mic-1' },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
  });
});

describe('cameraConstraints with the facing choices', () => {
  it('still asks for the front camera and the rear camera', () => {
    expect(cameraConstraints('user')).toMatchObject({ facingMode: { exact: 'user' } });
    expect(cameraConstraints('environment')).toMatchObject({ facingMode: { exact: 'environment' } });
  });
});

describe('Lobby: microphone only', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lets a person with no camera join with the microphone alone', async () => {
    const mic = streamOf(micTrack());
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.video === false) return mic;
      throw Object.assign(new Error('no camera'), { name: 'NotFoundError' });
    });
    stubMedia(getUserMedia);
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('join with microphone only');
    expect(screen.getByRole('button', { name: /join now/i })).toHaveAttribute('aria-disabled', 'true');
    expect(micOnlyChip()).toBeNull();

    fireEvent.click(blockedMicOnlyButton());
    await screen.findByRole('button', { name: /turn off microphone/i });
    expect(micOnlyChip()).toBeInTheDocument();
    expect(useCameraButton()).toBeInTheDocument();
    expect(screen.getByText('You’ll join with your microphone only.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    // The failed first preview listed no devices; the press reads them.
    openTrouble();
    expect(await screen.findByLabelText('Microphone')).toBeVisible();

    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: /join now/i }));
    await waitFor(() => expect(onJoin).toHaveBeenCalledWith(mic, 'Ana', false, undefined, false));
  });

  it('opens the microphone alone by choice, and the camera again', async () => {
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    const mic = streamOf(micTrack());
    const getUserMedia = vi
      .fn()
      .mockImplementation(async (c: MediaStreamConstraints) =>
        c.video === false ? mic : streamOf(micTrack(), camTrack())
      );
    stubMedia(getUserMedia);
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByLabelText('Camera');
    const first = (await getUserMedia.mock.results[0]!.value) as MediaStream;
    expect(container.querySelector('video')).toHaveClass('opacity-100');
    expect(screen.getByRole('button', { name: 'Framing guide' })).toBeInTheDocument();
    openTrouble();
    expect(screen.getByText(/No camera, or a slow computer\?/)).toBeInTheDocument();
    expect(screen.getByText(/Join with microphone only\./)).toBeInTheDocument();

    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    expect(getUserMedia.mock.calls.at(-1)![0].video).toBe(false);
    // The camera is let go, so its light does not stay on.
    for (const t of first.getTracks()) expect(t.stop).toHaveBeenCalled();
    expect(screen.queryByLabelText('Camera')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Quality' })).toBeNull();
    expect(screen.queryByLabelText('Recording bitrate')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Frame rate' })).toBeNull();
    expect(screen.getByLabelText('Microphone')).toBeVisible();
    expect(screen.queryByRole('button', { name: /turn (on|off) camera/i })).toBeNull();
    // An initial is not a picture to frame.
    expect(screen.queryByRole('button', { name: 'Framing guide' })).toBeNull();
    expect(container.querySelector('video')).toHaveClass('opacity-0');
    expect(
      screen.getByText(
        'You’ll join with sound only: your audio (and any screen you share) can be recorded, with no camera picture.'
      )
    ).toBeInTheDocument();

    await pressUseCameraOnceEnabled();
    await waitFor(() => expect(micOnlyChip()).toBeNull());
    expect((getUserMedia.mock.calls.at(-1)![0].video as MediaTrackConstraints).deviceId).toEqual({
      exact: 'cam1',
    });
    openTrouble();
    expect(await screen.findByLabelText('Camera')).toBeVisible();
    expect(screen.getByRole('radiogroup', { name: 'Quality' })).toBeVisible();
    expect(screen.getByRole('button', { name: /turn off camera/i })).toBeInTheDocument();
    expect(container.querySelector('video')).toHaveClass('opacity-100');
  });

  // jsdom lays nothing out, so these read the classes; 20rem is twice as wide when the letters are twice as large.
  describe('with large text on a phone', () => {
    const open = async () => {
      stubMedia(
        vi.fn().mockImplementation(async (c: MediaStreamConstraints) =>
          c.video === false ? streamOf(micTrack()) : streamOf(micTrack(), camTrack())
        )
      );
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await screen.findByLabelText('Camera');
    };
    // What lies over the picture stays over it when something stands under the tile.
    const overPicture = () => {
      expect(screen.getByRole('button', { name: /turn off microphone/i }).parentElement).toHaveClass('row-[1/2]');
      expect(screen.getByText('Say something to check your mic').parentElement).toHaveClass('row-[1/2]');
    };

    it('puts Framing guide under the tile, and its lines stay on the picture', async () => {
      await open();
      const guide = screen.getByRole('button', { name: 'Framing guide' });
      // Off the dark tile a white focus ring would be lost on the light record-alone page.
      expect(guide).toHaveClass('absolute', 'max-[20rem]:static', 'max-[20rem]:focus-visible:outline-(--ring)');
      fireEvent.click(guide);
      expect(screen.getByTestId('framing-guide')).toHaveClass('row-[1/2]');
      overPicture();
    });

    it('puts the Microphone only chip and Use camera under the tile, and the chip wraps', async () => {
      await open();
      fireEvent.click(rowMicOnlyButton());
      await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
      expect(micOnlyChip()).toHaveClass('min-h-6', 'max-[20rem]:whitespace-normal');
      expect(micOnlyChip()).not.toHaveClass('h-6');
      expect(micOnlyChip()!.parentElement).toHaveClass('absolute', 'max-[20rem]:static');
      expect(micOnlyChip()!.parentElement).toContainElement(useCameraButton());
      overPicture();
    });

    it('lets Use microphone only in the trouble row be as narrow as its longest word', async () => {
      await open();
      expect(rowMicOnlyButton().parentElement).toHaveClass(
        'max-[20rem]:[&>button]:flex-wrap',
        'max-[20rem]:[&>button]:px-0.5'
      );
    });
  });
});

describe('Lobby: microphone only, the rest of its behaviour', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not open the microphone alone until it is pressed', async () => {
    const getUserMedia = vi.fn().mockRejectedValue(Object.assign(new Error('no camera'), { name: 'NotFoundError' }));
    stubMedia(getUserMedia);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    await screen.findByRole('alert');
    expect(getUserMedia.mock.calls.some(([c]) => c.video === false)).toBe(false);
    expect(micOnlyChip()).toBeNull();
  });

  it('says why, and keeps the preview, when the microphone cannot be opened alone', async () => {
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.video === false) throw Object.assign(new Error('Microphone is busy'), { name: 'NotReadableError' });
      return streamOf(micTrack(), camTrack());
    });
    stubMedia(getUserMedia);
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByLabelText('Camera');

    fireEvent.click(rowMicOnlyButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Microphone is busy');
    expect(micOnlyChip()).toBeNull();
    expect(screen.getByLabelText('Camera')).toBeVisible();
    expect(container.querySelector('video')).toHaveClass('opacity-100');
  });

  it('describes the button by its line, and is a 40 px target with the focus ring', async () => {
    stubMedia(vi.fn().mockRejectedValue(Object.assign(new Error('no camera'), { name: 'NotFoundError' })));
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    await screen.findByRole('alert');
    const button = rowMicOnlyButton();
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAccessibleDescription('No camera, or a slow computer? Join with microphone only.');
    expect(button).toHaveClass('min-h-10');
    expect(button.className).not.toMatch(/outline-(none|hidden)/);
    for (const status of screen.queryAllByRole('status')) expect(status).toBeEmptyDOMElement();
  });

  it('shows on the check page, where the join form is hidden', async () => {
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.video === false) return streamOf(micTrack());
      throw Object.assign(new Error('no camera'), { name: 'NotFoundError' });
    });
    stubMedia(getUserMedia);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} checkOnly />);

    await screen.findByRole('alert');
    expect(blockedMicOnlyButton()).toBeVisible();
    fireEvent.click(blockedMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    expect(useCameraButton()).toBeVisible();
  });

  it('opens the camera again with the quality, frame rate and microphone chosen', async () => {
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) =>
      c.video === false ? streamOf(micTrack()) : streamOf(micTrack(), camTrack())
    );
    stubMedia(getUserMedia);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByLabelText('Camera');
    const rowButton = rowMicOnlyButton();
    expect(
      screen.getByRole('button', { name: 'Turn off camera' }).compareDocumentPosition(rowButton) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Quality' })).getByRole('radio', { name: '720p' }));
    await waitFor(() =>
      expect(within(screen.getByRole('radiogroup', { name: 'Quality' })).getByRole('radio', { name: '720p' })).toBeChecked()
    );
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Frame rate' })).getByRole('radio', { name: '25 fps' }));
    await waitFor(() =>
      expect(within(screen.getByRole('radiogroup', { name: 'Frame rate' })).getByRole('radio', { name: '25 fps' })).toBeChecked()
    );

    fireEvent.click(rowButton);
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Use microphone only' })).toBeNull();
    expect(screen.queryByText(/^Capturing /)).toBeNull();

    await pressUseCameraOnceEnabled();
    await waitFor(() => expect(micOnlyChip()).toBeNull());
    expect(getUserMedia.mock.calls.at(-1)![0]).toMatchObject({
      audio: { deviceId: { exact: 'mic1' } },
      video: { deviceId: { exact: 'cam1' }, height: { ideal: 720 }, frameRate: { ideal: 25 } },
    });
    expect(await screen.findByText(/^Capturing 1280x720/)).toBeInTheDocument();
  });

  it('still opens the microphone alone when the device list cannot be read, with no pickers', async () => {
    let listable = true;
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) =>
      c.video === false ? streamOf(micTrack()) : streamOf(micTrack(), camTrack())
    );
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia,
        enumerateDevices: vi.fn(async () => {
          if (!listable) throw new Error('Device list unavailable');
          return DEVICES;
        }),
      },
    });
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByLabelText('Camera');

    listable = false;
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByLabelText('Microphone')).toBeNull());
    expect(screen.queryByLabelText('Camera')).toBeNull();
  });

  it('keeps the camera off when it was turned off before the press', async () => {
    let cam: Track | undefined;
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.video === false) return streamOf(micTrack());
      cam = camTrack();
      return streamOf(micTrack(), cam);
    });
    stubMedia(getUserMedia);
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByLabelText('Camera');

    fireEvent.click(screen.getByRole('button', { name: 'Turn off camera' }));
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    await pressUseCameraOnceEnabled();
    await waitFor(() => expect(micOnlyChip()).toBeNull());

    expect(cam!.enabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Turn on camera' })).toBeInTheDocument();
    expect(container.querySelector('video')).toHaveClass('opacity-0');
  });

  it('is off while the first preview is still being opened, so no second capture is asked for', async () => {
    const first = streamOf(micTrack(), camTrack());
    let open!: (s: MediaStream) => void;
    const getUserMedia = vi.fn().mockImplementation(
      () =>
        new Promise<MediaStream>((resolve) => {
          open = resolve;
        })
    );
    stubMedia(getUserMedia);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    expect(rowMicOnlyButton()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(rowMicOnlyButton());
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    await act(async () => {
      open(first);
    });
    await screen.findByLabelText('Camera');
    expect(rowMicOnlyButton()).not.toHaveAttribute('aria-disabled');
    expect(micOnlyChip()).toBeNull();
  });

  it('Try again asks for nothing while the microphone is being opened alone', async () => {
    let open!: (s: MediaStream) => void;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      c.video === false
        ? new Promise<MediaStream>((resolve) => {
            open = resolve;
          })
        : Promise.reject(Object.assign(new Error('busy'), { name: 'NotReadableError' }))
    );
    stubMedia(getUserMedia);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('alert');
    fireEvent.click(blockedMicOnlyButton());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(getUserMedia).toHaveBeenCalledTimes(2);

    await act(async () => {
      open(streamOf(micTrack()));
    });
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
  });

  it('stays microphone only when another microphone is picked and when the speakers box is ticked', async () => {
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) =>
      c.video === false ? streamOf(micTrack()) : streamOf(micTrack(), camTrack())
    );
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: {
        getUserMedia,
        enumerateDevices: vi
          .fn()
          .mockResolvedValue([...DEVICES, { kind: 'audioinput', deviceId: 'mic2', label: 'Second mic' }]),
      },
    });
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByLabelText('Camera');
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    const before = getUserMedia.mock.calls.length;

    fireEvent.change(screen.getByLabelText('Microphone'), { target: { value: 'mic2' } });
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(before + 1));
    expect(getUserMedia.mock.calls.at(-1)![0]).toMatchObject({
      audio: { deviceId: { exact: 'mic2' } },
      video: false,
    });
    await waitFor(() => expect(screen.getByLabelText('Microphone')).toHaveValue('mic2'));

    fireEvent.click(speakersBox());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(before + 2));
    expect(getUserMedia.mock.calls.at(-1)![0]).toMatchObject({
      audio: { echoCancellation: true },
      video: false,
    });
    await waitFor(() => expect(speakersBox()).toBeChecked());
    expect(micOnlyChip()).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('asks for any camera on the second press when none is listed', async () => {
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.video === false) return streamOf(micTrack());
      throw Object.assign(new Error('no camera'), { name: 'NotFoundError' });
    });
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([DEVICES[1]]) },
    });
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('alert');
    fireEvent.click(blockedMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    const before = getUserMedia.mock.calls.length;

    await pressUseCameraOnceEnabled();
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(before + 1));
    const video = getUserMedia.mock.calls.at(-1)![0].video as MediaTrackConstraints;
    expect(video).not.toBe(false);
    expect(video.deviceId).toBeUndefined();
    // No camera answered, so the microphone stays as it was.
    expect(micOnlyChip()).toBeInTheDocument();
  });

  it('reads as off while it cannot be pressed', async () => {
    stubMedia(vi.fn().mockReturnValue(new Promise<MediaStream>(() => {})));
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const button = rowMicOnlyButton();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveClass('cursor-not-allowed', 'text-fg-3');
  });

  it('is off while the microphone is opened again for the echo-cancellation answer', async () => {
    let reopen!: (s: MediaStream) => void;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      (c.audio as MediaTrackConstraints | undefined)?.echoCancellation === true
        ? new Promise<MediaStream>((resolve) => {
            reopen = resolve;
          })
        : Promise.resolve(streamOf(micTrack(), camTrack()))
    );
    stubMedia(getUserMedia);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByLabelText('Camera');

    fireEvent.click(speakersBox());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    expect(rowMicOnlyButton()).toHaveAttribute('aria-disabled', 'true');

    await act(async () => {
      reopen(streamOf(micTrack(), camTrack()));
    });
    await waitFor(() => expect(rowMicOnlyButton()).not.toHaveAttribute('aria-disabled'));
  });

  it('keeps Join off while Microphone only is being opened, and joins with the capture that arrives', async () => {
    const preview = streamOf(micTrack(), camTrack());
    const micAlone = streamOf(micTrack());
    let open!: (s: MediaStream) => void;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      c.video === false
        ? new Promise<MediaStream>((resolve) => {
            open = resolve;
          })
        : Promise.resolve(preview)
    );
    stubMedia(getUserMedia);
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByLabelText('Camera');
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });

    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    expect(joinNow()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Join opens once your microphone is on.')).toBeInTheDocument();
    submitJoin();
    await act(async () => {});
    expect(onJoin).not.toHaveBeenCalled();

    await act(async () => {
      open(micAlone);
    });
    await waitFor(() => expect(joinNow()).not.toHaveAttribute('aria-disabled'));
    expect(screen.queryByText(/^Join opens once/)).toBeNull();
    fireEvent.click(joinNow());
    await waitFor(() => expect(onJoin).toHaveBeenCalledWith(micAlone, 'Ana', false, undefined, false));
    for (const t of micAlone.getTracks()) expect(t.stop).not.toHaveBeenCalled();
  });

  it('keeps Join off while the camera is being opened again, and joins with the camera that arrives', async () => {
    const micAlone = streamOf(micTrack());
    const camera = streamOf(micTrack(), camTrack());
    let open!: (s: MediaStream) => void;
    let asked = 0;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) => {
      asked += 1;
      if (asked === 1) return Promise.resolve(streamOf(micTrack(), camTrack()));
      if (c.video === false) return Promise.resolve(micAlone);
      return new Promise<MediaStream>((resolve) => {
        open = resolve;
      });
    });
    stubMedia(getUserMedia);
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByLabelText('Camera');
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    await waitFor(() => expect(joinNow()).not.toHaveAttribute('aria-disabled'));

    await pressUseCameraOnceEnabled();
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(3));
    expect(joinNow()).toHaveAttribute('aria-disabled', 'true');
    submitJoin();
    await act(async () => {});
    expect(onJoin).not.toHaveBeenCalled();

    await act(async () => {
      open(camera);
    });
    await waitFor(() => expect(joinNow()).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(joinNow());
    await waitFor(() => expect(onJoin).toHaveBeenCalledWith(camera, 'Ana', false, undefined, false));
    for (const t of camera.getTracks()) expect(t.stop).not.toHaveBeenCalled();
  });

  it('turns Join on again, with the earlier preview, when the capture is refused', async () => {
    const preview = streamOf(micTrack(), camTrack());
    let refuse!: (e: unknown) => void;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      c.video === false
        ? new Promise<MediaStream>((_, reject) => {
            refuse = reject;
          })
        : Promise.resolve(preview)
    );
    stubMedia(getUserMedia);
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByLabelText('Camera');
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });

    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    expect(joinNow()).toHaveAttribute('aria-disabled', 'true');

    await act(async () => {
      refuse(Object.assign(new Error('busy'), { name: 'NotReadableError' }));
    });
    await waitFor(() => expect(joinNow()).not.toHaveAttribute('aria-disabled'));
    expect(screen.getByLabelText('Camera')).toBeVisible();
    for (const t of preview.getTracks()) expect(t.stop).not.toHaveBeenCalled();
    fireEvent.click(joinNow());
    await waitFor(() => expect(onJoin).toHaveBeenCalledWith(preview, 'Ana', false, undefined, false));
  });

  it('joins with the capture that arrived while the join was being answered', async () => {
    const preview = streamOf(micTrack(), camTrack());
    const arrived = streamOf(micTrack());
    let open!: (s: MediaStream) => void;
    let answerSeat!: (held: boolean) => void;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      c.video === false
        ? new Promise<MediaStream>((resolve) => {
            open = resolve;
          })
        : Promise.resolve(preview)
    );
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue(DEVICES) },
      // The question "is another tab recording this room", held open.
      locks: {
        request: () =>
          new Promise<boolean>((resolve) => {
            answerSeat = resolve;
          }),
      },
    });
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByLabelText('Camera');
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });

    fireEvent.click(screen.getByRole('button', { name: /join now/i }));
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    await act(async () => {
      open(arrived);
    });
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    await act(async () => {
      answerSeat(false);
    });

    await waitFor(() => expect(onJoin).toHaveBeenCalledWith(arrived, 'Ana', false, undefined, false));
    for (const t of preview.getTracks()) expect(t.stop).toHaveBeenCalledTimes(1);
    for (const t of arrived.getTracks()) expect(t.stop).not.toHaveBeenCalled();
  });
});

describe('Lobby: no capture stays open behind a hand-over', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const screenShare = () => vi.fn().mockResolvedValue(streamOf(camTrack()));

  it('lets go of the first preview when it arrives after Present only', async () => {
    const late = streamOf(micTrack(), camTrack());
    let open!: (s: MediaStream) => void;
    const getUserMedia = vi.fn().mockImplementation(
      () =>
        new Promise<MediaStream>((resolve) => {
          open = resolve;
        })
    );
    stubMedia(getUserMedia, screenShare());
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });

    openMore();
    fireEvent.click(screen.getByRole('button', { name: 'Present only' }));
    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
    await act(async () => {
      open(late);
    });

    await waitFor(() => {
      for (const t of late.getTracks()) expect(t.stop).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByLabelText('Camera')).toBeNull();
    expect(screen.getByRole('button', { name: /join now/i })).toHaveAttribute('aria-disabled', 'true');
  });

  it('lets go of a capture that Try again asked for when it arrives after Present only', async () => {
    const late = streamOf(micTrack(), camTrack());
    let open!: (s: MediaStream) => void;
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('busy'), { name: 'NotReadableError' }))
      .mockImplementation(
        () =>
          new Promise<MediaStream>((resolve) => {
            open = resolve;
          })
      );
    stubMedia(getUserMedia, screenShare());
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByRole('alert');
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));

    openMore();
    fireEvent.click(screen.getByRole('button', { name: 'Present only' }));
    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
    await act(async () => {
      open(late);
    });

    await waitFor(() => {
      for (const t of late.getTracks()) expect(t.stop).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByLabelText('Camera')).toBeNull();
  });

  it('lets go of a capture that Microphone only asked for when it arrives after Present only', async () => {
    const late = streamOf(micTrack());
    let open!: (s: MediaStream) => void;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      c.video === false
        ? new Promise<MediaStream>((resolve) => {
            open = resolve;
          })
        : Promise.resolve(streamOf(micTrack(), camTrack()))
    );
    stubMedia(getUserMedia, screenShare());
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByLabelText('Camera');
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));

    openMore();
    fireEvent.click(screen.getByRole('button', { name: 'Present only' }));
    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
    await act(async () => {
      open(late);
    });

    await waitFor(() => {
      for (const t of late.getTracks()) expect(t.stop).toHaveBeenCalledTimes(1);
    });
    expect(micOnlyChip()).toBeNull();
  });

  it('keeps only the preview of the run that stayed when the first run was cleaned up', async () => {
    const opens: Array<(s: MediaStream) => void> = [];
    const getUserMedia = vi.fn().mockImplementation(
      () =>
        new Promise<MediaStream>((resolve) => {
          opens.push(resolve);
        })
    );
    stubMedia(getUserMedia);
    render(
      <StrictMode>
        <Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />
      </StrictMode>
    );
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    const cleanedUp = streamOf(micTrack(), camTrack());
    const kept = streamOf(micTrack(), camTrack());

    await act(async () => {
      opens[1]!(kept);
    });
    await screen.findByLabelText('Camera');
    await act(async () => {
      opens[0]!(cleanedUp);
    });

    await waitFor(() => {
      for (const t of cleanedUp.getTracks()) expect(t.stop).toHaveBeenCalledTimes(1);
    });
    for (const t of kept.getTracks()) expect(t.stop).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /turn off camera/i })).toBeInTheDocument();
  });

  it('lets go of a preview that arrives after the lobby is closed', async () => {
    const late = streamOf(micTrack(), camTrack());
    let open!: (s: MediaStream) => void;
    stubMedia(
      vi.fn().mockImplementation(
        () =>
          new Promise<MediaStream>((resolve) => {
            open = resolve;
          })
      )
    );
    const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    unmount();
    await act(async () => {
      open(late);
    });

    await waitFor(() => {
      for (const t of late.getTracks()) expect(t.stop).toHaveBeenCalledTimes(1);
    });
  });

  it('shows no old alert, and keeps Microphone only off, while the echo answer reopens the microphone', async () => {
    let reopen!: (s: MediaStream) => void;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) => {
      if ((c.audio as MediaTrackConstraints | undefined)?.echoCancellation === true) {
        return new Promise<MediaStream>((resolve) => {
          reopen = resolve;
        });
      }
      if (c.video === false) return Promise.resolve(streamOf(micTrack()));
      return Promise.reject(Object.assign(new Error('no camera'), { name: 'NotFoundError' }));
    });
    stubMedia(getUserMedia);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('alert');
    fireEvent.click(blockedMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());

    fireEvent.click(speakersBox());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(3));

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use microphone only' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use camera' })).toBeNull();
    await act(async () => {
      reopen(streamOf(micTrack()));
    });
    await waitFor(() => expect(useCameraButton()).not.toHaveAttribute('aria-disabled'));
  });

  it('tells a person who chose Microphone only that Join waits for the microphone', async () => {
    let reopen!: (s: MediaStream) => void;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      (c.audio as MediaTrackConstraints | undefined)?.echoCancellation === true
        ? new Promise<MediaStream>((resolve) => {
            reopen = resolve;
          })
        : Promise.resolve(c.video === false ? streamOf(micTrack()) : streamOf(micTrack(), camTrack()))
    );
    stubMedia(getUserMedia);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByLabelText('Camera');
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());

    fireEvent.click(speakersBox());
    expect(await screen.findByText('Join opens once your microphone is on.')).toBeInTheDocument();
    expect(screen.queryByText('Join opens once your camera and mic are on.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use microphone only' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use camera' })).toBeNull();

    await act(async () => {
      reopen(streamOf(micTrack()));
    });
    await waitFor(() => expect(screen.queryByText(/^Join opens once/)).toBeNull());
  });

  it('keeps the microphone-only choice on screen while the echo answer reopens the microphone', async () => {
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      (c.audio as MediaTrackConstraints | undefined)?.echoCancellation === true
        ? new Promise<MediaStream>(() => {})
        : Promise.resolve(c.video === false ? streamOf(micTrack()) : streamOf(micTrack(), camTrack()))
    );
    stubMedia(getUserMedia);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByLabelText('Camera');
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());

    fireEvent.click(speakersBox());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(3));

    expect(screen.getByText('Allow microphone')).toBeInTheDocument();
    expect(screen.queryByText('Allow camera and microphone')).toBeNull();
    expect(micOnlyChip()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use camera' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use microphone only' })).toBeNull();
    expect(screen.queryByLabelText('Camera')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Quality' })).toBeNull();
    expect(screen.queryByLabelText('Recording bitrate')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Frame rate' })).toBeNull();
  });

  it('tells a person with a camera that Join waits for the camera and mic', async () => {
    stubMedia(vi.fn().mockReturnValue(new Promise<MediaStream>(() => {})));
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    expect(screen.getByText('Join opens once your camera and mic are on.')).toBeInTheDocument();
    expect(screen.queryByText('Join opens once your microphone is on.')).toBeNull();
  });
});

describe('Lobby: the last ways a capture is handed over stopped or left open', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const asksForEcho = (c: MediaStreamConstraints) =>
    (c.audio as MediaTrackConstraints | undefined)?.echoCancellation === true;

  it('does not join with a microphone that was stopped for the echo-cancellation answer', async () => {
    const preview = streamOf(micTrack(), camTrack());
    const reopened = streamOf(micTrack(), camTrack());
    let reopen!: (s: MediaStream) => void;
    let answerSeat!: (held: boolean) => void;
    let seatAsked = 0;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      asksForEcho(c)
        ? new Promise<MediaStream>((resolve) => {
            reopen = resolve;
          })
        : Promise.resolve(preview)
    );
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue(DEVICES) },
      // The first question, "is another tab recording this room", is held open.
      locks: {
        request: () => {
          seatAsked += 1;
          return seatAsked === 1
            ? new Promise<boolean>((resolve) => {
                answerSeat = resolve;
              })
            : Promise.resolve(false);
        },
      },
    });
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByLabelText('Camera');
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });

    fireEvent.click(screen.getByRole('button', { name: /join now/i }));
    fireEvent.click(speakersBox());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    await act(async () => {
      answerSeat(false);
    });
    expect(onJoin).not.toHaveBeenCalled();

    await act(async () => {
      reopen(reopened);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /join now/i })).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(screen.getByRole('button', { name: /join now/i }));
    await waitFor(() => expect(onJoin).toHaveBeenCalledWith(reopened, 'Ana', false, undefined, false));
    for (const t of reopened.getTracks()) expect(t.stop).not.toHaveBeenCalled();
  });

  it('lets go of a capture that Microphone only asked for when it arrives after the lobby is closed', async () => {
    const late = streamOf(micTrack());
    let open!: (s: MediaStream) => void;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      c.video === false
        ? new Promise<MediaStream>((resolve) => {
            open = resolve;
          })
        : Promise.resolve(streamOf(micTrack(), camTrack()))
    );
    stubMedia(getUserMedia);
    const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByLabelText('Camera');
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));

    unmount();
    await act(async () => {
      open(late);
    });

    await waitFor(() => {
      for (const t of late.getTracks()) expect(t.stop).toHaveBeenCalledTimes(1);
    });
  });

  describe('Try again after Microphone only', () => {
    // The echo-cancellation reopen is always refused; every other capture works.
    function refuseEcho() {
      const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) => {
        if (asksForEcho(c)) throw Object.assign(new Error('busy'), { name: 'NotReadableError' });
        return c.video === false ? streamOf(micTrack()) : streamOf(micTrack(), camTrack());
      });
      stubMedia(getUserMedia);
      return getUserMedia;
    }

    async function refuseTheEchoAnswer() {
      fireEvent.click(speakersBox());
      await screen.findByRole('alert');
    }

    it('asks for the microphone alone', async () => {
      const getUserMedia = refuseEcho();
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await screen.findByLabelText('Camera');
      fireEvent.click(rowMicOnlyButton());
      await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
      await refuseTheEchoAnswer();
      expect(getUserMedia).toHaveBeenCalledTimes(3);

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(4));

      expect(getUserMedia.mock.calls.at(-1)![0].video).toBe(false);
      await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    });

    it('still asks for the microphone alone the next time it is needed', async () => {
      const getUserMedia = refuseEcho();
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await screen.findByLabelText('Camera');
      fireEvent.click(rowMicOnlyButton());
      await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
      await refuseTheEchoAnswer();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      await waitFor(() => expect(speakersBox()).toHaveAttribute('aria-disabled', 'false'));

      await refuseTheEchoAnswer();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(6));

      expect(getUserMedia.mock.calls.at(-1)![0].video).toBe(false);
    });

    it('asks for the camera as well when Microphone only was not chosen', async () => {
      const getUserMedia = refuseEcho();
      render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
      await screen.findByLabelText('Camera');
      await refuseTheEchoAnswer();

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(3));

      expect(getUserMedia.mock.calls.at(-1)![0].video).not.toBe(false);
    });
  });

  it('shows no error for a capture that fails after its run of the mount effect was cleaned up', async () => {
    const opens: Array<{ resolve: (s: MediaStream) => void; reject: (e: unknown) => void }> = [];
    const getUserMedia = vi.fn().mockImplementation(
      () =>
        new Promise<MediaStream>((resolve, reject) => {
          opens.push({ resolve, reject });
        })
    );
    stubMedia(getUserMedia);
    render(
      <StrictMode>
        <Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />
      </StrictMode>
    );
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));

    await act(async () => {
      opens[0]!.reject(Object.assign(new Error('busy'), { name: 'NotReadableError' }));
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Allow camera and microphone')).toBeInTheDocument();

    await act(async () => {
      opens[1]!.resolve(streamOf(micTrack(), camTrack()));
    });
    openTrouble();
    expect(await screen.findByLabelText('Camera')).toBeVisible();
  });

  it('does not stop the stream it handed to the call when the lobby is closed after Join', async () => {
    const preview = streamOf(micTrack(), camTrack());
    stubMedia(vi.fn().mockResolvedValue(preview));
    const onJoin = vi.fn();
    const { unmount } = render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByLabelText('Camera');
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: /join now/i }));
    await waitFor(() => expect(onJoin).toHaveBeenCalledWith(preview, 'Ana', false, undefined, false));

    unmount();

    for (const t of preview.getTracks()) expect(t.stop).not.toHaveBeenCalled();
  });

  it('lets go of the preview it has open when Present only is pressed', async () => {
    const preview = streamOf(micTrack(), camTrack());
    stubMedia(vi.fn().mockResolvedValue(preview), vi.fn().mockResolvedValue(streamOf(camTrack())));
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByLabelText('Camera');
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });

    openMore();
    fireEvent.click(screen.getByRole('button', { name: 'Present only' }));
    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));

    for (const t of preview.getTracks()) expect(t.stop).toHaveBeenCalled();
  });
});

describe('Lobby: a microphone-only link, and the choice kept per room', () => {
  const KEY = 'om_mic_only_xyz-abcd-pqr';

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function workingMedia() {
    const getUserMedia = vi.fn().mockImplementation(async (c: MediaStreamConstraints) =>
      c.video === false ? streamOf(micTrack()) : streamOf(micTrack(), camTrack())
    );
    stubMedia(getUserMedia);
    return getUserMedia;
  }

  async function join(name = 'Ana') {
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: name } });
    await waitFor(() => expect(joinNow()).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(joinNow());
  }

  it('opens the microphone alone first when the link asks for it', async () => {
    const getUserMedia = workingMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} audio />);

    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia.mock.calls[0]![0].video).toBe(false);
  });

  it('opens the microphone alone first when this room was last joined that way', async () => {
    localStorage.setItem(KEY, '1');
    const getUserMedia = workingMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia.mock.calls[0]![0].video).toBe(false);
  });

  it('asks for the camera first with neither the link nor the stored choice', async () => {
    const getUserMedia = workingMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    await screen.findByLabelText('Camera');
    expect(getUserMedia.mock.calls[0]![0].video).not.toBe(false);
    expect(micOnlyChip()).toBeNull();
  });

  it('ignores a stored value that is not 1, and the choice of another room', async () => {
    localStorage.setItem(KEY, '0');
    localStorage.setItem('om_mic_only_other-room', '1');
    const getUserMedia = workingMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);

    await screen.findByLabelText('Camera');
    expect(getUserMedia.mock.calls[0]![0].video).not.toBe(false);
  });

  it('asks for the camera, and still joins, when the storage cannot be read', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    const getUserMedia = workingMedia();
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);

    await screen.findByLabelText('Camera');
    expect(getUserMedia.mock.calls[0]![0].video).not.toBe(false);
    await join();
    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
  });

  it('opens the microphone alone on the link even when the storage cannot be read', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    const getUserMedia = workingMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} audio />);

    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    expect(getUserMedia.mock.calls[0]![0].video).toBe(false);
  });

  it('asks for the microphone alone again on Try again after a link that asks for it', async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('busy'), { name: 'NotReadableError' }))
      .mockImplementation(async () => streamOf(micTrack()));
    stubMedia(getUserMedia);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} audio />);

    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    expect(getUserMedia.mock.calls[1]![0].video).toBe(false);
  });

  it('keeps that this room was joined with the microphone only', async () => {
    workingMedia();
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByLabelText('Camera');
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    expect(localStorage.getItem(KEY)).toBeNull();

    await join();

    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(KEY)).toBe('1');
  });

  it('forgets it when the same person joins with the camera', async () => {
    localStorage.setItem(KEY, '1');
    workingMedia();
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    await pressUseCameraOnceEnabled();
    await waitFor(() => expect(micOnlyChip()).toBeNull());
    await screen.findByLabelText('Camera');
    expect(localStorage.getItem(KEY)).toBe('1');

    await join();

    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('joins when the storage refuses the write', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage full');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('storage full');
    });
    workingMedia();
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} audio />);
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());

    await join();

    await waitFor(() => expect(onJoin).toHaveBeenCalledTimes(1));
  });

  it('is read on the check page and never written there', async () => {
    localStorage.setItem(KEY, '1');
    const getUserMedia = workingMedia();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const removeItem = vi.spyOn(Storage.prototype, 'removeItem');
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} checkOnly />);
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    expect(getUserMedia.mock.calls[0]![0].video).toBe(false);

    await pressUseCameraOnceEnabled();
    await waitFor(() => expect(micOnlyChip()).toBeNull());

    expect(removeItem).not.toHaveBeenCalled();
    expect(setItem.mock.calls.filter(([k]) => k === KEY)).toEqual([]);
    expect(localStorage.getItem(KEY)).toBe('1');
  });

  it('keeps the choice of the capture handed to the call when it changed while the seat was being asked about', async () => {
    const preview = streamOf(micTrack(), camTrack());
    const arrived = streamOf(micTrack());
    let open!: (s: MediaStream) => void;
    let answerSeat!: (held: boolean) => void;
    const getUserMedia = vi.fn().mockImplementation((c: MediaStreamConstraints) =>
      c.video === false
        ? new Promise<MediaStream>((resolve) => {
            open = resolve;
          })
        : Promise.resolve(preview)
    );
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue(DEVICES) },
      // The question "is another tab recording this room", held open.
      locks: {
        request: () =>
          new Promise<boolean>((resolve) => {
            answerSeat = resolve;
          }),
      },
    });
    const onJoin = vi.fn();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await screen.findByLabelText('Camera');
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Ana' } });

    fireEvent.click(joinNow());
    fireEvent.click(rowMicOnlyButton());
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    await act(async () => {
      open(arrived);
    });
    await waitFor(() => expect(micOnlyChip()).toBeInTheDocument());
    await act(async () => {
      answerSeat(false);
    });

    await waitFor(() => expect(onJoin).toHaveBeenCalledWith(arrived, 'Ana', false, undefined, false));
    expect(localStorage.getItem(KEY)).toBe('1');
  });
});
