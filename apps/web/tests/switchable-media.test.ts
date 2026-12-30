import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  SwitchableMedia,
  isTrackGeneratorSupported,
} from '@/lib/switchable-media';
import { MIC_POLL_MS, MIC_SILENT_AFTER_MS } from '@/lib/mic-watch';
import { installStableGraph } from './stable-graph-fakes';

function createMockTrack(kind: 'audio' | 'video', id: string, settings: Record<string, unknown> = {}) {
  return {
    kind,
    id,
    enabled: true,
    stop: vi.fn(),
    getSettings: vi.fn(() => ({ deviceId: id, ...settings })),
    getCapabilities: vi.fn(() => ({})),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as MediaStreamTrack;
}

function createMockStream(audioTrack?: MediaStreamTrack, videoTrack?: MediaStreamTrack) {
  const tracks: MediaStreamTrack[] = [];
  if (audioTrack) tracks.push(audioTrack);
  if (videoTrack) tracks.push(videoTrack);
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
    addTrack: vi.fn((t: MediaStreamTrack) => tracks.push(t)),
    removeTrack: vi.fn((t: MediaStreamTrack) => {
      const idx = tracks.indexOf(t);
      if (idx !== -1) tracks.splice(idx, 1);
    }),
  } as unknown as MediaStream;
}

function stubHeldGetUserMedia(userAgent = 'test-desktop') {
  const answers: { arrives: (...tracks: MediaStreamTrack[]) => void; fails: (e: Error) => void }[] = [];
  const getUserMedia = vi.fn(
    (_constraints: MediaStreamConstraints) =>
      new Promise<MediaStream>((resolve, reject) =>
        answers.push({ arrives: (...tracks) => resolve(new MediaStream(tracks)), fails: reject })
      )
  );
  vi.stubGlobal('navigator', { userAgent, mediaDevices: { getUserMedia } });
  return { answers, getUserMedia };
}

