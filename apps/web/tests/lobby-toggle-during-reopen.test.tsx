import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Lobby } from '@/components/Lobby';

/** A lobby stream whose tracks start on, as a fresh capture's do. */
function freshStream(width = 1920, height = 1080) {
  const audio = { kind: 'audio', enabled: true, stop: vi.fn(), getSettings: () => ({ sampleRate: 48000 }) };
  const video = {
    kind: 'video',
    enabled: true,
    stop: vi.fn(),
    getSettings: () => ({ width, height, frameRate: 30 }),
    getCapabilities: () => ({ width: { max: 1920 }, height: { max: 1080 } }),
  };
  const stream = Object.assign(new EventTarget(), {
    getTracks: () => [audio, video],
    getAudioTracks: () => [audio],
    getVideoTracks: () => [video],
  }) as unknown as MediaStream;
  return { stream, audio, video };
}

function stubMedia() {
  const getUserMedia = vi.fn(async () => freshStream().stream);
  vi.stubGlobal('navigator', {
    userAgent: 'test',
    mediaDevices: {
      getUserMedia,
      enumerateDevices: vi.fn().mockResolvedValue([
        { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam' },
        { kind: 'audioinput', deviceId: 'mic1', label: 'Mic' },
      ]),
    },
  });
  return getUserMedia;
}

/** Change the quality with a capture that answers only when `open` is called. */
async function reopenLate(getUserMedia: ReturnType<typeof stubMedia>) {
  let open!: (s: MediaStream) => void;
  getUserMedia.mockImplementationOnce(() => new Promise<MediaStream>((resolve) => (open = resolve)));
  fireEvent.click(screen.getByText('Trouble with camera or mic?').closest('summary')!);
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Quality' })).getByRole('radio', { name: '720p' }));
  await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
  return (s: MediaStream) => open(s);
}

const button = (name: string) => screen.getByRole('button', { name });

describe('Lobby: a mic or camera button pressed while the devices reopen', () => {
  afterEach(() => {
    localStorage.removeItem('om_quality');
    vi.unstubAllGlobals();
  });

  it('keeps a mute pressed during the reopen on the new microphone', async () => {
    const getUserMedia = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('button', { name: 'Turn off microphone' });
    const open = await reopenLate(getUserMedia);

    fireEvent.click(button('Turn off microphone'));
    const next = freshStream(1280, 720);
    open(next.stream);

    await screen.findByText(/Capturing 1280x720/);
    expect(next.audio.enabled).toBe(false);
    expect(button('Turn on microphone')).toBeInTheDocument();
  });

  it('keeps an unmute pressed during the reopen on the new microphone', async () => {
    const getUserMedia = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off microphone' }));
    const open = await reopenLate(getUserMedia);

    fireEvent.click(button('Turn on microphone'));
    const next = freshStream(1280, 720);
    open(next.stream);

    await screen.findByText(/Capturing 1280x720/);
    expect(next.audio.enabled).toBe(true);
    expect(button('Turn off microphone')).toBeInTheDocument();
  });

  it('keeps the camera turned off during the reopen off on the new camera', async () => {
    const getUserMedia = stubMedia();
    render(<Lobby slug="xyz-abcd-pqr" onJoin={vi.fn()} />);
    await screen.findByRole('button', { name: 'Turn off camera' });
    const open = await reopenLate(getUserMedia);

    fireEvent.click(button('Turn off camera'));
    const next = freshStream(1280, 720);
    open(next.stream);

    await screen.findByText(/Capturing 1280x720/);
    expect(next.video.enabled).toBe(false);
    expect(button('Turn on camera')).toBeInTheDocument();
  });
});
