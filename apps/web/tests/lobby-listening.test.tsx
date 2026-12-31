import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Lobby } from '@/components/Lobby';
import { chooseListening, listeningField } from '@/lib/listening';
import { axe } from './helpers/axe';

const BOX = 'I’m on speakers (reduce echo)';
const PROCESSED_HINT = 'Your microphone is processed to take the others out, so your recording is not raw audio.';
const DOWNGRADE_HINT = 'Your microphone will pick up the others from your speakers.';

/** A lobby stream whose microphone reports the echo cancellation it was opened with. */
function streamWith(echoCancellation: boolean) {
  const audio = {
    kind: 'audio',
    enabled: true,
    stop: vi.fn(),
    getSettings: () => ({ sampleRate: 48000, echoCancellation }),
  };
  const video = {
    kind: 'video',
    enabled: true,
    stop: vi.fn(),
    getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }),
    getCapabilities: () => ({ width: { max: 1920 }, height: { max: 1080 } }),
  };
  // An EventTarget, as a real stream is: the preview tile listens on it.
  const stream = Object.assign(new EventTarget(), {
    getTracks: () => [audio, video],
    getAudioTracks: () => [audio],
    getVideoTracks: () => [video],
  }) as unknown as MediaStream;
  return { audio, stream };
}

/**
 * getUserMedia that answers every call with a new stream. `deliver` is what the
 * microphone reports for what it was asked: by default, exactly that.
 */