describe('SwitchableMedia', () => {
  let originalAudioContext: unknown;
  let originalMSTG: unknown;
  let originalMSTP: unknown;
  let originalMediaStream: unknown;

  beforeEach(() => {
    originalAudioContext = (globalThis as any).AudioContext;
    originalMSTG = (globalThis as any).MediaStreamTrackGenerator;
    originalMSTP = (globalThis as any).MediaStreamTrackProcessor;
    originalMediaStream = (globalThis as any).MediaStream;

    (globalThis as any).MediaStream = class MockMediaStream {
      private _tracks: MediaStreamTrack[];
      constructor(tracks: MediaStreamTrack[] = []) {
        this._tracks = [...tracks];
      }
      getTracks() {
        return this._tracks;
      }
      getAudioTracks() {
        return this._tracks.filter((t) => t.kind === 'audio');
      }
      getVideoTracks() {
        return this._tracks.filter((t) => t.kind === 'video');
      }
      addTrack(t: MediaStreamTrack) {
        this._tracks.push(t);
      }
      removeTrack(t: MediaStreamTrack) {
        const i = this._tracks.indexOf(t);
        if (i !== -1) this._tracks.splice(i, 1);
      }
    };
  });

  afterEach(() => {
    (globalThis as any).AudioContext = originalAudioContext;
    (globalThis as any).MediaStreamTrackGenerator = originalMSTG;
    (globalThis as any).MediaStreamTrackProcessor = originalMSTP;
    (globalThis as any).MediaStream = originalMediaStream;
    vi.restoreAllMocks();
  });

  describe('when MediaStreamTrackGenerator is supported', () => {
    let mockWriter: { write: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
    let mockGeneratorTrack: MediaStreamTrack;
    let mockReader: { read: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> };
    let mockDestTrack: MediaStreamTrack;
    let mockAudioCtx: any;
    let mockSourceNode: any;
    let mockDestinationNode: any;

    beforeEach(() => {
      mockWriter = {
        write: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
      };
      mockGeneratorTrack = {
        kind: 'video',
        id: 'stable-gen-track-id',
        enabled: true,
        stop: vi.fn(),
        getSettings: vi.fn(() => ({})),
        getCapabilities: vi.fn(() => ({})),
      } as unknown as MediaStreamTrack;

      (globalThis as any).MediaStreamTrackGenerator = vi.fn().mockImplementation(() => {
        return Object.assign(mockGeneratorTrack, {
          writable: {
            getWriter: () => mockWriter,
          },
        });
      });

      mockReader = {
        read: vi.fn().mockResolvedValue({ done: true, value: null }),
        cancel: vi.fn().mockResolvedValue(undefined),
      };

      (globalThis as any).MediaStreamTrackProcessor = vi.fn().mockImplementation(() => {
        return {
          readable: {
            getReader: () => mockReader,
          },
        };
      });

      mockDestTrack = {
        kind: 'audio',
        id: 'stable-dest-audio-id',
        enabled: true,
        stop: vi.fn(),
        getSettings: vi.fn(() => ({ sampleRate: 48000, channelCount: 2 })),
      } as unknown as MediaStreamTrack;

      mockSourceNode = {
        connect: vi.fn(),
        disconnect: vi.fn(),
      };

      mockDestinationNode = {
        stream: new (globalThis as any).MediaStream([mockDestTrack]),
        channelCount: 2,
        channelCountMode: 'max',
      };

      mockAudioCtx = {
        sampleRate: 48000,
        state: 'running',
        createMediaStreamDestination: vi.fn(() => mockDestinationNode),
        createMediaStreamSource: vi.fn(() => mockSourceNode),
        close: vi.fn().mockResolvedValue(undefined),
      };

      (globalThis as any).AudioContext = vi.fn().mockImplementation(() => mockAudioCtx);
    });

    it('detects track generator support', () => {
      expect(isTrackGeneratorSupported()).toBe(true);
    });

    it('builds the audio graph at 48 kHz for a microphone at another rate', () => {
      const mic = createMockTrack('audio', 'mic-1', { sampleRate: 44100, channelCount: 1 });
      const lobbyStream = createMockStream(mic);
      new SwitchableMedia(lobbyStream);
      expect((globalThis as any).AudioContext).toHaveBeenCalledWith({ sampleRate: 48000 });
      expect(mockDestinationNode.channelCount).toBe(1);
      expect(mockDestinationNode.channelCountMode).toBe('explicit');
    });

    it('defaults destination channelCount to 1 when mic reports no channelCount', () => {
      const mic = createMockTrack('audio', 'mic-1', { sampleRate: 44100 });
      const lobbyStream = createMockStream(mic);
      new SwitchableMedia(lobbyStream);
      expect(mockDestinationNode.channelCount).toBe(1);
    });

    it('records a two-channel mic in mono unless stereo was asked for', () => {
      mockDestinationNode.channelCount = 0;
      const mic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 2 });
      new SwitchableMedia(createMockStream(mic));
      expect(mockDestinationNode.channelCount).toBe(1);
    });

    it('records two channels when stereo was asked for and the mic has two', () => {
      mockDestinationNode.channelCount = 0;
      const mic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 2 });
      new SwitchableMedia(createMockStream(mic), { stereo: true });
      expect(mockDestinationNode.channelCount).toBe(2);
    });

    it('records one channel when stereo was asked for but the mic has one', () => {
      mockDestinationNode.channelCount = 0;
      const mic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
      new SwitchableMedia(createMockStream(mic), { stereo: true });
      expect(mockDestinationNode.channelCount).toBe(1);
    });

    // The WAV writer and the AAC muxer fix their channel count on the first
    // frame, so a microphone picked later is mixed to the count set at join.
    it('keeps the channel count set at join when the mic is switched', async () => {
      mockDestinationNode.channelCount = 0;
      const mono = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
      const stereoMic = createMockTrack('audio', 'mic-2', { sampleRate: 48000, channelCount: 2 });
      vi.stubGlobal('navigator', {
        userAgent: 'test-desktop',
        mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(createMockStream(stereoMic)) },
      });
      const sm = new SwitchableMedia(createMockStream(mono), { stereo: true });
      expect(mockDestinationNode.channelCount).toBe(1);

      await sm.switchMic('mic-2');
      expect(mockDestinationNode.channelCount).toBe(1);
    });

    it('resumes suspended AudioContext on construction', () => {
      const resume = vi.fn().mockResolvedValue(undefined);
      (globalThis as any).AudioContext = vi.fn().mockImplementation(() => ({
        ...mockAudioCtx,
        state: 'suspended',
        resume,
      }));
      const mic = createMockTrack('audio', 'mic-1');
      new SwitchableMedia(createMockStream(mic));
      expect(resume).toHaveBeenCalled();
    });

    it('initializes stable audio track enabled state from mic track', () => {
      const mic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
      mic.enabled = false;
      const sm = new SwitchableMedia(createMockStream(mic));
      expect(sm.stream.getAudioTracks()[0]?.enabled).toBe(false);
    });

    it('closes the audio context on stop', () => {
      const mic = createMockTrack('audio', 'mic-1');
      const sm = new SwitchableMedia(createMockStream(mic));
      sm.stop();
      expect(mockAudioCtx.close).toHaveBeenCalled();
    });

    it('swaps camera and mic sources without changing stable track IDs, and stops the old devices', async () => {
      const initialCam = createMockTrack('video', 'cam-1', { width: 1280, height: 720 });
      const initialMic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
      const lobbyStream = createMockStream(initialMic, initialCam);

      const nextCam = createMockTrack('video', 'cam-2', { width: 1920, height: 1080 });
      const nextMic = createMockTrack('audio', 'mic-2', { sampleRate: 44100, channelCount: 2 });

      const getUserMedia = vi.fn().mockImplementation(async (constraints: MediaStreamConstraints) => {
        if (constraints.video) {
          return createMockStream(undefined, nextCam);
        }
        if (constraints.audio) {
          return createMockStream(nextMic, undefined);
        }
        throw new Error('invalid request');
      });

      vi.stubGlobal('navigator', {
        userAgent: 'test-desktop',
        mediaDevices: { getUserMedia },
      });

      const sm = new SwitchableMedia(lobbyStream);

      expect(sm.stream.getVideoTracks()[0]?.id).toBe('stable-gen-track-id');
      expect(sm.stream.getAudioTracks()[0]?.id).toBe('stable-dest-audio-id');
      expect(sm.isFallback).toBe(false);

      // Real settings come from the real track
      expect(sm.stream.getVideoTracks()[0]?.getSettings().deviceId).toBe('cam-1');
      expect(sm.stream.getVideoTracks()[0]?.getSettings().width).toBe(1280);

      // Switch camera
      await sm.switchCamera('cam-2');

      // The stable video track id MUST NOT change
      expect(sm.stream.getVideoTracks()[0]?.id).toBe('stable-gen-track-id');
      // But real settings now reflect the new device
      expect(sm.stream.getVideoTracks()[0]?.getSettings().deviceId).toBe('cam-2');
      expect(sm.stream.getVideoTracks()[0]?.getSettings().width).toBe(1920);

      // The old camera track was stopped
      expect(initialCam.stop).toHaveBeenCalled();
      // Reader on old track was cancelled
      expect(mockReader.cancel).toHaveBeenCalled();

      // Switch mic
      await sm.switchMic('mic-2');

      // The stable audio track id MUST NOT change
      expect(sm.stream.getAudioTracks()[0]?.id).toBe('stable-dest-audio-id');
      // Fixed AudioContext is kept; no second context is created
      expect((globalThis as any).AudioContext).toHaveBeenCalledTimes(1);
      // The old mic was disconnected and stopped
      expect(mockSourceNode.disconnect).toHaveBeenCalled();
      expect(initialMic.stop).toHaveBeenCalled();

      // Constraints re-applied with DSP off
      const audioCall = getUserMedia.mock.calls.find((call) => call[0].audio);
      expect(audioCall).toBeDefined();
      const audioConstraints = audioCall![0].audio;
      expect(audioConstraints.echoCancellation).toBe(false);
      expect(audioConstraints.noiseSuppression).toBe(false);
      expect(audioConstraints.autoGainControl).toBe(false);
      expect(audioConstraints.deviceId).toEqual({ exact: 'mic-2' });
    });

    it('preserves the active camera quality preset when switching cameras', async () => {
      // Camera started in 4K (height 2160)
      const initialCam = createMockTrack('video', 'cam-1', { width: 3840, height: 2160 });
      const initialMic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
      const lobbyStream = createMockStream(initialMic, initialCam);

      const nextCam = createMockTrack('video', 'cam-2', { width: 3840, height: 2160 });
      const getUserMedia = vi.fn().mockImplementation(async (constraints: MediaStreamConstraints) => {
        if (constraints.video) {
          return createMockStream(undefined, nextCam);
        }
        throw new Error('unexpected call');
      });

      vi.stubGlobal('navigator', {
        userAgent: 'test-desktop',
        mediaDevices: { getUserMedia },
      });

      // No qualityId passed in options, matching useRoom.join
      const sm = new SwitchableMedia(lobbyStream);
      await sm.switchCamera('cam-2');

      const videoCall = getUserMedia.mock.calls.find((call) => call[0].video);
      expect(videoCall).toBeDefined();
      const videoConstraints = videoCall![0].video as MediaTrackConstraints;
      expect(videoConstraints.height).toEqual({ ideal: 2160 });
      expect(videoConstraints.width).toEqual({ ideal: 3840 });
    });

    describe('frame rate across a camera switch', () => {
      // A lobby camera asked for `asked` fps that reports `delivered`.
      const lobbyCam = (delivered?: number, asked?: unknown) =>
        Object.assign(
          createMockTrack('video', 'cam-1', delivered === undefined ? {} : { frameRate: delivered }),
          asked === undefined ? {} : { getConstraints: () => ({ frameRate: asked }) }
        );
      const switchedTo = async (cam: MediaStreamTrack) => {
        const getUserMedia = vi.fn().mockResolvedValue(createMockStream(undefined, createMockTrack('video', 'cam-2')));
        vi.stubGlobal('navigator', { userAgent: 'test-desktop', mediaDevices: { getUserMedia } });
        const sm = new SwitchableMedia(createMockStream(createMockTrack('audio', 'mic-1'), cam));
        await sm.switchCamera('cam-2');
        return (getUserMedia.mock.calls[0]![0].video as MediaTrackConstraints).frameRate;
      };

      it('asks the new camera for the rate the lobby camera was asked for, not the one it delivered', async () => {
        expect(await switchedTo(lobbyCam(15, { ideal: 25 }))).toEqual({ ideal: 25 });
      });

      it('honours a bare number as the lobby camera request', async () => {
        expect(await switchedTo(lobbyCam(15, 25))).toEqual({ ideal: 25 });
      });

      it('falls back to the delivered rate, then to 30', async () => {
        expect(await switchedTo(lobbyCam(24))).toEqual({ ideal: 24 });
        expect(await switchedTo(lobbyCam())).toEqual({ ideal: 30 });
        expect(await switchedTo(lobbyCam(undefined, { ideal: 0 }))).toEqual({ ideal: 30 });
      });

      it('asks the reopened old camera for the same rate when a phone switch fails', async () => {
        const getUserMedia = vi
          .fn()
          .mockRejectedValueOnce(new Error('no rear camera'))
          .mockResolvedValue(createMockStream(undefined, createMockTrack('video', 'cam-1')));
        vi.stubGlobal('navigator', { userAgent: 'iPhone', mediaDevices: { getUserMedia } });
        const lobbyStream = createMockStream(createMockTrack('audio', 'mic-1'), lobbyCam(30, { ideal: 25 }));

        const sm = new SwitchableMedia(lobbyStream);
        await expect(sm.switchCamera('environment')).rejects.toThrow('no rear camera');

        expect(getUserMedia).toHaveBeenCalledTimes(2);
        const restored = getUserMedia.mock.calls[1]![0].video as MediaTrackConstraints;
        expect(restored.deviceId).toEqual({ exact: 'cam-1' });
        expect(restored.frameRate).toEqual({ ideal: 25 });
      });

      it('keeps the lobby rate for a later switch instead of the rate of the camera switched to', async () => {
        const cam2 = Object.assign(createMockTrack('video', 'cam-2', { frameRate: 30 }), {
          getConstraints: () => ({ frameRate: { ideal: 30 } }),
        });
        const getUserMedia = vi
          .fn()
          .mockResolvedValueOnce(createMockStream(undefined, cam2))
          .mockResolvedValue(createMockStream(undefined, createMockTrack('video', 'cam-3')));
        vi.stubGlobal('navigator', { userAgent: 'test-desktop', mediaDevices: { getUserMedia } });
        const lobbyStream = createMockStream(createMockTrack('audio', 'mic-1'), lobbyCam(15, { ideal: 25 }));

        const sm = new SwitchableMedia(lobbyStream);
        await sm.switchCamera('cam-2');
        await sm.switchCamera('cam-3');

        expect((getUserMedia.mock.calls[1]![0].video as MediaTrackConstraints).frameRate).toEqual({ ideal: 25 });
      });
    });

    it('exposes real active mic and camera device IDs across switches', async () => {
      const initialCam = createMockTrack('video', 'cam-1', { width: 1280, height: 720 });
      const initialMic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
      const lobbyStream = createMockStream(initialMic, initialCam);

      const nextCam = createMockTrack('video', 'cam-2');
      const nextMic = createMockTrack('audio', 'mic-2');

      const getUserMedia = vi.fn().mockImplementation(async (constraints: MediaStreamConstraints) => {
        if (constraints.video) return createMockStream(undefined, nextCam);
        if (constraints.audio) return createMockStream(nextMic, undefined);
        throw new Error('unexpected');
      });

      vi.stubGlobal('navigator', {
        userAgent: 'test-desktop',
        mediaDevices: { getUserMedia },
      });

      const sm = new SwitchableMedia(lobbyStream);
      expect(sm.activeMicId).toBe('mic-1');
      expect(sm.activeCamId).toBe('cam-1');

      await sm.switchMic('mic-2');
      expect(sm.activeMicId).toBe('mic-2');

      await sm.switchCamera('cam-2');
      expect(sm.activeCamId).toBe('cam-2');
    });

    describe('mic level watch', () => {
      let mockSplitter: { connect: ReturnType<typeof vi.fn> };
      let analysers: unknown[];
      let level: number;

      beforeEach(() => {
        vi.useFakeTimers();
        mockSplitter = { connect: vi.fn() };
        analysers = [];
        level = 0;
        mockAudioCtx.createChannelSplitter = vi.fn(() => mockSplitter);
        mockAudioCtx.createAnalyser = vi.fn(() => {
          const analyser = {
            fftSize: 2048,
            context: mockAudioCtx,
            getFloatTimeDomainData: (into: Float32Array) => {
              into.fill(level);
            },
          };
          analysers.push(analyser);
          return analyser;
        });
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it('reports a dead mic with the tap beside the recorded path', () => {
        const initialCam = createMockTrack('video', 'cam-1');
        const initialMic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
        const lobbyStream = createMockStream(initialMic, initialCam);

        level = 0;
        const onMicWarning = vi.fn();
        const sm = new SwitchableMedia(lobbyStream, { onMicWarning });

        expect(mockSourceNode.connect).toHaveBeenCalledWith(mockDestinationNode);
        expect(mockSourceNode.connect).toHaveBeenCalledWith(mockSplitter);
        expect(mockSplitter.connect).toHaveBeenCalledWith(analysers[0], 0);
        expect(mockSplitter.connect).toHaveBeenCalledWith(analysers[1], 1);
        expect(mockSplitter.connect).toHaveBeenCalledTimes(2);
        expect(mockAudioCtx.createChannelSplitter).toHaveBeenCalledWith(2);

        vi.advanceTimersByTime(MIC_SILENT_AFTER_MS + 2 * MIC_POLL_MS);
        expect(onMicWarning).toHaveBeenCalledTimes(1);
        expect(onMicWarning).toHaveBeenCalledWith('silent');

        sm.stop();
      });

      it('does not report silent when off in the app on purpose', () => {
        const initialCam = createMockTrack('video', 'cam-1');
        const initialMic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
        const lobbyStream = createMockStream(initialMic, initialCam);

        level = 0;
        const onMicWarning = vi.fn();
        const sm = new SwitchableMedia(lobbyStream, { onMicWarning });

        sm.setAudioEnabled(false);
        vi.advanceTimersByTime(6 * MIC_SILENT_AFTER_MS);
        expect(onMicWarning).not.toHaveBeenCalled();

        sm.setAudioEnabled(true);
        vi.advanceTimersByTime(MIC_SILENT_AFTER_MS + 2 * MIC_POLL_MS);
        expect(onMicWarning).toHaveBeenCalledWith('silent');

        sm.setAudioEnabled(false);
        vi.advanceTimersByTime(MIC_POLL_MS);
        expect(onMicWarning).toHaveBeenLastCalledWith(null);

        sm.stop();
      });

      it('watches a switched mic and judges it by its own on/off', async () => {
        const nextMic = createMockTrack('audio', 'mic-2');
        const getUserMedia = vi.fn().mockImplementation(async (constraints: MediaStreamConstraints) => {
          if (constraints.audio) return createMockStream(nextMic, undefined);
          throw new Error('unexpected');
        });

        vi.stubGlobal('navigator', {
          userAgent: 'test-desktop',
          mediaDevices: { getUserMedia },
        });

        const initialCam = createMockTrack('video', 'cam-1');
        const initialMic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
        const lobbyStream = createMockStream(initialMic, initialCam);

        level = 0;
        const onMicWarning = vi.fn();
        const sm = new SwitchableMedia(lobbyStream, { onMicWarning });

        const second = { connect: vi.fn(), disconnect: vi.fn() };
        mockAudioCtx.createMediaStreamSource.mockReturnValueOnce(second);

        await sm.switchMic('mic-2');
        expect(second.connect).toHaveBeenCalledWith(mockDestinationNode);
        expect(second.connect).toHaveBeenCalledWith(mockSplitter);

        sm.setAudioEnabled(false);
        vi.advanceTimersByTime(6 * MIC_SILENT_AFTER_MS);
        expect(onMicWarning).not.toHaveBeenCalled();

        sm.stop();
      });

      it('ends the watch on stop and does not throw on second stop', () => {
        const initialCam = createMockTrack('video', 'cam-1');
        const initialMic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
        const lobbyStream = createMockStream(initialMic, initialCam);

        level = 0;
        const onMicWarning = vi.fn();
        const sm = new SwitchableMedia(lobbyStream, { onMicWarning });

        sm.stop();
        vi.advanceTimersByTime(6 * MIC_SILENT_AFTER_MS);
        expect(onMicWarning).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);

        expect(() => sm.stop()).not.toThrow();
      });

      it('never stands in the way of joining or recording', () => {
        const initialCam = createMockTrack('video', 'cam-1');
        const initialMic = createMockTrack('audio', 'mic-1', { sampleRate: 48000, channelCount: 1 });
        const lobbyStream = createMockStream(initialMic, initialCam);

        // Without onMicWarning
        const sm1 = new SwitchableMedia(lobbyStream);
        expect(mockAudioCtx.createAnalyser).not.toHaveBeenCalled();
        expect(mockAudioCtx.createChannelSplitter).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
        sm1.stop();

        // With onMicWarning and throwing createAnalyser
        mockAudioCtx.createAnalyser = vi.fn(() => {
          throw new Error('analyser not supported');
        });
        const onMicWarning = vi.fn();
        const sm2 = new SwitchableMedia(lobbyStream, { onMicWarning });
        expect(sm2.stream.getAudioTracks()[0]?.id).toBe('stable-dest-audio-id');
        expect(vi.getTimerCount()).toBe(0);
        vi.advanceTimersByTime(6 * MIC_SILENT_AFTER_MS);
        expect(onMicWarning).not.toHaveBeenCalled();
        sm2.stop();
      });
    });
  });

  describe('fallback mode when MediaStreamTrackGenerator is missing', () => {
    let audioCtxSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      delete (globalThis as any).MediaStreamTrackGenerator;
      delete (globalThis as any).MediaStreamTrackProcessor;
      audioCtxSpy = vi.fn();
      (globalThis as any).AudioContext = audioCtxSpy;
    });

    it('chooses the fallback path when MSTG is missing', () => {
      expect(isTrackGeneratorSupported()).toBe(false);
      const cam = createMockTrack('video', 'cam-1');
      const mic = createMockTrack('audio', 'mic-1');
      const lobbyStream = createMockStream(mic, cam);

      const sm = new SwitchableMedia(lobbyStream);
      expect(sm.isFallback).toBe(true);
      expect(audioCtxSpy).not.toHaveBeenCalled();
      // Keeps the raw tracks directly
      expect(sm.stream.getVideoTracks()[0]?.id).toBe('cam-1');
      expect(sm.stream.getAudioTracks()[0]?.id).toBe('mic-1');
    });

    it('asks a switched camera for the lobby camera frame rate', async () => {
      const cam = Object.assign(createMockTrack('video', 'cam-1', { frameRate: 15 }), {
        getConstraints: () => ({ frameRate: { ideal: 25 } }),
      });
      const lobbyStream = createMockStream(createMockTrack('audio', 'mic-1'), cam);
      const getUserMedia = vi.fn().mockResolvedValue(createMockStream(undefined, createMockTrack('video', 'cam-2')));
      vi.stubGlobal('navigator', { userAgent: 'test-safari', mediaDevices: { getUserMedia } });

      const sm = new SwitchableMedia(lobbyStream);
      await sm.switchCamera('cam-2');

      expect((getUserMedia.mock.calls[0]![0].video as MediaTrackConstraints).frameRate).toEqual({ ideal: 25 });
    });

    it.each([false, true])('hands over the new camera as on or off as the old one was (%s)', async (enabled) => {
      const oldCam = createMockTrack('video', 'cam-1');
      oldCam.enabled = enabled;
      const getUserMedia = vi.fn().mockResolvedValue(createMockStream(undefined, createMockTrack('video', 'cam-2')));
      vi.stubGlobal('navigator', { userAgent: 'test-safari', mediaDevices: { getUserMedia } });
      const handedOver: boolean[] = [];

      const sm = new SwitchableMedia(createMockStream(createMockTrack('audio', 'mic-1'), oldCam), {
        onTrackReplaced: (_kind, newTrack) => handedOver.push(newTrack.enabled),
      });
      await sm.switchCamera('cam-2');

      expect(handedOver).toEqual([enabled]);
    });

    it('uses replaceTrack on peer senders and refuses switching during a take', async () => {
      const initialCam = createMockTrack('video', 'cam-1');
      const initialMic = createMockTrack('audio', 'mic-1');
      const lobbyStream = createMockStream(initialMic, initialCam);

      const nextCam = createMockTrack('video', 'cam-2');
      const getUserMedia = vi.fn().mockResolvedValue(createMockStream(undefined, nextCam));

      vi.stubGlobal('navigator', {
        userAgent: 'test-safari',
        mediaDevices: { getUserMedia },
      });

      let recording = false;
      const onTrackReplaced = vi.fn();

      const sm = new SwitchableMedia(lobbyStream, {
        isRecording: () => recording,
        onTrackReplaced,
      });

      // While NOT recording, switching succeeds and notifies peer replacement
      await sm.switchCamera('cam-2');
      expect(onTrackReplaced).toHaveBeenCalledWith('video', nextCam, initialCam);
      expect(initialCam.stop).toHaveBeenCalled();
      expect(sm.stream.getVideoTracks()[0]?.id).toBe('cam-2');

      // Now start a take
      recording = true;

      // During a take, switching is refused
      await expect(sm.switchCamera('cam-1')).rejects.toThrow(/after this take/i);
    });
  });
});

