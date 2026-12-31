import { RECORDING_FRAME_RATE, WAV_SAMPLE_RATE } from '@openmeet/protocol';
import { DEFAULT_QUALITY_ID, presetForTrack } from './quality';
import { cameraConstraints, micConstraints, recordedChannels } from './media';
import { watchMic, type MicWarning } from './mic-watch';

/** The error of a switch that this browser can make only between takes, and the menus' word for it. */
export const SWITCH_AFTER_TAKE = 'Switch after this take';

export interface SwitchableMediaOptions {
  qualityId?: string;
  isRecording?: () => boolean;
  onTrackReplaced?: (kind: 'audio' | 'video', newTrack: MediaStreamTrack, oldTrack: MediaStreamTrack) => void;
  onMicWarning?: (warning: MicWarning | null) => void;
  /** Two channels when the microphone has them. */
  stereo?: boolean;
}

/**
 * Feature-detect MediaStreamTrackGenerator and MediaStreamTrackProcessor
 * (Insertable Streams for MediaStreamTrack). Chrome desktop and Android support both;
 * iOS Safari has neither.
 */
export function isTrackGeneratorSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { MediaStreamTrackGenerator?: unknown }).MediaStreamTrackGenerator === 'function' &&
    typeof (window as unknown as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor === 'function'
  );
}

/** The number a constraint asks for: a bare number, or the `ideal` of an object. */
function ideal(c: ConstrainULong | undefined): number | undefined {
  return typeof c === 'number' ? c : c?.ideal;
}

export function isPhone(): boolean {
  return typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
}

/**
 * Builds ONE stable output stream from the lobby stream:
 * - Video: MediaStreamTrackGenerator fed by current camera via MediaStreamTrackProcessor.
 *   One persistent writer; switching cancels old reader, closes stray frames, starts reader on new camera.
 * - Audio: AudioContext({ sampleRate: WAV_SAMPLE_RATE }) -> source(mic) -> MediaStreamAudioDestinationNode.
 *   Fixed channel count and sample rate; Chrome resamples on mic swap without sample-rate glitching.
 * - The same microphone source feeds a second destination node, `micStream`: the
 *   microphone alone, for the uncompressed master.
 *
 * In iOS Safari (where MSTG is missing): keeps raw tracks and uses replaceTrack on peers.
 */
export class SwitchableMedia {
  readonly stream: MediaStream;
  /**
   * The microphone alone, on a track of its own that outlives a change of
   * device: what the uncompressed master records. It shares no node with
   * `stream` past the microphone's source, so nothing sent or recorded from
   * that one can reach the master.
   */
  readonly micStream: MediaStream;
  readonly isFallback: boolean;

  private _currentCameraTrack: MediaStreamTrack | null = null;
  private _currentMicTrack: MediaStreamTrack | null = null;
  private _activeMicId?: string | undefined;
  private _activeCamId?: string | undefined;
  private currentVideoReader: ReadableStreamDefaultReader<unknown> | null = null;
  private videoWriter: WritableStreamDefaultWriter<unknown> | null = null;
  private audioCtx: AudioContext | null = null;
  private destinationNode: MediaStreamAudioDestinationNode | null = null;
  private micDestination: MediaStreamAudioDestinationNode | null = null;
  private audioSourceNode: MediaStreamAudioSourceNode | null = null;
  private levelTap: ChannelSplitterNode | null = null;
  private stopMicWatch: (() => void) | null = null;
  private qualityId: string;
  private frameRate: number;
  private portrait: boolean;
  private echoCancellation: boolean;
  private options: SwitchableMediaOptions;
  /** Never reset: every join makes a new SwitchableMedia. */
  private stopped = false;
  private pending: Record<'camera' | 'mic', Promise<void> | null> = { camera: null, mic: null };