function stubMedia(deliver: (asked: boolean) => boolean = (asked) => asked) {
  const opened: ReturnType<typeof streamWith>[] = [];
  const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
    const asked = (constraints.audio as MediaTrackConstraints).echoCancellation === true;
    const made = streamWith(deliver(asked));
    opened.push(made);
    return made.stream;
  });
  vi.stubGlobal('navigator', {
    userAgent: 'test',
    mediaDevices: {
      getUserMedia,
      enumerateDevices: vi.fn().mockResolvedValue([
        { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
        { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
        { kind: 'audioinput', deviceId: 'mic2', label: 'Other mic' },
      ]),
    },
  });
  return { getUserMedia, opened };
}

/** The box, once the preview is up and it can be ticked. */
async function ready(): Promise<HTMLElement> {
  const box = await screen.findByRole('checkbox', { name: BOX });
  await waitFor(() => expect(box).toHaveAttribute('aria-disabled', 'false'));
  // The pickers' ids and the "Capturing" line arrive together, a tick later.
  await screen.findByText(/Capturing 1280x720/);
  return box;
}

const askedAudio = (getUserMedia: ReturnType<typeof stubMedia>['getUserMedia'], call: number) =>
  getUserMedia.mock.calls[call]![0].audio as MediaTrackConstraints;

const capturing = () => screen.getByText(/Capturing 1280x720/).textContent;

const busy = () => Object.assign(new Error('busy'), { name: 'NotReadableError' });

describe('Lobby: the speakers box', () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('is above Join, unticked, and opens the microphone with echo cancellation off', async () => {
    const { getUserMedia } = stubMedia();
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    // Nothing to answer about until a microphone is open.
    expect(screen.getByRole('checkbox', { name: BOX })).toHaveAttribute('aria-disabled', 'true');
    const box = await ready();

    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription('The host sees your answer.');
    expect(askedAudio(getUserMedia, 0)).toMatchObject({ echoCancellation: false });
    expect(capturing()).not.toMatch(/echo cancellation/);
    // Above Join, so a phone shows it without scrolling past the button.
    const join = screen.getByRole('button', { name: /join now/i });
    expect(box.compareDocumentPosition(join) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });

  // Outside a scope the box's tokens are undefined, so it would have no edge.
  it('is drawn inside a dark scope', async () => {
    stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    expect(box).toHaveClass('ds-check');
    expect(box.closest('.theme-dark')).not.toBeNull();
  });

  it('opens the microphone again with echo cancellation on, after letting the first one go', async () => {
    const { getUserMedia, opened } = stubMedia();
    const { container } = render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();

    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(askedAudio(getUserMedia, 1)).toMatchObject({
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: false,
      deviceId: { exact: 'mic1' },
    });
    expect(opened[0]!.audio.stop.mock.invocationCallOrder[0]!).toBeLessThan(
      getUserMedia.mock.invocationCallOrder[1]!
    );
    expect(capturing()).toMatch(/· echo cancellation on$/);
    expect(box).toHaveAccessibleDescription(`The host sees your answer. ${PROCESSED_HINT}`);
    expect(localStorage.getItem('om_listening')).toBe('speakers-ec');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('opens the first microphone with echo cancellation when that was the remembered answer', async () => {
    localStorage.setItem('om_listening', 'speakers-ec');
    const { getUserMedia } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    expect(await ready()).toBeChecked();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(askedAudio(getUserMedia, 0)).toMatchObject({ echoCancellation: true });
  });

  // An answer to the old question must not process anybody's microphone.
  it.each(['headphones', 'speakers', 'loud'])('reads %s in storage as unticked', async (stored) => {
    localStorage.setItem('om_listening', stored);
    const { getUserMedia } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription('The host sees your answer.');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(askedAudio(getUserMedia, 0)).toMatchObject({ echoCancellation: false });
  });

  it('stays ticked, with its own hint, when the microphone does not report echo cancellation', async () => {
    const { getUserMedia } = stubMedia(() => false);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(askedAudio(getUserMedia, 1)).toMatchObject({ echoCancellation: true });
    expect(box).toHaveAccessibleDescription(`The host sees your answer. ${DOWNGRADE_HINT}`);
    expect(capturing()).not.toMatch(/echo cancellation/);

    // Unticking it opens the microphone as it was before.
    fireEvent.click(box);
    await waitFor(() => expect(box).not.toBeChecked());
    expect(askedAudio(getUserMedia, 2)).toMatchObject({ echoCancellation: false });
  });

  it('keeps echo cancellation when another microphone is picked', async () => {
    const { getUserMedia, opened } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());

    fireEvent.change(screen.getByLabelText('Microphone'), { target: { value: 'mic2' } });
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(3));
    expect(askedAudio(getUserMedia, 2)).toMatchObject({ echoCancellation: true, deviceId: { exact: 'mic2' } });
    // An ordinary switch keeps the old microphone until the new one is open.
    expect(opened[1]!.audio.stop.mock.invocationCallOrder[0] ?? Infinity).toBeGreaterThan(
      getUserMedia.mock.invocationCallOrder[2]!
    );
  });

  it('leaves no preview to join when the microphone cannot be opened again', async () => {
    const { getUserMedia } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn off microphone' }));

    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('busy'), { name: 'NotReadableError' }));
    fireEvent.click(box);

    expect(await screen.findByText('Camera or mic is busy')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /join now/i })).toHaveAttribute('aria-disabled', 'true');
    expect(box).toHaveAttribute('aria-disabled', 'true');
    expect(box).not.toBeChecked();
    expect(localStorage.getItem('om_listening')).toBeNull();

    // Try again opens both with their tracks on, and the buttons say so.
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Turn off microphone' })).toBeInTheDocument();
    expect(askedAudio(getUserMedia, 2)).toMatchObject({ echoCancellation: false });
  });

  // Its microphone is already stopped by then: joined, it would record silence.
  it('turns Join and the box off while the microphone is being opened again', async () => {
    const { getUserMedia } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
    const join = screen.getByRole('button', { name: /join now/i });
    expect(join).not.toHaveAttribute('aria-disabled');

    let opened!: (s: MediaStream) => void;
    getUserMedia.mockImplementationOnce(() => new Promise<MediaStream>((resolve) => (opened = resolve)));
    fireEvent.click(box);
    expect(join).toHaveAttribute('aria-disabled', 'true');
    expect(box).toHaveAttribute('aria-disabled', 'true');

    opened(streamWith(true).stream);
    await waitFor(() => expect(join).not.toHaveAttribute('aria-disabled'));
    expect(box).toBeChecked();
  });

  // A disabled box loses the focus, and the keyboard starts again at the top of the page.
  it('keeps the keyboard on the box while the microphone is being opened again, and takes no second press', async () => {
    const { getUserMedia } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    box.focus();

    let opened!: (s: MediaStream) => void;
    getUserMedia.mockImplementationOnce(() => new Promise<MediaStream>((resolve) => (opened = resolve)));
    fireEvent.click(box);
    expect(box).toHaveFocus();
    expect(box).not.toBeDisabled();
    fireEvent.click(box);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(box).not.toBeChecked();

    opened(streamWith(true).stream);
    await waitFor(() => expect(box).toBeChecked());
    expect(box).toHaveFocus();
    expect(box).not.toBeDisabled();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('takes no press while the first preview is still being asked for', async () => {
    const { getUserMedia } = stubMedia();
    let open!: (s: MediaStream) => void;
    getUserMedia.mockImplementationOnce(() => new Promise<MediaStream>((resolve) => (open = resolve)));
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: BOX }));
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('checkbox', { name: BOX })).not.toBeChecked();

    open(streamWith(false).stream);
    const box = await ready();
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
  });

  it('takes no press after the first preview was refused', async () => {
    const { getUserMedia } = stubMedia();
    getUserMedia.mockRejectedValueOnce(busy());
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByText('Camera or mic is busy');
    const box = screen.getByRole('checkbox', { name: BOX });
    fireEvent.click(box);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(box).not.toBeChecked();
  });

  it('does not tell a host that the host sees the answer', async () => {
    localStorage.setItem('om_host_xyz-abcd-pqr', 'host-tok');
    stubMedia();
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    expect(box).toHaveAccessibleDescription('');
    fireEvent.click(box);
    await waitFor(() => expect(box).toHaveAccessibleDescription(PROCESSED_HINT));
  });

  it('opens the microphone again without echo cancellation when the box is unticked', async () => {
    const { getUserMedia, opened } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());

    fireEvent.click(box);
    await waitFor(() => expect(box).not.toBeChecked());
    expect(box).toHaveAccessibleDescription('The host sees your answer.');

    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(askedAudio(getUserMedia, 2)).toMatchObject({ echoCancellation: false, deviceId: { exact: 'mic1' } });
    // The echo-cancelled microphone is let go before the plain one is asked for.
    expect(opened[1]!.audio.stop.mock.invocationCallOrder[0]!).toBeLessThan(
      getUserMedia.mock.invocationCallOrder[2]!
    );
    expect(capturing()).not.toMatch(/echo cancellation/);
    expect(localStorage.getItem('om_listening')).toBe('');
  });

  it('lets the camera go with a microphone that cannot be opened again, and shows it on after Try again', async () => {
    const { getUserMedia, opened } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Turn off camera' }));

    getUserMedia.mockRejectedValueOnce(busy());
    fireEvent.click(box);
    expect(await screen.findByText('Camera or mic is busy')).toBeInTheDocument();
    // Nothing of the first capture is left open behind the tile.
    expect(opened[0]!.stream.getVideoTracks()[0]!.stop).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // The new camera is live, so its button must not read as off.
    expect(await screen.findByRole('button', { name: 'Turn off camera' })).toBeInTheDocument();
  });

  it('asks for echo cancellation on Try again when that is the answer the lobby holds', async () => {
    localStorage.setItem('om_listening', 'speakers-ec');
    const { getUserMedia } = stubMedia();
    getUserMedia.mockRejectedValueOnce(busy());
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await ready()).toBeChecked();
    expect(askedAudio(getUserMedia, 1)).toMatchObject({ echoCancellation: true });
  });

  // A browser may name the kind of cancellation instead of saying true.
  it('counts a microphone that reports echo cancellation as a word as on', async () => {
    stubMedia((asked) => (asked ? ('all' as unknown as boolean) : false));
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
    expect(capturing()).toMatch(/· echo cancellation on$/);
    expect(box).toHaveAccessibleDescription(`The host sees your answer. ${PROCESSED_HINT}`);
  });

  // Try again opens both tracks on, so the change after it must not bring back what was pressed before.
  it('forgets a mute once the microphone could not be opened again', async () => {
    const { getUserMedia, opened } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    fireEvent.click(screen.getByText('Trouble with camera or mic?').closest('summary')!);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off microphone' }));
    fireEvent.click(screen.getByRole('button', { name: 'Turn off camera' }));

    getUserMedia.mockRejectedValueOnce(busy());
    fireEvent.click(box);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await ready();
    const quality720 = within(screen.getByRole('radiogroup', { name: 'Quality' })).getByRole('radio', { name: '720p' });
    fireEvent.click(quality720);
    await waitFor(() => expect(quality720).toBeChecked());

    expect(getUserMedia).toHaveBeenCalledTimes(4);
    const newest = opened.at(-1)!;
    expect(newest.audio.enabled).toBe(true);
    expect(newest.stream.getVideoTracks()[0]!.enabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Turn off microphone' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn off camera' })).toBeInTheDocument();
  });

  // A second capture opened beside one that is still on its way is never
  // stopped, and can undo the answer that was just given.
  it('turns the capture pickers off while the preview is down', async () => {
    const { getUserMedia } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    fireEvent.click(screen.getByText('Trouble with camera or mic?').closest('summary')!);
    const pickers = [
      screen.getByLabelText('Camera'),
      screen.getByLabelText('Microphone'),
      ...within(screen.getByRole('radiogroup', { name: 'Quality' })).getAllByRole('radio'),
      ...within(screen.getByRole('radiogroup', { name: 'Frame rate' })).getAllByRole('radio'),
    ];
    for (const p of pickers) expect(p).not.toBeDisabled();

    let opened!: (s: MediaStream) => void;
    getUserMedia.mockImplementationOnce(() => new Promise<MediaStream>((resolve) => (opened = resolve)));
    fireEvent.click(box);
    for (const p of pickers) expect(p).toBeDisabled();

    opened(streamWith(true).stream);
    await waitFor(() => expect(box).toBeChecked());
    for (const p of pickers) expect(p).not.toBeDisabled();

    // After a re-open that failed, only Try again opens a capture.
    getUserMedia.mockRejectedValueOnce(busy());
    fireEvent.click(box);
    expect(await screen.findByText('Camera or mic is busy')).toBeInTheDocument();
    for (const p of pickers) expect(p).toBeDisabled();
  });

  // Two captures asked for at once leave one open with nothing to stop it, and
  // the one that lands last decides the microphone and the answer.
  it('takes no second capture change while one is on its way', async () => {
    const { getUserMedia, opened } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();
    const microphone = screen.getByLabelText('Microphone');

    let open!: (s: MediaStream) => void;
    getUserMedia.mockImplementationOnce(() => new Promise<MediaStream>((resolve) => (open = resolve)));
    fireEvent.change(microphone, { target: { value: 'mic2' } });
    // The preview is still up, so the box can be pressed meanwhile.
    expect(box).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(box);

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    // The microphone in the preview is not let go for a change that is not taken.
    expect(opened[0]!.audio.stop).not.toHaveBeenCalled();

    open(streamWith(false).stream);
    await waitFor(() => expect(microphone).toHaveValue('mic2'));
    expect(box).not.toBeChecked();
    expect(capturing()).not.toMatch(/echo cancellation/);

    // Once that capture is open, a change is taken again.
    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(askedAudio(getUserMedia, 2)).toMatchObject({ echoCancellation: true, deviceId: { exact: 'mic2' } });
  });

  it('takes a capture change again after one that could not be opened', async () => {
    const { getUserMedia } = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    const box = await ready();

    getUserMedia.mockRejectedValueOnce(busy());
    fireEvent.click(box);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await ready();

    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
  });
});

