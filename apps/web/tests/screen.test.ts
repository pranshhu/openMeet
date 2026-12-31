import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getScreenStream, isScreenShareSupported, presentFile, presentRearCamera } from '@/lib/screen';

describe('screen', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getDisplayMedia: vi.fn().mockResolvedValue({ id: 'screen' }),
        getUserMedia: vi.fn().mockResolvedValue({ id: 'rear-cam' }),
      },
    });
  });

  it('isScreenShareSupported true when getDisplayMedia exists', () => {
    expect(isScreenShareSupported()).toBe(true);
  });

  const RAW_AUDIO = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 2 },
    restrictOwnAudio: true,
  };

  function stubScreenNavigator(options: {
    supported?: Record<string, boolean>;
    userAgentData?: {
      platform?: string;
      getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }>;
    };
  }) {
    const getDisplayMedia = vi.fn().mockResolvedValue({ id: 'screen' });
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getDisplayMedia,
        ...(options.supported !== undefined
          ? { getSupportedConstraints: vi.fn().mockReturnValue(options.supported) }
          : {}),
      },
      ...(options.userAgentData !== undefined ? { userAgentData: options.userAgentData } : {}),
    });
    return getDisplayMedia;
  }

  it('getScreenStream requests video and audio', async () => {
    await getScreenStream();
    expect(navigator.mediaDevices.getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: true });
  });

  it('getScreenStream calls getDisplayMedia synchronously when restrictOwnAudio is not listed', async () => {
    const getDisplayMedia = stubScreenNavigator({});
    const promise = getScreenStream();
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: true });
    await promise;
  });

  it('getScreenStream asks for raw audio with restrictOwnAudio when supported on Windows 11', async () => {
    const getHighEntropyValues = vi.fn().mockResolvedValue({ platformVersion: '15.0.0' });
    const getDisplayMedia = stubScreenNavigator({
      supported: { restrictOwnAudio: true },
      userAgentData: { platform: 'Windows', getHighEntropyValues },
    });
    await getScreenStream();
    expect(getHighEntropyValues).toHaveBeenCalledWith(['platformVersion']);
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: RAW_AUDIO });
  });

  it.each([
    ['10.0.0', true],
    ['13.0.0', RAW_AUDIO],
    ['not-a-number', true],
  ])('getScreenStream on Windows platformVersion %s uses expected audio constraints', async (platformVersion, expected) => {
    const getHighEntropyValues = vi.fn().mockResolvedValue({ platformVersion });
    const getDisplayMedia = stubScreenNavigator({
      supported: { restrictOwnAudio: true },
      userAgentData: { platform: 'Windows', getHighEntropyValues },
    });
    await getScreenStream();
    expect(getHighEntropyValues).toHaveBeenCalledWith(['platformVersion']);
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: expected });
  });

  it('getScreenStream asks for raw audio on macOS without asking getHighEntropyValues', async () => {
    const getHighEntropyValues = vi.fn().mockResolvedValue({ platformVersion: '14.2.0' });
    const getDisplayMedia = stubScreenNavigator({
      supported: { restrictOwnAudio: true },
      userAgentData: { platform: 'macOS', getHighEntropyValues },
    });
    await getScreenStream();
    expect(getHighEntropyValues).not.toHaveBeenCalled();
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: RAW_AUDIO });
  });

  it('getScreenStream falls back to audio: true when getHighEntropyValues rejects on Windows', async () => {
    const getDisplayMedia = stubScreenNavigator({
      supported: { restrictOwnAudio: true },
      userAgentData: {
        platform: 'Windows',
        getHighEntropyValues: vi.fn().mockRejectedValue(new Error('denied')),
      },
    });
    await getScreenStream();
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: true });
  });

  it('getScreenStream falls back to audio: true when userAgentData is absent', async () => {
    const getDisplayMedia = stubScreenNavigator({
      supported: { restrictOwnAudio: true },
    });
    await getScreenStream();
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: true });
  });

  it('getScreenStream falls back to audio: true on another platform', async () => {
    const getDisplayMedia = stubScreenNavigator({
      supported: { restrictOwnAudio: true },
      userAgentData: { platform: 'Chrome OS' },
    });
    await getScreenStream();
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: true });
  });

  it('getScreenStream falls back to audio: true when restrictOwnAudio is false', async () => {
    const getDisplayMedia = stubScreenNavigator({
      supported: { restrictOwnAudio: false },
    });
    await getScreenStream();
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: true });
  });

  it('presentRearCamera requests rear camera with facingMode environment and video only', async () => {
    const stream = await presentRearCamera();
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({
      video: { facingMode: 'environment' },
      audio: false,
    });
    expect(stream).toEqual({ id: 'rear-cam' });
  });

  describe('presentFile', () => {
    let originalCreateObjectURL: any;
    let originalRevokeObjectURL: any;
    let originalAudioContext: any;
    let mockVideoTrack: any;
    let mockCaptureStream: any;
    let mockGetContext: any;
    let mockFillRect: any;
    let mockDrawImage: any;

    beforeEach(() => {
      originalCreateObjectURL = globalThis.URL.createObjectURL;
      originalRevokeObjectURL = globalThis.URL.revokeObjectURL;
      originalAudioContext = globalThis.AudioContext;

      globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-file');
      globalThis.URL.revokeObjectURL = vi.fn();

      mockVideoTrack = { kind: 'video', stop: vi.fn() };
      mockCaptureStream = vi.fn(() => {
        const tracks = [mockVideoTrack];
        return {
          getTracks: () => tracks,
          getVideoTracks: () => tracks.filter((t: any) => t.kind === 'video'),
          getAudioTracks: () => tracks.filter((t: any) => t.kind === 'audio'),
          addTrack: vi.fn((t: any) => tracks.push(t)),
          removeTrack: vi.fn((t: any) => {
            const idx = tracks.indexOf(t);
            if (idx !== -1) tracks.splice(idx, 1);
          }),
        };
      });
      HTMLCanvasElement.prototype.captureStream = mockCaptureStream;

      mockFillRect = vi.fn();
      mockDrawImage = vi.fn();
      mockGetContext = vi.fn(() => ({
        fillStyle: '',
        fillRect: mockFillRect,
        drawImage: mockDrawImage,
      }));
      HTMLCanvasElement.prototype.getContext = mockGetContext as any;
    });

    afterEach(() => {
      globalThis.URL.createObjectURL = originalCreateObjectURL;
      globalThis.URL.revokeObjectURL = originalRevokeObjectURL;
      globalThis.AudioContext = originalAudioContext;
      vi.restoreAllMocks();
    });

    it('presents an image in fixed 1920x1080 canvas letterboxed and captures stream', async () => {
      const origImage = globalThis.Image;
      class MockImage {
        naturalWidth = 800;
        naturalHeight = 600;
        complete = false;
        onload: (() => void) | null = null;
        set src(_v: string) {
          setTimeout(() => {
            this.complete = true;
            this.onload?.();
          }, 0);
        }
      }
      globalThis.Image = MockImage as any;

      try {
        const file = new File(['fake-image-bytes'], 'photo.png', { type: 'image/png' });
        const { stream, stop } = await presentFile(file);

        expect(mockCaptureStream).toHaveBeenCalledWith(30);
        expect(stream.getVideoTracks().length).toBe(1);
        // A picture is text and detail: it carries no hint and is sent as a screen.
        expect(mockVideoTrack.contentHint).toBeUndefined();
        expect(mockFillRect).toHaveBeenCalledWith(0, 0, 1920, 1080);
        expect(mockDrawImage).toHaveBeenCalled();

        stop();
        expect(mockVideoTrack.stop).toHaveBeenCalled();
        expect(globalThis.URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-file');
      } finally {
        globalThis.Image = origImage;
      }
    });

    it('repaints an image on a timer so captureStream emits frames continuously, and clears timer on stop', async () => {
      vi.useFakeTimers();
      const origImage = globalThis.Image;
      class MockImage {
        naturalWidth = 800;
        naturalHeight = 600;
        complete = false;
        onload: (() => void) | null = null;
        set src(_v: string) {
          this.complete = true;
          this.onload?.();
        }
      }
      globalThis.Image = MockImage as any;

      try {
        const file = new File(['fake-image-bytes'], 'photo.png', { type: 'image/png' });
        const { stop } = await presentFile(file);

        expect(mockDrawImage).toHaveBeenCalledTimes(1);

        // Advance by 1 second (~5 frames at 5 fps / 200 ms interval)
        vi.advanceTimersByTime(1000);
        expect(mockDrawImage.mock.calls.length).toBeGreaterThanOrEqual(5);

        const callCountBeforeStop = mockDrawImage.mock.calls.length;
        stop();

        // Advancing time further should not trigger any more drawImage calls
        vi.advanceTimersByTime(1000);
        expect(mockDrawImage.mock.calls.length).toBe(callCountBeforeStop);
      } finally {
        globalThis.Image = origImage;
        vi.useRealTimers();
      }
    });

    it('presents a video in fixed 1920x1080 canvas, loops, plays muted locally, and adds audio track', async () => {
      const mockAudioTrack = { kind: 'audio', id: 'video-audio', stop: vi.fn() };
      const mockDest = {
        stream: {
          getAudioTracks: () => [mockAudioTrack],
          getTracks: () => [mockAudioTrack],
        },
      };
      const mockSource = { connect: vi.fn() };
      const mockSpeakers = { id: 'speakers' };
      const mockCloseAudio = vi.fn().mockResolvedValue(undefined);
      class MockAudioContext {
        createMediaElementSource = vi.fn(() => mockSource);
        createMediaStreamDestination = vi.fn(() => mockDest);
        destination = mockSpeakers;
        close = mockCloseAudio;
      }
      globalThis.AudioContext = MockAudioContext as any;

      const origPlay = HTMLMediaElement.prototype.play;
      const origPause = HTMLMediaElement.prototype.pause;
      HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
      HTMLMediaElement.prototype.pause = vi.fn();

      try {
        const file = new File(['fake-video-bytes'], 'clip.mp4', { type: 'video/mp4' });
        const { stream, stop } = await presentFile(file);

        expect(mockCaptureStream).toHaveBeenCalledWith(30);
        expect(mockSource.connect).toHaveBeenCalledWith(mockDest);
        expect(mockSource.connect).not.toHaveBeenCalledWith(mockSpeakers);
        expect(document.querySelector('audio')).toBeNull();
        // Video audio track must be added to the presented stream
        expect(stream.getAudioTracks()).toContain(mockAudioTrack);
        // A video is motion: marked here so it is not sent at a screen's frame rate.
        expect(mockVideoTrack.contentHint).toBe('motion');

        stop();
        expect(mockVideoTrack.stop).toHaveBeenCalled();
        expect(mockAudioTrack.stop).toHaveBeenCalled();
        expect(mockCloseAudio).toHaveBeenCalled();
      } finally {
        HTMLMediaElement.prototype.play = origPlay;
        HTMLMediaElement.prototype.pause = origPause;
      }
    });

    it('plays a video on this device too when asked to monitor it', async () => {
      const mockAudioTrack = { kind: 'audio', id: 'video-audio', stop: vi.fn() };
      const mockDest = {
        stream: {
          getAudioTracks: () => [mockAudioTrack],
          getTracks: () => [mockAudioTrack],
        },
      };
      const mockSource = { connect: vi.fn() };
      const mockSpeakers = { id: 'speakers' };
      class MockAudioContext {
        createMediaElementSource = vi.fn(() => mockSource);
        createMediaStreamDestination = vi.fn(() => mockDest);
        destination = mockSpeakers;
        close = vi.fn().mockResolvedValue(undefined);
      }
      globalThis.AudioContext = MockAudioContext as any;

      const origPlay = HTMLMediaElement.prototype.play;
      const origPause = HTMLMediaElement.prototype.pause;
      HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
      HTMLMediaElement.prototype.pause = vi.fn();

      try {
        const file = new File(['fake-video-bytes'], 'clip.mp4', { type: 'video/mp4' });
        const { stream, stop } = await presentFile(file, true);

        // Through an element, so it goes to the chosen speaker; never the graph's own output.
        expect(mockSource.connect).not.toHaveBeenCalledWith(mockSpeakers);
        expect((document.querySelector('audio') as { srcObject?: unknown } | null)?.srcObject).toBe(
          mockDest.stream
        );
        // The call still gets the sound.
        expect(mockSource.connect).toHaveBeenCalledWith(mockDest);
        expect(stream.getAudioTracks()).toContain(mockAudioTrack);
        stop();
        expect(document.querySelector('audio')).toBeNull();
      } finally {
        HTMLMediaElement.prototype.play = origPlay;
        HTMLMediaElement.prototype.pause = origPause;
      }
    });
  });
});
