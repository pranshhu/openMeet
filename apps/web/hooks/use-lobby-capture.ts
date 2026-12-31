'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { RECORDING_FRAME_RATE, isListening, type Listening } from '@openmeet/protocol';
import {
  MediaDeviceMissingError,
  MediaManager,
  MediaPermissionError,
  NO_CAMERA,
  deviceConstraints,
  recordedChannels,
  type DeviceList,
} from '@/lib/media';
import { isPhone } from '@/lib/switchable-media';
import { isPcmCaptureSupported } from '@/lib/pcm-recorder';
import {
  DEFAULT_BITRATE_ID,
  DEFAULT_QUALITY_ID,
  bitrateLevels,
  cleanFps,
  describeTrack,
  frameRateFrom,
  presetById,
  supportedFrameRates,
  supportedPresets,
} from '@/lib/quality';
import { listSpeakers } from '@/lib/speaker';
import { announce } from '@/lib/announce';
import type { LobbyCapture, PreviewError } from '@/components/lobby/types';

const EMPTY_DEVICES: DeviceList = { audioInputs: [], videoInputs: [] };

const QUALITY_KEY = 'om_quality';
const PORTRAIT_KEY = 'om_portrait';
const FRAME_RATE_KEY = 'om_fps';
const BITRATE_KEY = 'om_bitrate';
const STEREO_KEY = 'om_stereo';
const LISTENING_KEY = 'om_listening';
// Per room: '1' when this browser last joined the room with the microphone only.
export const micOnlyKey = (slug: string) => `om_mic_only_${slug}`;

/** Why the preview couldn't start, in words that say what to do next. */
function previewProblem(e: unknown, micAlone: boolean): PreviewError {
  if (e instanceof MediaPermissionError) {
    return micAlone
      ? {
          title: 'Microphone is blocked',
          body: 'Allow it in the address bar, then press Try again.',
          refused: true,
        }
      : {
          title: 'Camera or microphone is blocked',
          body: 'Allow them in the address bar, then press Try again.',
          refused: true,
        };
  }
  if (e instanceof MediaDeviceMissingError) {
    return {
      title: 'No camera or mic found',
      body: 'Connect a camera and a microphone, then try again. With a microphone and no camera, join with microphone only.',
    };
  }
  if (e instanceof Error && e.name === 'NotReadableError') {
    return {
      title: 'Camera or mic is busy',
      body: 'Another app or tab is using it. Close it (Zoom, Teams, another call), then try again.',
    };
  }
  return {
    title: 'Couldn’t start camera and mic',
    body: e instanceof Error ? e.message : 'Could not access devices.',
  };
}

export interface CaptureLatches {
  mmRef: RefObject<MediaManager | null>;
  handedOffRef: RefObject<boolean>;
  reopeningRef: RefObject<boolean>;
  micStoppedRef: RefObject<boolean>;
}