  constructor(localStream: MediaStream, options: SwitchableMediaOptions = {}) {
    this.options = options;
    const rawCamTrack = localStream.getVideoTracks()[0] ?? null;
    const rawMicTrack = localStream.getAudioTracks()[0] ?? null;
    this.qualityId = options.qualityId ?? (rawCamTrack ? presetForTrack(rawCamTrack).id : DEFAULT_QUALITY_ID);
    // The request rides on the track, so nothing is threaded from the lobby. Asked-for
    // before delivered: a first camera that fell short must not hold the next one back.
    const asked = rawCamTrack?.getConstraints?.().frameRate;
    this.frameRate =
      (typeof asked === 'number' ? asked : asked?.ideal) ||
      rawCamTrack?.getSettings?.().frameRate ||
      RECORDING_FRAME_RATE;
    // The shape rides on the track as well: a switched-to camera is asked for
    // the picture shape the lobby camera was, so the recording keeps one shape.
    // Once a camera setting has been applied the constraints hold no size, and
    // the delivered size says the shape instead, on a computer: a phone is never
    // offered the portrait shape, and held upright it delivers a tall picture.
    const askedSize = rawCamTrack?.getConstraints?.();
    let shapeWidth = ideal(askedSize?.width);
    let shapeHeight = ideal(askedSize?.height);
    if ((!shapeWidth || !shapeHeight) && !isPhone()) {
      const delivered = rawCamTrack?.getSettings?.();
      shapeWidth = delivered?.width;
      shapeHeight = delivered?.height;
    }
    this.portrait = !!shapeWidth && !!shapeHeight && shapeHeight > shapeWidth;
    // Read from the track like the frame rate, asked-for before delivered: a
    // switched-to microphone is processed the way the lobby's was, so what the
    // host was told about this person's audio stays true for the whole call.
    const askedEcho = rawMicTrack?.getConstraints?.().echoCancellation;
    this.echoCancellation = Boolean(
      typeof askedEcho === 'boolean' ? askedEcho : rawMicTrack?.getSettings?.().echoCancellation
    );
    this.isFallback = !isTrackGeneratorSupported();

    this._currentCameraTrack = rawCamTrack;
    this._currentMicTrack = rawMicTrack;
    this._activeMicId = rawMicTrack?.getSettings?.().deviceId;
    this._activeCamId = rawCamTrack?.getSettings?.().deviceId;

    if (this.isFallback) {
      // iOS Safari fallback: keep raw tracks directly
      this.stream = new MediaStream(localStream.getTracks());
      // No audio graph here: the raw microphone track is the only one there is.
      this.micStream = this.stream;
      return;
    }

    // --- Stable Video ---
    const MSTG = (window as unknown as { MediaStreamTrackGenerator: new (init: { kind: string }) => MediaStreamTrack & { writable: WritableStream } }).MediaStreamTrackGenerator;
    const generator = new MSTG({ kind: 'video' });
    this.videoWriter = generator.writable.getWriter();

    // The camera's real settings come from the real track, not the generator
    generator.getSettings = () => this._currentCameraTrack?.getSettings?.() ?? {};
    if (typeof generator.getCapabilities === 'function' || rawCamTrack?.getCapabilities) {
      generator.getCapabilities = () => this._currentCameraTrack?.getCapabilities?.() ?? {};
    }
    // A request to the stable track is a request to the camera behind it: the
    // generator's own would change nothing the person sees.
    generator.getConstraints = () => this._currentCameraTrack?.getConstraints?.() ?? {};
    generator.applyConstraints = (constraints) =>
      this._currentCameraTrack?.applyConstraints?.(constraints) ?? Promise.resolve();
    if (rawCamTrack) {
      generator.enabled = rawCamTrack.enabled;
    }
    this.startVideoPump(rawCamTrack);

    // --- Stable Audio ---
    // One rate for every microphone and every take. The AAC muxer and the WAV
    // writer lock their rate on the first frame, and a device is free to run at
    // 44.1 kHz or, over Bluetooth, 16 kHz; the source node resamples to this.
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.audioCtx = new AudioContextClass({ sampleRate: WAV_SAMPLE_RATE });
    // Resume context if suspended
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {});
    }

    this.destinationNode = this.audioCtx.createMediaStreamDestination();
    this.destinationNode.channelCount = recordedChannels(rawMicTrack, options.stereo ?? false);
    this.destinationNode.channelCountMode = 'explicit';

    // The master's own output: the same microphone, mixed to the same channel
    // count, on a node nothing else is connected to.
    this.micDestination = this.audioCtx.createMediaStreamDestination();
    this.micDestination.channelCount = this.destinationNode.channelCount;
    this.micDestination.channelCountMode = 'explicit';

    if (rawMicTrack) {
      this.audioSourceNode = this.audioCtx.createMediaStreamSource(new MediaStream([rawMicTrack]));
      this.audioSourceNode.connect(this.destinationNode);
      this.audioSourceNode.connect(this.micDestination);
      if (options.onMicWarning) {
        try {
          const splitter = this.audioCtx.createChannelSplitter(2);
          const analysers = [this.audioCtx.createAnalyser(), this.audioCtx.createAnalyser()];
          analysers.forEach((analyser, channel) => splitter.connect(analyser, channel));
          this.audioSourceNode.connect(splitter);
          this.levelTap = splitter;
          this.stopMicWatch = watchMic(
            analysers,
            () => this._currentMicTrack?.enabled === true,
            options.onMicWarning
          );
        } catch {
          // Warning tap is a courtesy on the join path; an AudioContext missing
          // splitter/analyser nodes still joins and records without throwing.
        }
      }
    }

    const stableAudioTrack = this.destinationNode.stream.getAudioTracks()[0];
    if (stableAudioTrack && rawMicTrack) {
      stableAudioTrack.enabled = rawMicTrack.enabled;
    }

    this.micStream = this.micDestination.stream;
    const micOnlyTrack = this.micStream.getAudioTracks()[0];
    if (micOnlyTrack && rawMicTrack) {
      micOnlyTrack.enabled = rawMicTrack.enabled;
    }

    const tracks: MediaStreamTrack[] = [];
    // Joined with no camera: the stream gets no video track. One that never
    // carries a frame keeps the other side's player silent while it waits for
    // a picture.
    if (rawCamTrack) tracks.push(generator);
    if (stableAudioTrack) tracks.push(stableAudioTrack);
    this.stream = new MediaStream(tracks);
  }

  get currentCameraTrack(): MediaStreamTrack | null {
    return this._currentCameraTrack;
  }

  get currentMicTrack(): MediaStreamTrack | null {
    return this._currentMicTrack;
  }

  get activeMicId(): string | undefined {
    return this._currentMicTrack?.getSettings?.().deviceId ?? this._activeMicId;
  }

  get activeCamId(): string | undefined {
    return this._currentCameraTrack?.getSettings?.().deviceId ?? this._activeCamId;
  }

  private startVideoPump(track: MediaStreamTrack | null) {
    if (!track || !this.videoWriter) return;
    const MSTP = (window as unknown as { MediaStreamTrackProcessor: new (init: { track: MediaStreamTrack }) => { readable: ReadableStream } }).MediaStreamTrackProcessor;
    const processor = new MSTP({ track });
    const reader = processor.readable.getReader();
    this.currentVideoReader = reader;
    const writer = this.videoWriter;

    (async () => {
      try {
        while (true) {
          const { done, value: frame } = await reader.read();
          if (done) break;
          if (this.currentVideoReader !== reader) {
            (frame as { close?: () => void })?.close?.();
            break;
          }
          try {
            await writer.write(frame);
          } catch {
            (frame as { close?: () => void })?.close?.();
            break;
          }
        }
      } catch {
        /* stream closed or cancelled */
      }
    })();
  }

  // Two overlapping changes of one kind would leave a device on that stop() cannot reach.
  private inTurn(kind: 'camera' | 'mic', change: () => Promise<void>): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const previous = this.pending[kind];
    const run = () => (this.stopped ? Promise.resolve() : change());
    const next = previous ? previous.then(run) : run();
    const link = next.catch(() => {});
    this.pending[kind] = link;
    void link.then(() => {
      if (this.pending[kind] === link) this.pending[kind] = null;
    });
    return next;
  }

  switchCamera(target: string): Promise<void> {
    return this.inTurn('camera', () => this.changeCamera(target));
  }

  switchMic(deviceId: string): Promise<void> {
    return this.inTurn('mic', () => this.changeMic(deviceId));
  }

  private async changeCamera(target: string): Promise<void> {
    // Joined with no camera: the stream has no track that would show one, so none is opened.
    if (this.stream.getVideoTracks().length === 0) return;
    const oldTrack = this._currentCameraTrack;
    const qualityId = oldTrack ? presetForTrack(oldTrack).id : this.qualityId;
    this.qualityId = qualityId;

    if (this.isFallback) {
      if (this.options.isRecording?.()) {
        // Known limit: iOS Safari has no MediaStreamTrackGenerator, so a mid-take camera switch would break MediaRecorder; switching waits for the take to end.
        throw new Error(SWITCH_AFTER_TAKE);
      }
      if (oldTrack) oldTrack.stop?.();

      const constraints = cameraConstraints(target, qualityId, this.frameRate, this.portrait);
      const newStream = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
      const newTrack = newStream.getVideoTracks()[0];
      if (!newTrack) return;
      if (this.stopped) {
        newTrack.stop();
        return;
      }

      this._currentCameraTrack = newTrack;
      this._activeCamId = newTrack.getSettings?.().deviceId ?? (target !== 'user' && target !== 'environment' ? target : this._activeCamId);
      if (oldTrack) {
        // A camera opens enabled: one that is off must not send a frame before the caller turns it off.
        newTrack.enabled = oldTrack.enabled;
        this.stream.removeTrack(oldTrack);
        this.stream.addTrack(newTrack);
        this.options.onTrackReplaced?.('video', newTrack, oldTrack);
      }
      return;
    }

    const phone = isPhone();
    if (phone && oldTrack) {
      oldTrack.stop?.();
    }

    let newStream: MediaStream;
    try {
      const constraints = cameraConstraints(target, qualityId, this.frameRate, this.portrait);
      newStream = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
    } catch (err) {
      if (phone && oldTrack && !this.stopped) {
        try {
          const oldDevId = oldTrack.getSettings?.().deviceId;
          const restored = await navigator.mediaDevices.getUserMedia({
            video: cameraConstraints(oldDevId, qualityId, this.frameRate, this.portrait),
            audio: false,
          });
          const restoredTrack = restored.getVideoTracks()[0] ?? null;
          if (this.stopped) {
            restoredTrack?.stop();
          } else if (restoredTrack) {
            this._currentCameraTrack = restoredTrack;
            this.startVideoPump(restoredTrack);
          }
        } catch {}
      }
      throw err;
    }

    const newTrack = newStream.getVideoTracks()[0];
    if (!newTrack) return;

    const oldReader = this.currentVideoReader;
    this.currentVideoReader = null;
    if (oldReader) {
      try {
        await oldReader.cancel();
      } catch {}
    }
    // After both waits: stop() can run during either.
    if (this.stopped) {
      newTrack.stop();
      return;
    }

    this._currentCameraTrack = newTrack;
    this._activeCamId = newTrack.getSettings?.().deviceId ?? (target !== 'user' && target !== 'environment' ? target : this._activeCamId);
    this.startVideoPump(newTrack);

    if (!phone && oldTrack) {
      oldTrack.stop?.();
    }
  }

  private async changeMic(deviceId: string): Promise<void> {
    if (this.isFallback) {
      if (this.options.isRecording?.()) {
        // Known limit: iOS Safari has no MediaStreamTrackGenerator, so a mid-take mic switch would break MediaRecorder; switching waits for the take to end.
        throw new Error(SWITCH_AFTER_TAKE);
      }
      const oldTrack = this._currentMicTrack;
      const constraints = micConstraints(deviceId, this.echoCancellation);
      const newStream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
      const newTrack = newStream.getAudioTracks()[0];
      if (!newTrack) return;
      if (this.stopped) {
        newTrack.stop();
        return;
      }

      this._currentMicTrack = newTrack;
      this._activeMicId = newTrack.getSettings?.().deviceId ?? deviceId;
      if (oldTrack) {
        this.stream.removeTrack(oldTrack);
        this.stream.addTrack(newTrack);
        this.options.onTrackReplaced?.('audio', newTrack, oldTrack);
        oldTrack.stop?.();
      }
      return;
    }

    const oldTrack = this._currentMicTrack;
    const constraints = micConstraints(deviceId, this.echoCancellation);
    const newStream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
    const newTrack = newStream.getAudioTracks()[0];
    if (!newTrack) return;
    if (this.stopped) {
      newTrack.stop();
      return;
    }

    if (this.audioSourceNode && this.audioCtx && this.destinationNode) {
      this.audioSourceNode.disconnect();
      const newSource = this.audioCtx.createMediaStreamSource(new MediaStream([newTrack]));
      newSource.connect(this.destinationNode);
      if (this.micDestination) newSource.connect(this.micDestination);
      if (this.levelTap) newSource.connect(this.levelTap);
      this.audioSourceNode = newSource;
    }

    this._currentMicTrack = newTrack;
    this._activeMicId = newTrack.getSettings?.().deviceId ?? deviceId;
    if (oldTrack) {
      oldTrack.stop?.();
    }
  }

  /**
   * Mix a sound into `stream` beside the microphone: the track every recorder
   * that is already running holds, so a take in progress records the sound
   * from here on with no change of track. `micStream` never carries it. False
   * where there is no audio graph to mix into (the raw-track fallback), or
   * where the graph refuses the sound.
   */
  mixIn(sound: MediaStream): boolean {
    if (!this.audioCtx || !this.destinationNode) return false;
    try {
      this.audioCtx.createMediaStreamSource(sound).connect(this.destinationNode);
      return true;
    } catch {
      return false;
    }
  }

  setAudioEnabled(enabled: boolean): void {
    this.stream.getAudioTracks().forEach((t) => (t.enabled = enabled));
    // Off in the app is off in the master too.
    this.micStream.getAudioTracks().forEach((t) => (t.enabled = enabled));
    if (this._currentMicTrack) {
      this._currentMicTrack.enabled = enabled;
    }
  }

  setVideoEnabled(enabled: boolean): void {
    this.stream.getVideoTracks().forEach((t) => (t.enabled = enabled));
    if (this._currentCameraTrack) {
      this._currentCameraTrack.enabled = enabled;
    }
  }

  stop(): void {
    this.stopped = true;
    this.stopMicWatch?.();
    this.stopMicWatch = null;
    if (this.currentVideoReader) {
      try {
        this.currentVideoReader.cancel();
      } catch {}
      this.currentVideoReader = null;
    }
    if (this.videoWriter) {
      try {
        this.videoWriter.close();
      } catch {}
      this.videoWriter = null;
    }
    if (this.audioSourceNode) {
      this.audioSourceNode.disconnect();
      this.audioSourceNode = null;
    }
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
    this._currentCameraTrack?.stop?.();
    this._currentMicTrack?.stop?.();
    this.stream?.getTracks?.().forEach((t) => t.stop?.());
  }
}