describe('Lobby: the answer goes with the join', () => {
  afterEach(() => {
    chooseListening('');
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  async function join(onJoin: ReturnType<typeof vi.fn>) {
    fireEvent.change(screen.getByPlaceholderText(/your name/i), { target: { value: 'Alice' } });
    const button = screen.getByRole('button', { name: /join now/i });
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(button);
    // The same five arguments as before the question existed.
    await waitFor(() =>
      expect(onJoin).toHaveBeenCalledWith(expect.anything(), 'Alice', false, undefined, false)
    );
  }

  it('hands the call speakers-ec when the box is ticked', async () => {
    const onJoin = vi.fn();
    stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    const box = await ready();
    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
    await join(onJoin);
    expect(listeningField()).toEqual({ listening: 'speakers-ec' });
  });

  it('hands over nothing when the box was never ticked', async () => {
    // Left over from an earlier join in this page.
    chooseListening('headphones');
    const onJoin = vi.fn();
    stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await ready();
    await join(onJoin);
    expect(listeningField()).toEqual({});
  });

  it('hands over nothing when the box was ticked and unticked again', async () => {
    const onJoin = vi.fn();
    stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    const box = await ready();
    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
    fireEvent.click(box);
    await waitFor(() => expect(box).not.toBeChecked());
    await join(onJoin);
    expect(listeningField()).toEqual({});
  });

  it('hands over speakers when echo cancellation was asked for and the microphone does not report it', async () => {
    const onJoin = vi.fn();
    stubMedia(() => false);
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    const box = await ready();
    fireEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
    await join(onJoin);
    expect(listeningField()).toEqual({ listening: 'speakers' });
  });

  it.each(['headphones', 'speakers', 'loud'])('hands over nothing when storage holds %s', async (stored) => {
    localStorage.setItem('om_listening', stored);
    const onJoin = vi.fn();
    stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={onJoin} />);
    await ready();
    await join(onJoin);
    expect(listeningField()).toEqual({});
  });
});