// The hand-off stays in Lobby, so it gets the latches it reads and writes along with the capture.
export function useLobbyCapture(o: { slug: string; audio: boolean; enabled: boolean }): {
  capture: LobbyCapture;
  latches: CaptureLatches;
} {
  const { slug, audio, enabled } = o;
  const [stream, setStream] = useState<MediaStream | null>(null);
  // Why the first preview failed. Kept apart from `error`, which holds only
  // later failures (a device switch, Present only) that leave the preview up.
  const [previewError, setPreviewError] = useState<PreviewError | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  // What the buttons say now, for a capture that lands after one was pressed.
  const micOnRef = useRef(true);
  const camOnRef = useRef(true);
  const [devices, setDevices] = useState<DeviceList>(EMPTY_DEVICES);
  const [micId, setMicId] = useState('');
  const [camId, setCamId] = useState('');
  // Read once, with the cameras and microphones. Empty where the browser cannot switch outputs.
  const [speakers, setSpeakers] = useState<MediaDeviceInfo[]>([]);
  const [qualityId, setQualityId] = useState(DEFAULT_QUALITY_ID);
  // The camera's picture is the middle of its wide one, 9:16. Never set on a
  // phone, where the way it is held decides the shape.
  const [portrait, setPortrait] = useState(false);
  const [bitrateId, setBitrateId] = useState(DEFAULT_BITRATE_ID);
  const [frameRate, setFrameRate] = useState(RECORDING_FRAME_RATE);
  const [stereo, setStereo] = useState(false);
  // The speakers box: '' while it is unticked. 'speakers-ec'
  // is also how the microphone is opened, so it is set only once that worked.
  const [listening, setListening] = useState<Listening | ''>('');
  // What the camera ACTUALLY produced. Constraints are `ideal`, so this can
  // differ from the request and the user should see the truth, not the ask.
  const [actual, setActual] = useState<string | null>(null);
  const mmRef = useRef<MediaManager | null>(null);
  // Once the stream is handed to onJoin, useRoom owns its lifecycle. The lobby
  // must not stop it on unmount (the lobby unmounts the instant we enter the
  // call), or the call would receive dead tracks.
  const handedOffRef = useRef(false);
  // A capture that has been asked for and not yet answered. A second one asked
  // for beside it is never stopped by anyone, and whichever lands last decides
  // the device and the speakers box, so a change made meanwhile is not taken.
  const reopeningRef = useRef(false);
  // The same fact for the page to draw from: Join is off while a capture change is under way.
  const [reopening, setReopening] = useState(false);
  // The camera choice a capture on its way will have; camId changes only when it arrives.
  const [pendingCam, setPendingCam] = useState<string | null>(null);
  // A take of the record-alone page is being counted in or recorded: the capture
  // is the one being recorded and must not be replaced. A ref the take's own
  // callback writes, so the guard in reacquire never reads a value that is a
  // render behind.
  const liveRef = useRef(false);
  const [live, setLive] = useState(false);
  // Set while a capture change has stopped the microphone before asking for the
  // new one, so the stream the lobby holds has no live microphone to hand over.
  const micStoppedRef = useRef(false);

  function startPreview(
    mm: MediaManager,
    cam: string,
    quality: string,
    fps: number,
    echo: boolean,
    tall: boolean
  ): Promise<void> {
    return mm
      .acquire(deviceConstraints('', cam, quality, fps, echo, tall))
      .then(async (s) => {
        // The lobby was left for the call, or this run of the effect was
        // cleaned up: nobody owns this capture, so it is let go.
        if (handedOffRef.current || mmRef.current !== mm) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        setStream(s);
        setPreviewError(null);
        // A refused Use microphone only may have left its alert.
        setError(null);
        // Device labels are only populated after permission is granted.
        const d = await mm.listDevices().catch(() => EMPTY_DEVICES);
        setDevices(d);
        // The list can come after a newer capture, so the choice is read from the one that is open now.
        const open = mm.getStream() ?? s;
        const camera = open.getVideoTracks()[0];
        const micSettings = open.getAudioTracks()[0]?.getSettings?.() ?? {};
        const camSettings = camera?.getSettings?.() ?? {};
        setMicId(micSettings.deviceId ?? d.audioInputs[0]?.deviceId ?? '');
        setCamId(camera ? (camSettings.deviceId ?? d.videoInputs[0]?.deviceId ?? '') : NO_CAMERA);
        setActual(describeTrack(camera));
        const outputs = await listSpeakers();
        if (outputs.length > 0) setSpeakers(outputs);
      })
      .catch((e: unknown) => {
        // A run of the effect that was cleaned up has no preview to explain.
        if (handedOffRef.current || mmRef.current !== mm) return;
        const next = previewProblem(e, cam === NO_CAMERA);
        setPreviewError(next);
        // The same words are no change on the screen, so a screen reader would hear nothing of the new answer.
        // The callout to compare with is the one the person saw at the press: nothing changes it meanwhile.
        if (previewError?.title === next.title && previewError.body === next.body) announce(next.title, 'assertive');
      });
  }

  useEffect(() => {
    // A producer publishes nothing, so opening its camera would only light it up.
    if (!enabled) return;
    const mm = new MediaManager();
    mmRef.current = mm;
    let saved = DEFAULT_QUALITY_ID;
    let savedFps = RECORDING_FRAME_RATE;
    let savedListening: Listening | '' = '';
    let micAlone = audio;
    let savedPortrait = false;
    try {
      saved = localStorage.getItem(QUALITY_KEY) ?? DEFAULT_QUALITY_ID;
      savedFps = frameRateFrom(localStorage.getItem(FRAME_RATE_KEY));
      setBitrateId(localStorage.getItem(BITRATE_KEY) ?? DEFAULT_BITRATE_ID);
      // Strictly '1': anything else, including a stored '0', is mono.
      setStereo(localStorage.getItem(STEREO_KEY) === '1');
      // Only this answer: an old 'headphones' or 'speakers' must not process anybody's microphone.
      if (localStorage.getItem(LISTENING_KEY) === 'speakers-ec') savedListening = 'speakers-ec';
      if (localStorage.getItem(micOnlyKey(slug)) === '1') micAlone = true;
      // Strictly '1', and not on a phone, which has no picker to change it.
      savedPortrait = localStorage.getItem(PORTRAIT_KEY) === '1' && !isPhone();
    } catch {
      /* private mode — fall back to the default */
    }
    setQualityId(saved);
    setFrameRate(savedFps);
    setListening(savedListening);
    // Set before the capture answers, so Try again after a refusal asks for the
    // microphone alone as well.
    if (micAlone) setCamId(NO_CAMERA);
    setPortrait(savedPortrait);
    void startPreview(mm, micAlone ? NO_CAMERA : '', saved, savedFps, savedListening === 'speakers-ec', savedPortrait);
    return () => {
      if (!handedOffRef.current) mm.stop();
      mmRef.current = null;
    };
  }, []);

  async function reacquire(
    nextMic: string,
    nextCam: string,
    nextQuality: string,
    nextFrameRate: number,
    nextListening: Listening | '' = listening,
    nextPortrait: boolean = portrait
  ) {
    const mm = mmRef.current;
    if (!mm || reopeningRef.current || liveRef.current) return;
    reopeningRef.current = true;
    setReopening(true);
    setPendingCam(nextCam);
    const old = stream;
    const echo = nextListening === 'speakers-ec';
    // Echo cancellation belongs to the open microphone, and a browser can give
    // a second capture of it the processing of the first. So for this one
    // change the microphone is let go before it is asked for; the camera stays.
    const released = echo !== (listening === 'speakers-ec');
    if (released) {
      micStoppedRef.current = true;
      old?.getAudioTracks().forEach((t) => t.stop());
      // A preview whose microphone is stopped must not be joined. Taking it
      // down turns Join and the speakers box off until the new one is open.
      setStream(null);
    }
    try {
      // Acquire FIRST; only stop the old stream once it succeeds, so a failed
      // switch (e.g. OverconstrainedError) leaves the live preview intact
      // instead of a dead frame.
      const s = await mm.acquire(deviceConstraints(nextMic, nextCam, nextQuality, nextFrameRate, echo, nextPortrait));
      // Joined, or left, while this capture was being opened: the call keeps
      // the stream it was given, and the capture that arrived late is let go.
      if (handedOffRef.current || mmRef.current !== mm) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      old?.getTracks().forEach((t) => t.stop());
      mm.setAudioEnabled(micOnRef.current);
      mm.setVideoEnabled(camOnRef.current);
      setStream(s);
      // A switch that works makes any earlier failed one moot.
      setError(null);
      setPreviewError(null);
      // Empty when the device list had not come yet: the browser chose, so its track says which.
      setMicId(nextMic || (s.getAudioTracks()[0]?.getSettings?.().deviceId ?? ''));
      setCamId(nextCam || (s.getVideoTracks()[0]?.getSettings?.().deviceId ?? ''));
      setQualityId(nextQuality);
      setFrameRate(nextFrameRate);
      setListening(nextListening);
      setPortrait(nextPortrait);
      setActual(describeTrack(s.getVideoTracks()[0]));
      try {
        localStorage.setItem(QUALITY_KEY, nextQuality);
        localStorage.setItem(FRAME_RATE_KEY, String(nextFrameRate));
        localStorage.setItem(LISTENING_KEY, nextListening);
        localStorage.setItem(PORTRAIT_KEY, nextPortrait ? '1' : '0');
      } catch {
        /* private mode — the choice just doesn't persist */
      }
    } catch (e) {
      if (released) {
        // Its microphone is gone, so there is no preview to go back to. Try
        // again opens both with their tracks on, so the two buttons are set
        // to say so.
        old?.getTracks().forEach((t) => t.stop());
        micOnRef.current = true;
        camOnRef.current = true;
        setMicOn(true);
        setCamOn(true);
        setPreviewError(previewProblem(e, nextCam === NO_CAMERA));
        return;
      }
      const message = e instanceof Error ? e.message : 'Could not switch device.';
      // The same words again change nothing on the screen, so a screen reader would stay silent.
      if (message === error) announce(message, 'assertive');
      setError(message);
    } finally {
      reopeningRef.current = false;
      setReopening(false);
      setPendingCam(null);
      micStoppedRef.current = false;
    }
  }

  async function changeDevice(kind: 'mic' | 'cam', deviceId: string) {
    await reacquire(
      kind === 'mic' ? deviceId : micId,
      kind === 'cam' ? deviceId : camId,
      qualityId,
      frameRate
    );
  }

  async function changeQuality(id: string) {
    await reacquire(micId, camId, id, frameRate);
  }

  async function changeFrameRate(rate: number) {
    await reacquire(micId, camId, qualityId, rate);
  }

  async function changePortrait(on: boolean) {
    await reacquire(micId, camId, qualityId, frameRate, listening, on);
  }

  function retryPreview() {
    const mm = mmRef.current;
    // Not beside a capture that is still being opened.
    if (!mm || reopeningRef.current) return;
    reopeningRef.current = true;
    setReopening(true);
    // What the person chose: no camera after Microphone only.
    const cam = camId === NO_CAMERA ? NO_CAMERA : '';
    void startPreview(mm, cam, qualityId, frameRate, listening === 'speakers-ec', portrait).finally(() => {
      reopeningRef.current = false;
      if (mmRef.current === mm) setReopening(false);
    });
  }

  // The take's own callback writes the ref with the state: see liveRef.
  function markLive(on: boolean) {
    liveRef.current = on;
    setLive(on);
  }

  function changeBitrate(id: string) {
    try {
      localStorage.setItem(BITRATE_KEY, id);
    } catch {
      /* private mode — the choice just doesn't persist */
    }
    setBitrateId(id);
  }

  function changeStereo(on: boolean) {
    setStereo(on);
    try {
      localStorage.setItem(STEREO_KEY, on ? '1' : '0');
    } catch {
      /* private mode — the choice just doesn't persist */
    }
  }

  function changeListening(value: string) {
    const next: Listening | '' = isListening(value) ? value : '';
    void reacquire(micId, camId, qualityId, frameRate, next);
  }

  function toggleMic() {
    const next = !micOn;
    micOnRef.current = next;
    setMicOn(next);
    mmRef.current?.setAudioEnabled(next);
  }
  function toggleCam() {
    const next = !camOn;
    camOnRef.current = next;
    setCamOn(next);
    mmRef.current?.setVideoEnabled(next);
  }

  /**
   * Open the microphone alone, or the camera with it again. For a person with
   * no camera, one that is blocked or busy, or a computer that struggles with
   * video: they join as a recorded participant with their microphone.
   */
  async function chooseMicOnly(on: boolean) {
    await reacquire(micId, on ? NO_CAMERA : (devices.videoInputs[0]?.deviceId ?? ''), qualityId, frameRate);
    // The first preview may never have started, and device names come with permission.
    const mm = mmRef.current;
    if (mm) setDevices(await mm.listDevices().catch(() => EMPTY_DEVICES));
  }

  // A remembered preset this camera can't deliver has no option in the picker,
  // which then shows another one while the disk estimate used the hidden one.
  // Fall back to the best the camera can do, so both agree.
  const presets = supportedPresets(stream?.getVideoTracks()[0]);
  const shownQuality = presets.some((q) => q.id === qualityId) ? qualityId : presets.at(-1)!.id;
  // Same for the level: 4K has no High, so a remembered one shows Standard.
  const shownPreset = presetById(shownQuality);
  const levels = bitrateLevels(shownPreset);
  const shownBitrate = levels.some((l) => l.id === bitrateId) ? bitrateId : DEFAULT_BITRATE_ID;
  // A self-view reads naturally mirrored; a rear camera shows the world, not you.
  const rearCamera = stream?.getVideoTracks()[0]?.getSettings?.().facingMode === 'environment';
  // The preview holds the microphone alone: there is no picture to show, pick or size.
  // With no preview the mode is the one chosen, as the line under Join reads it.
  const micOnly = stream ? stream.getVideoTracks().length === 0 : camId === NO_CAMERA;
  // What the camera reports, which can fall short of the ask at this resolution.
  // Half a frame of slack: 29.97 asked and 30 reported is the same camera mode.
  const deliveredFps = cleanFps(stream?.getVideoTracks()[0]?.getSettings?.().frameRate);
  // Same as the quality above: a remembered rate this camera cannot reach stays
  // remembered, and the picker shows the best it can do.
  const rates = supportedFrameRates(stream?.getVideoTracks()[0]);
  const shownFrameRate = rates.includes(frameRate) ? frameRate : rates.at(-1)!;
  // A camera that cannot give a tall picture keeps the wide one: say so, as the
  // frame-rate line does.
  const picture = stream?.getVideoTracks()[0]?.getSettings?.();
  const wideForPortrait = portrait && !!picture?.width && !!picture.height && picture.height <= picture.width;
  const otherFps = deliveredFps !== null && Math.abs(deliveredFps - shownFrameRate) > 0.5 ? deliveredFps : null;
  // Asked of the microphone that is in the preview, and only offered where it
  // can change the file: a two-channel mic in a browser that keeps the
  // uncompressed master. Without either, the choice would change nothing.
  const mic = stream?.getAudioTracks()[0];
  const canStereo = isPcmCaptureSupported() && recordedChannels(mic, true) === 2;
  const channels = recordedChannels(mic, stereo);
  // What the microphone reports, not what was asked for: it is what the
  // recording holds. Read as on unless it is false or missing, so a value
  // this code does not know is never taken for raw audio.
  const echoOn = Boolean(mic?.getSettings?.().echoCancellation);
  const shownListening: Listening | '' =
    listening === 'speakers-ec' && stream && !echoOn ? 'speakers' : listening;

  const capture: LobbyCapture = {
    stream,
    previewError,
    error,
    micOn,
    camOn,
    devices,
    speakers,
    micId,
    camId,
    pendingCam,
    reopening,
    live,
    qualityId,
    portrait,
    bitrateId,
    frameRate,
    stereo,
    listening,
    actual,
    presets,
    shownQuality,
    shownPreset,
    levels,
    shownBitrate,
    rates,
    shownFrameRate,
    micOnly,
    rearCamera,
    deliveredFps,
    otherFps,
    wideForPortrait,
    canStereo,
    channels,
    echoOn,
    shownListening,
    toggleMic,
    toggleCam,
    chooseMicOnly,
    retryPreview,
    changeDevice,
    changeQuality,
    changeFrameRate,
    changePortrait,
    changeBitrate,
    changeStereo,
    changeListening,
    setError,
    markLive,
  };
  return { capture, latches: { mmRef, handedOffRef, reopeningRef, micStoppedRef } };
}