describe('SwitchableMedia: the stable video track answers for the real camera', () => {
  class FakeStream {
    private tracks: MediaStreamTrack[];
    constructor(tracks: MediaStreamTrack[] = []) {
      this.tracks = [...tracks];
    }
    getTracks() {
      return this.tracks;
    }
    getAudioTracks() {
      return this.tracks.filter((t) => t.kind === 'audio');
    }
    getVideoTracks() {
      return this.tracks.filter((t) => t.kind === 'video');
    }
  }

  // The camera-control constraints are not in the DOM typings.
  const ask = (set: object) => ({ advanced: [set] }) as MediaTrackConstraints;

  function camera(id: string, constraints: object) {
    return {
      kind: 'video',
      id,
      enabled: true,
      stop: vi.fn(),
      getSettings: vi.fn(() => ({ deviceId: id })),
      getCapabilities: vi.fn(() => ({})),
      getConstraints: vi.fn(() => constraints),
      applyConstraints: vi.fn().mockResolvedValue(undefined),
    } as unknown as MediaStreamTrack;
  }

  beforeEach(() => {
    vi.stubGlobal('MediaStream', FakeStream);
    installStableGraph();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends constraints to the real camera and reads its constraints back', async () => {
    const cam = camera('cam-1', { width: 1280, advanced: [{ zoom: 2 }] });
    const sm = new SwitchableMedia(new FakeStream([cam]) as unknown as MediaStream);
    const stable = sm.stream.getVideoTracks()[0]!;

    expect(stable.getConstraints()).toEqual({ width: 1280, advanced: [{ zoom: 2 }] });
    await stable.applyConstraints(ask({ exposureTime: 100 }));
    expect(cam.applyConstraints).toHaveBeenCalledWith({ advanced: [{ exposureTime: 100 }] });
  });

  it('reaches the new camera after a switch, through the same track', async () => {
    const first = camera('cam-1', { width: 1280 });
    const second = camera('cam-2', { width: 640 });
    vi.stubGlobal('navigator', {
      userAgent: 'test',
      mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(new FakeStream([second])) },
    });
    const sm = new SwitchableMedia(new FakeStream([first]) as unknown as MediaStream);
    const stable = sm.stream.getVideoTracks()[0]!;

    await sm.switchCamera('cam-2');

    expect(sm.stream.getVideoTracks()[0]).toBe(stable);
    expect(sm.stream.getVideoTracks()).toHaveLength(1);
    expect(stable.getConstraints()).toEqual({ width: 640 });
    await stable.applyConstraints(ask({ zoom: 3 }));
    expect(second.applyConstraints).toHaveBeenCalledWith({ advanced: [{ zoom: 3 }] });
    expect(first.applyConstraints).not.toHaveBeenCalled();
  });
});

describe.each([
  ['the stable stream', true],
  ['the raw tracks (no track generator)', false],
])('SwitchableMedia, %s: the picture shape across a camera switch', (_name, stable) => {
  class FakeStream {
    private tracks: MediaStreamTrack[];
    constructor(tracks: MediaStreamTrack[] = []) {
      this.tracks = [...tracks];
    }
    getTracks() {
      return this.tracks;
    }
    getAudioTracks() {
      return this.tracks.filter((t) => t.kind === 'audio');
    }
    getVideoTracks() {
      return this.tracks.filter((t) => t.kind === 'video');
    }
    addTrack(t: MediaStreamTrack) {
      this.tracks.push(t);
    }
    removeTrack(t: MediaStreamTrack) {
      this.tracks = this.tracks.filter((x) => x !== t);
    }
  }
  // A lobby camera that was asked for `asked`, and that delivers 1080 lines.
  const lobbyCam = (asked: object, delivered: Record<string, unknown> = { height: 1080 }) =>
    Object.assign(createMockTrack('video', 'cam-1', delivered), { getConstraints: () => asked });
  const media = (asked: object, delivered?: Record<string, unknown>) =>
    new FakeStream([createMockTrack('audio', 'mic-1'), lobbyCam(asked, delivered)]) as unknown as MediaStream;
  const sizeAsked = (call: unknown[]) => {
    const v = (call[0] as { video: MediaTrackConstraints }).video;
    return [v.width, v.height];
  };
  const desktop = () => {
    const getUserMedia = vi.fn().mockResolvedValue(new FakeStream([createMockTrack('video', 'cam-2')]));
    vi.stubGlobal('navigator', { userAgent: 'test-desktop', mediaDevices: { getUserMedia } });
    return getUserMedia;
  };

  beforeEach(() => {
    vi.stubGlobal('MediaStream', FakeStream);
    if (stable) installStableGraph();
    else vi.stubGlobal('MediaStreamTrackGenerator', undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks the new camera for a portrait picture when the lobby camera was asked for one', async () => {
    const getUserMedia = desktop();
    const sm = new SwitchableMedia(media({ width: { ideal: 608 }, height: { ideal: 1080 } }));
    expect(sm.isFallback).toBe(!stable);
    await sm.switchCamera('cam-2');
    expect(sizeAsked(getUserMedia.mock.calls[0]!)).toEqual([{ ideal: 608 }, { ideal: 1080 }]);
  });

  it('asks for a wide picture when the lobby camera was asked for one', async () => {
    const getUserMedia = desktop();
    const sm = new SwitchableMedia(media({ width: { ideal: 1920 }, height: { ideal: 1080 } }));
    await sm.switchCamera('cam-2');
    expect(sizeAsked(getUserMedia.mock.calls[0]!)).toEqual([{ ideal: 1920 }, { ideal: 1080 }]);
  });

  it('reads the shape from bare numbers too', async () => {
    const getUserMedia = desktop();
    const sm = new SwitchableMedia(media({ width: 608, height: 1080 }));
    await sm.switchCamera('cam-2');
    expect(sizeAsked(getUserMedia.mock.calls[0]!)).toEqual([{ ideal: 608 }, { ideal: 1080 }]);
  });

  it('is wide when the lobby camera was asked for no size', async () => {
    const getUserMedia = desktop();
    const sm = new SwitchableMedia(media({}));
    await sm.switchCamera('cam-2');
    expect(sizeAsked(getUserMedia.mock.calls[0]!)).toEqual([{ ideal: 1920 }, { ideal: 1080 }]);
  });

  it('reads the shape from the delivered size when the constraints carry none', async () => {
    const getUserMedia = desktop();
    const sm = new SwitchableMedia(media({}, { width: 608, height: 1080 }));
    await sm.switchCamera('cam-2');
    expect(sizeAsked(getUserMedia.mock.calls[0]!)).toEqual([{ ideal: 608 }, { ideal: 1080 }]);
  });

  it('asks for a wide picture when the constraints carry none and the delivered size is wide', async () => {
    const getUserMedia = desktop();
    const sm = new SwitchableMedia(media({}, { width: 1920, height: 1080 }));
    await sm.switchCamera('cam-2');
    expect(sizeAsked(getUserMedia.mock.calls[0]!)).toEqual([{ ideal: 1920 }, { ideal: 1080 }]);
  });

  it.runIf(stable)('asks the reopened old camera for the same shape when a phone switch fails', async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new Error('no rear camera'))
      .mockResolvedValue(new FakeStream([createMockTrack('video', 'cam-1')]));
    vi.stubGlobal('navigator', { userAgent: 'iPhone', mediaDevices: { getUserMedia } });
    const sm = new SwitchableMedia(media({ width: { ideal: 608 }, height: { ideal: 1080 } }));
    await expect(sm.switchCamera('environment')).rejects.toThrow('no rear camera');
    expect(sizeAsked(getUserMedia.mock.calls[0]!)).toEqual([{ ideal: 608 }, { ideal: 1080 }]);
    expect(sizeAsked(getUserMedia.mock.calls[1]!)).toEqual([{ ideal: 608 }, { ideal: 1080 }]);
  });

  it('asks a phone for a wide picture when the constraints carry none and its picture is upright', async () => {
    const getUserMedia = vi.fn().mockResolvedValue(new FakeStream([createMockTrack('video', 'cam-2')]));
    vi.stubGlobal('navigator', { userAgent: 'iPhone', mediaDevices: { getUserMedia } });
    const sm = new SwitchableMedia(media({}, { width: 1080, height: 1920 }));
    await sm.switchCamera('cam-2');
    expect(sizeAsked(getUserMedia.mock.calls[0]!)).toEqual([{ ideal: 3840 }, { ideal: 2160 }]);
  });
});

describe.each([
  ['the stable stream', true],
  ['the raw tracks (no track generator)', false],
])('SwitchableMedia, %s: a device that arrives after stop()', (_name, stable) => {
  /** The lobby's devices, and a getUserMedia whose every answer waits for the test. */
  const waiting = (userAgent = 'test-desktop') => {
    const { answers } = stubHeldGetUserMedia(userAgent);
    const onTrackReplaced = vi.fn();
    const lobby = new MediaStream([createMockTrack('audio', 'mic-1'), createMockTrack('video', 'cam-1')]);
    const sm = new SwitchableMedia(lobby, { onTrackReplaced });
    expect(sm.isFallback).toBe(!stable);
    return { sm, answers, onTrackReplaced };
  };

  beforeEach(() => {
    if (stable) installStableGraph();
    else vi.stubGlobal('MediaStreamTrackGenerator', undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stops a camera and uses it for nothing', async () => {
    const { sm, answers, onTrackReplaced } = waiting();
    const late = createMockTrack('video', 'cam-2');
    const pending = sm.switchCamera('cam-2');
    sm.stop();
    answers[0]!.arrives(late);
    await pending;

    expect(late.stop).toHaveBeenCalled();
    expect(sm.currentCameraTrack?.id).toBe('cam-1');
    expect(onTrackReplaced).not.toHaveBeenCalled();
  });

  it('stops a microphone and uses it for nothing', async () => {
    const { sm, answers, onTrackReplaced } = waiting();
    const late = createMockTrack('audio', 'mic-2');
    const pending = sm.switchMic('mic-2');
    sm.stop();
    answers[0]!.arrives(late);
    await pending;

    expect(late.stop).toHaveBeenCalled();
    expect(sm.currentMicTrack?.id).toBe('mic-1');
    expect(onTrackReplaced).not.toHaveBeenCalled();
  });

  it.runIf(stable)('stops a camera when stop() runs while the old reader is being cancelled', async () => {
    let cancelled!: () => void;
    const cancel = vi.fn(() => new Promise<void>((resolve) => (cancelled = resolve)));
    vi.stubGlobal(
      'MediaStreamTrackProcessor',
      vi.fn(() => ({ readable: { getReader: () => ({ read: vi.fn().mockResolvedValue({ done: true }), cancel }) } }))
    );
    const { sm, answers } = waiting();
    const late = createMockTrack('video', 'cam-2');
    const pending = sm.switchCamera('cam-2');
    answers[0]!.arrives(late);
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    sm.stop();
    cancelled();
    await pending;

    expect(late.stop).toHaveBeenCalled();
    expect(sm.currentCameraTrack?.id).toBe('cam-1');
  });

  it.runIf(stable)('asks for no camera again when a phone switch fails after stop()', async () => {
    const { sm } = waiting('iPhone');
    const getUserMedia = vi.fn().mockRejectedValue(new Error('no rear camera'));
    vi.stubGlobal('navigator', { userAgent: 'iPhone', mediaDevices: { getUserMedia } });
    const pending = sm.switchCamera('environment');
    sm.stop();

    await expect(pending).rejects.toThrow('no rear camera');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it.runIf(stable)('stops the old camera of a phone when it arrives after stop()', async () => {
    const { sm, answers } = waiting('iPhone');
    const again = createMockTrack('video', 'cam-1-again');
    const failed = expect(sm.switchCamera('environment')).rejects.toThrow('no rear camera');
    answers[0]!.fails(new Error('no rear camera'));
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    sm.stop();
    answers[1]!.arrives(again);
    await failed;

    expect(again.stop).toHaveBeenCalled();
    expect(sm.currentCameraTrack?.id).toBe('cam-1');
  });
});

describe('SwitchableMedia: overlapping camera and microphone changes', () => {
  const waiting = (options: { stable?: boolean; userAgent?: string } = {}) => {
    const { stable = true, userAgent = 'test-desktop' } = options;
    if (stable) installStableGraph();
    else vi.stubGlobal('MediaStreamTrackGenerator', undefined);

    const { answers, getUserMedia } = stubHeldGetUserMedia(userAgent);
    const cam1 = createMockTrack('video', 'cam-1');
    const mic1 = createMockTrack('audio', 'mic-1');
    const sm = new SwitchableMedia(new MediaStream([mic1, cam1]));
    expect(sm.isFallback).toBe(!stable);
    return { sm, cam1, mic1, answers, getUserMedia };
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('runs overlapping camera switches one at a time and stops every camera on stop() (stable stream)', async () => {
    const { sm, cam1, answers, getUserMedia } = waiting();
    const cam2 = createMockTrack('video', 'cam-2');
    const cam3 = createMockTrack('video', 'cam-3');

    const first = sm.switchCamera('cam-2');
    const second = sm.switchCamera('cam-3');
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    answers[0]!.arrives(cam2);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    answers[1]!.arrives(cam3);
    await Promise.all([first, second]);

    sm.stop();
    expect(cam1.stop).toHaveBeenCalled();
    expect(cam2.stop).toHaveBeenCalled();
    expect(cam3.stop).toHaveBeenCalled();
    expect(sm.currentCameraTrack?.id).toBe('cam-3');
  });

  it('runs overlapping microphone switches one at a time and stops every microphone on stop() (stable stream)', async () => {
    const { sm, mic1, answers, getUserMedia } = waiting();
    const mic2 = createMockTrack('audio', 'mic-2');
    const mic3 = createMockTrack('audio', 'mic-3');

    const first = sm.switchMic('mic-2');
    const second = sm.switchMic('mic-3');
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    answers[0]!.arrives(mic2);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    answers[1]!.arrives(mic3);
    await Promise.all([first, second]);

    sm.stop();
    expect(mic1.stop).toHaveBeenCalled();
    expect(mic2.stop).toHaveBeenCalled();
    expect(mic3.stop).toHaveBeenCalled();
    expect(sm.currentMicTrack?.id).toBe('mic-3');
  });

  it('restores the phone camera after a failed switch before starting a queued camera switch', async () => {
    const { sm, cam1, answers, getUserMedia } = waiting({ userAgent: 'iPhone' });
    const cam1Again = createMockTrack('video', 'cam-1-again');
    const cam3 = createMockTrack('video', 'cam-3');

    const failed = expect(sm.switchCamera('environment')).rejects.toThrow('no rear camera');
    const second = sm.switchCamera('cam-3');
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    answers[0]!.fails(new Error('no rear camera'));
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    expect((getUserMedia.mock.calls[1]![0].video as MediaTrackConstraints).deviceId).toEqual({ exact: 'cam-1' });

    answers[1]!.arrives(cam1Again);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(3));
    expect((getUserMedia.mock.calls[2]![0].video as MediaTrackConstraints).deviceId).toEqual({ exact: 'cam-3' });

    answers[2]!.arrives(cam3);
    await Promise.all([failed, second]);

    sm.stop();
    expect(cam1.stop).toHaveBeenCalled();
    expect(cam1Again.stop).toHaveBeenCalled();
    expect(cam3.stop).toHaveBeenCalled();
    expect(sm.currentCameraTrack?.id).toBe('cam-3');
  });

  it('does not stall the camera queue after a desktop rejection', async () => {
    const { sm, answers, getUserMedia } = waiting();
    const cam3 = createMockTrack('video', 'cam-3');

    const failed = expect(sm.switchCamera('cam-2')).rejects.toThrow('camera busy');
    const second = sm.switchCamera('cam-3');
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    answers[0]!.fails(new Error('camera busy'));
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    answers[1]!.arrives(cam3);
    await Promise.all([failed, second]);

    expect(sm.currentCameraTrack?.id).toBe('cam-3');
  });

  it('does not stall the microphone queue after a rejection', async () => {
    const { sm, answers, getUserMedia } = waiting();
    const mic3 = createMockTrack('audio', 'mic-3');

    const failed = expect(sm.switchMic('mic-2')).rejects.toThrow('mic busy');
    const second = sm.switchMic('mic-3');
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    answers[0]!.fails(new Error('mic busy'));
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    answers[1]!.arrives(mic3);
    await Promise.all([failed, second]);

    expect(sm.currentMicTrack?.id).toBe('mic-3');
  });

  it('keeps camera and microphone queues separate so an unanswered mic prompt does not block the camera', async () => {
    const { sm, answers, getUserMedia } = waiting();
    const cam2 = createMockTrack('video', 'cam-2');

    const micPending = sm.switchMic('mic-2');
    const camPending = sm.switchCamera('cam-2');
    expect(getUserMedia).toHaveBeenCalledTimes(2);

    answers[1]!.arrives(cam2);
    await camPending;
    expect(sm.currentCameraTrack?.id).toBe('cam-2');

    sm.stop();
    answers[0]!.arrives(createMockTrack('audio', 'mic-2'));
    await micPending;
  });

  it('runs overlapping fallback camera switches one at a time and stops every camera on stop()', async () => {
    const { sm, cam1, answers, getUserMedia } = waiting({ stable: false });
    const cam2 = createMockTrack('video', 'cam-2');
    const cam3 = createMockTrack('video', 'cam-3');

    const first = sm.switchCamera('cam-2');
    const second = sm.switchCamera('cam-3');
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    answers[0]!.arrives(cam2);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    answers[1]!.arrives(cam3);
    await Promise.all([first, second]);

    sm.stop();
    expect(cam1.stop).toHaveBeenCalled();
    expect(cam2.stop).toHaveBeenCalled();
    expect(cam3.stop).toHaveBeenCalled();
    expect(sm.stream.getVideoTracks().map((t) => t.id)).toEqual(['cam-3']);
    expect(sm.stream.getAudioTracks().map((t) => t.id)).toEqual(['mic-1']);
  });

  it('runs overlapping fallback microphone switches one at a time and stops every microphone on stop()', async () => {
    const { sm, mic1, answers, getUserMedia } = waiting({ stable: false });
    const mic2 = createMockTrack('audio', 'mic-2');
    const mic3 = createMockTrack('audio', 'mic-3');

    const first = sm.switchMic('mic-2');
    const second = sm.switchMic('mic-3');
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    answers[0]!.arrives(mic2);
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    answers[1]!.arrives(mic3);
    await Promise.all([first, second]);

    sm.stop();
    expect(mic1.stop).toHaveBeenCalled();
    expect(mic2.stop).toHaveBeenCalled();
    expect(mic3.stop).toHaveBeenCalled();
    expect(sm.stream.getAudioTracks().map((t) => t.id)).toEqual(['mic-3']);
    expect(sm.stream.getVideoTracks().map((t) => t.id)).toEqual(['cam-1']);
  });

  it('skips a queued camera switch when stop() runs before it starts', async () => {
    const { sm, answers, getUserMedia } = waiting();
    const cam2 = createMockTrack('video', 'cam-2');

    const first = sm.switchCamera('cam-2');
    const second = sm.switchCamera('cam-3');
    sm.stop();
    answers[0]!.arrives(cam2);
    await first;

    expect(cam2.stop).toHaveBeenCalled();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    await second;
    expect(sm.currentCameraTrack?.id).toBe('cam-1');
  });

  it('does not call getUserMedia when stop() already ran before an idle switch', async () => {
    const { sm, getUserMedia } = waiting();
    sm.stop();

    const cam = sm.switchCamera('cam-2');
    const mic = sm.switchMic('mic-2');
    expect(getUserMedia).not.toHaveBeenCalled();
    await Promise.all([cam, mic]);
  });

  it('resolves a camera switch called after stop() while an earlier switch is still unanswered', async () => {
    const { sm, answers, getUserMedia } = waiting();
    const cam2 = createMockTrack('video', 'cam-2');

    const first = sm.switchCamera('cam-2');
    sm.stop();
    let secondResolved = false;
    const second = sm.switchCamera('cam-3').then(() => {
      secondResolved = true;
    });
    await new Promise((r) => setTimeout(r, 0));

    expect(secondResolved).toBe(true);
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    answers[0]!.arrives(cam2);
    await Promise.all([first, second]);
    expect(cam2.stop).toHaveBeenCalled();
  });
});
