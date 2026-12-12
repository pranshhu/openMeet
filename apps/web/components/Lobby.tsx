'use client';

import { useEffect, useRef, useState } from 'react';
import {
  MAX_TITLE_LENGTH,
  RECORDING_FRAME_RATE,
  WAV_SAMPLE_RATE,
  isListening,
  type Listening,
} from '@openmeet/protocol';
import {
  MediaDeviceMissingError,
  MediaManager,
  MediaPermissionError,
  NO_CAMERA,
  RECORDING_CONSTRAINTS,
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
  chooseBitrate,
  cleanFps,
  describeTrack,
  frameRateFrom,
  isHighFrameRate,
  presetById,
  supportedFrameRates,
  supportedPresets,
} from '@/lib/quality';
import { PreflightPanel } from './PreflightPanel';
import { SiteHeader } from './Logo';
import { SoloTake } from './SoloTake';
import { CalendarInvite } from './CalendarInvite';
import { ShowLook } from './ShowLook';
import { findBackups, deleteBackup } from '@/lib/backup-recorder';
import { findTakeJournals, deleteTakeJournal, type TakeJournal } from '@/lib/take-journal';
import { pickRecordingDirectory } from '@/lib/fs-writer';
import { saveRecoveredTake, type SaveResult } from '@/lib/take-recovery';
import { getHostToken } from '@/lib/host-token';
import { getScreenStream, isScreenShareSupported } from '@/lib/screen';
import type { CheckLevel } from '@/lib/preflight';
import { isTakeLockHeld } from '@/lib/take-lock';
import { listSpeakers } from '@/lib/speaker';
import { chooseListening } from '@/lib/listening';
import { chooseTitle } from '@/lib/name-tag';
import { recallName, rememberName } from '@/lib/join-name';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { primaryBtn, focusRing, textInput } from './lobby/classes';
import type { BackupItem, LobbyBackups, LobbyCapture, PreviewError, SaveNote } from './lobby/types';
import { RecordingDisclosure } from './lobby/RecordingDisclosure';
import { NameField } from './lobby/NameField';
import { InviteLinks } from './lobby/InviteLinks';
import { SingleKeysSwitch } from './lobby/SingleKeysSwitch';
import { ListeningField } from './lobby/ListeningField';
import { PreviewTile } from './lobby/PreviewTile';
import { DevicePickers } from './lobby/DevicePickers';
import { BackupsPanel } from './lobby/BackupsPanel';
import { UnsavedRecordings } from './lobby/UnsavedRecordings';
import { ProducerLobby } from './lobby/ProducerLobby';
import { PresentLobby } from './lobby/PresentLobby';

const EMPTY_DEVICES: DeviceList = { audioInputs: [], videoInputs: [] };

const QUALITY_KEY = 'om_quality';
const PORTRAIT_KEY = 'om_portrait';
const FRAME_RATE_KEY = 'om_fps';
const BITRATE_KEY = 'om_bitrate';
const STEREO_KEY = 'om_stereo';
const LISTENING_KEY = 'om_listening';
// Per room: '1' when this browser last joined the room with the microphone only.
const micOnlyKey = (slug: string) => `om_mic_only_${slug}`;

/** What a producer or present-only companion joins with: no camera, no mic. */
function emptyStream(): MediaStream {
  return typeof MediaStream !== 'undefined'
    ? new MediaStream()
    : ({ getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream);
}

/** Why the preview couldn't start, in words that say what to do next. */
function previewProblem(e: unknown): PreviewError {
  if (e instanceof MediaPermissionError) {
    return {
      title: 'Camera and mic are blocked',
      body: 'Your browser blocked camera and microphone permission. Open site settings from the icon in the address bar, allow both, then try again.',
    };
  }
  if (e instanceof MediaDeviceMissingError) {
    return {
      title: 'No camera or mic found',
      body: 'Connect a camera and a microphone, then try again. With a microphone and no camera, press Microphone only.',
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

const TAKEOVER_PROMPT =
  'Another tab in this browser is recording this room.\n\n' +
  'Joining here takes over as host, and that recording’s files end at this point. ' +
  'To keep the recording whole, cancel, press End & save in the other tab, then join here.\n\n' +
  'Join here anyway?';

export function Lobby({
  slug,
  onJoin,
  onSendBackups,
  producer = false,
  present = false,
  checkOnly = false,
  solo = false,
  audio = false,
}: {
  slug: string;
  onJoin: (
    stream: MediaStream,
    displayName: string,
    companion?: boolean,
    screenStream?: MediaStream,
    stereo?: boolean
  ) => void;
  /** Guest: queue leftover backups for the host, in the call or before it. */
  onSendBackups?: (files: File[]) => void;
  /** Unrecorded observer: publishes nothing, so no camera or mic is opened. */
  producer?: boolean;
  /** Join as a screen-sharing companion only: no camera/mic acquisition. */
  present?: boolean;
  /** The check link: the lobby's preview and checks, with no way into the room. */
  checkOnly?: boolean;
  /** The record-alone link, with `checkOnly`: the preview is recorded into this browser, and nothing joins. */
  solo?: boolean;
  /** The microphone-only link: the first preview opens the microphone alone. */
  audio?: boolean;
}) {
  // A producer link that also carries ?present=1 is still a producer.
  const isPresent = present && !producer;
  const canShareScreen = isScreenShareSupported();
  const [stream, setStream] = useState<MediaStream | null>(null);
  // Why the first preview failed. Kept apart from `error`, which holds only
  // later failures (a device switch, Present only) that leave the preview up.
  const [previewError, setPreviewError] = useState<PreviewError | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Kept for this tab, so a reload from a status screen does not ask again.
  const [name, setName] = useState(recallName);
  // Typed per visit: nothing keeps it for the next one.
  const [title, setTitle] = useState('');
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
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
  // The answer to "headphones or speakers", '' until one is given. 'speakers-ec'
  // is also how the microphone is opened, so it is set only once that worked.
  const [listening, setListening] = useState<Listening | ''>('');
  // What the camera ACTUALLY produced. Constraints are `ideal`, so this can
  // differ from the request and the user should see the truth, not the ask.
  const [actual, setActual] = useState<string | null>(null);
  const [checkLevel, setCheckLevel] = useState<CheckLevel>('ok');
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const backupsRef = useRef<BackupItem[]>([]);
  backupsRef.current = backups;
  // Names, not rows: a backup deleted after being chosen no longer counts.
  const [toSend, setToSend] = useState<string[]>([]);
  const [journals, setJournals] = useState<TakeJournal[]>([]);
  const [isHost, setIsHost] = useState(false);
  const mmRef = useRef<MediaManager | null>(null);
  // Once the stream is handed to onJoin, useRoom owns its lifecycle. The lobby
  // must not stop it on unmount (the lobby unmounts the instant we enter the
  // call), or the call would receive dead tracks.
  const handedOffRef = useRef(false);
  // A press that is being answered, or that already handed the stream over.
  // The check below is awaited, so a second press could otherwise join twice.
  const joiningRef = useRef(false);
  // Same shape as joiningRef: opening the folder prompt is awaited, so a second
  // press could otherwise start a second save over the same journal.
  const savingRef = useRef(false);
  // A capture that has been asked for and not yet answered. A second one asked
  // for beside it is never stopped by anyone, and whichever lands last decides
  // the device and the headphones answer, so a change made meanwhile is not taken.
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
  // From the chosen folder to the end of the rebuild, which can take minutes:
  // Save and Delete wait, so neither runs under it.
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<SaveNote | null>(null);

  useEffect(() => {
    let cancelled = false;
    void findBackups().then((files) => {
      if (cancelled) return;
      const items = files.map((file) => ({
        file,
        url: URL.createObjectURL(file),
      }));
      setBackups(items);
    });
    return () => {
      cancelled = true;
      for (const item of backupsRef.current) {
        URL.revokeObjectURL(item.url);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void findTakeJournals().then(async (found) => {
      // The anchored directory name is the identity deleteTakeJournal
      // re-checks, and the notes carry the directory's room when they could
      // not be read. A slug that is only the tail of another room's name
      // must not open that room's journal.
      const mine = found.filter(
        (j) => j.notes.room === slug && j.dirName.endsWith(`-${slug}`)
      );
      const held = mine.length > 0 && (await isTakeLockHeld(slug));
      if (!cancelled) setJournals(held ? [] : mine);
    });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  useEffect(() => {
    setIsHost(!!getHostToken(slug));
  }, [slug]);

  const chosen = backups.filter((b) => toSend.includes(b.file.name));

  function toggleSend(fileName: string) {
    setToSend((prev) => (prev.includes(fileName) ? prev.filter((n) => n !== fileName) : [...prev, fileName]));
  }

  async function removeBackup(fileName: string) {
    // It may be the only copy of someone's recording.
    if (!window.confirm('Delete this backup? It can’t be recovered.')) return;
    try {
      await deleteBackup(fileName);
    } catch {
      /* ignore */
    }
    setBackups((prev) => {
      const match = prev.find((b) => b.file.name === fileName);
      if (match) {
        URL.revokeObjectURL(match.url);
      }
      return prev.filter((b) => b.file.name !== fileName);
    });
  }

  /**
   * The rows were read when the page opened. A take another tab has started
   * or resumed since then may be writing into the same crash copy, so the
   * room's lock is asked again right before anything touches it.
   */
  async function recordingElsewhere(): Promise<boolean> {
    if (!(await isTakeLockHeld(slug))) return false;
    setJournals([]);
    setSaveNote({
      text: 'Another tab in this browser is recording this room, so nothing was changed here. End that recording, then reload this page.',
      problem: true,
    });
    return true;
  }

  async function removeUnsaved(j: TakeJournal) {
    if (!window.confirm('Delete this unsaved recording? It can’t be recovered.')) return;
    if (await recordingElsewhere()) return;
    await deleteTakeJournal(j.dirName);
    setJournals((prev) => prev.filter((x) => x.dirName !== j.dirName));
  }

  async function saveUnsaved(j: TakeJournal) {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      // A cancelled prompt is a no-op, not a failure: the journal stays.
      const folder = await pickRecordingDirectory().catch(() => null);
      if (!folder) return;
      // After the prompt, which stays open for as long as the host likes.
      if (await recordingElsewhere()) return;
      setSaveNote(null);
      setSaving(true);
      const result: SaveResult = await saveRecoveredTake(j, folder);
      const saved = result.files.filter((f) => f.source !== 'failed').length;
      const unsaved = result.unsaved ?? [];
      const lines = [`Saved ${saved} ${saved === 1 ? 'file' : 'files'} to your folder.`];
      if (unsaved.length > 0) lines.push(`Not saved: ${unsaved.join(', ')}.`);
      if (result.json === null) lines.push('The sync file could not be written.');
      if (result.kept) {
        // Something is still only in this browser: the row stays so the host
        // can save again.
        lines.push('The unsaved recording is still here: try again, or choose another folder.');
      } else {
        setJournals((prev) => prev.filter((x) => x.dirName !== j.dirName));
      }
      setSaveNote({ text: lines.join(' '), problem: result.kept === true || unsaved.length > 0 });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function startPreview(
    mm: MediaManager,
    cam: string,
    quality: string,
    fps: number,
    echo: boolean,
    tall: boolean
  ) {
    setPreviewError(null);
    mm.acquire(deviceConstraints('', cam, quality, fps, echo, tall))
      .then(async (s) => {
        // The lobby was left for the call, or this run of the effect was
        // cleaned up: nobody owns this capture, so it is let go.
        if (handedOffRef.current || mmRef.current !== mm) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        setStream(s);
        // Device labels are only populated after permission is granted.
        const d = await mm.listDevices().catch(() => EMPTY_DEVICES);
        setDevices(d);
        const micSettings = s.getAudioTracks()[0]?.getSettings?.() ?? {};
        const camSettings = s.getVideoTracks()[0]?.getSettings?.() ?? {};
        setMicId(micSettings.deviceId ?? d.audioInputs[0]?.deviceId ?? '');
        setCamId(cam === NO_CAMERA ? cam : (camSettings.deviceId ?? d.videoInputs[0]?.deviceId ?? ''));
        setActual(describeTrack(s.getVideoTracks()[0]));
        const outputs = await listSpeakers();
        if (outputs.length > 0) setSpeakers(outputs);
      })
      .catch((e: unknown) => {
        // A run of the effect that was cleaned up has no preview to explain.
        if (mmRef.current === mm) setPreviewError(previewProblem(e));
      });
  }

  useEffect(() => {
    // A producer publishes nothing, so opening its camera would only light it up.
    if (isPresent || producer) return;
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
      const heard = localStorage.getItem(LISTENING_KEY);
      // Anything but one of the three answers is "not said".
      if (isListening(heard)) savedListening = heard;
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
    startPreview(mm, micAlone ? NO_CAMERA : '', saved, savedFps, savedListening === 'speakers-ec', savedPortrait);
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
      // down turns Join and the question off until the new one is open.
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
      mm.setAudioEnabled(micOn);
      mm.setVideoEnabled(camOn);
      setStream(s);
      // A switch that works makes any earlier failed one moot.
      setError(null);
      setPreviewError(null);
      setMicId(nextMic);
      setCamId(nextCam);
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
        setMicOn(true);
        setCamOn(true);
        setPreviewError(previewProblem(e));
        return;
      }
      setError(e instanceof Error ? e.message : 'Could not switch device.');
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
    // Not beside a capture that is still being opened.
    if (mmRef.current && !reopeningRef.current) {
      // What the person chose: no camera after Microphone only.
      const cam = camId === NO_CAMERA ? NO_CAMERA : '';
      startPreview(mmRef.current, cam, qualityId, frameRate, listening === 'speakers-ec', portrait);
    }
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
    // Echo cancellation is a capture setting, so only that change opens the
    // microphone again; the other answers change nothing that is captured.
    if ((next === 'speakers-ec') !== (listening === 'speakers-ec')) {
      void reacquire(micId, camId, qualityId, frameRate, next);
      return;
    }
    setListening(next);
    try {
      localStorage.setItem(LISTENING_KEY, next);
    } catch {
      /* private mode — the choice just doesn't persist */
    }
  }

  function toggleMic() {
    const next = !micOn;
    setMicOn(next);
    mmRef.current?.setAudioEnabled(next);
  }
  function toggleCam() {
    const next = !camOn;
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

  /**
   * Joining from this tab takes the host seat, and a take that another tab of
   * this browser is recording ends where it is. Asked right before the stream
   * is handed over, so the answer is about this moment and not about page load.
   */
  async function okToTakeSeat(): Promise<boolean> {
    if (joiningRef.current) return false;
    joiningRef.current = true;
    // A no clears it and leaves the lobby as it was. A yes is the hand-over.
    joiningRef.current = !(await isTakeLockHeld(slug)) || window.confirm(TAKEOVER_PROMPT);
    return joiningRef.current;
  }

  async function presentOnly(name: string) {
    if (!name.trim()) return;
    try {
      const screenStream = await getScreenStream();
      // After the picker, not before it: the picker needs the click's user
      // activation, and a dialog left open outlasts that.
      if (!(await okToTakeSeat())) {
        screenStream.getTracks().forEach((t) => t.stop());
        return;
      }
      handedOffRef.current = true;
      mmRef.current?.stop();
      stream?.getTracks().forEach((t) => t.stop());
      if (chosen.length > 0) onSendBackups?.(chosen.map((b) => b.file));
      onJoin(emptyStream(), name.trim(), true, screenStream);
    } catch (e) {
      if (e instanceof Error && e.name !== 'AbortError' && e.name !== 'NotAllowedError') {
        setError(e.message);
      }
    }
  }

  if (producer) {
    return <ProducerLobby slug={slug} isHost={isHost} onJoin={(name) => onJoin(emptyStream(), name)} />;
  }

  if (isPresent) {
    return <PresentLobby slug={slug} isHost={isHost} error={error} onPresentOnly={presentOnly} />;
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
    setLive: markLive,
  };
  const kept: LobbyBackups = {
    backups,
    toSend,
    chosen,
    journals,
    saving,
    saveNote,
    toggleSend,
    removeBackup,
    saveUnsaved,
    removeUnsaved,
  };

  return (
    <main className="min-h-screen bg-white text-[#202124]">
      <SiteHeader />

      <div className="mx-auto flex max-w-6xl flex-col items-center gap-10 px-4 pb-16 pt-6 sm:px-6 lg:grid lg:grid-cols-[minmax(0,42rem)_minmax(0,24rem)] lg:justify-center lg:gap-x-16 lg:gap-y-0 lg:pb-8 lg:pt-10">
        {/* Preview */}
        <PreviewTile slug={slug} solo={solo} isHost={isHost} name={name} capture={capture} />

        {/* Join panel. Top-aligned with the preview, so it stays put while the
            column under the preview fills in. */}
        <div className="flex w-full max-w-sm flex-col items-center gap-6 text-center lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
          <h1 className="text-[28px] font-normal leading-tight tracking-tight">
            {solo ? 'Record on your own' : checkOnly ? 'Check your setup' : 'Ready to join?'}
          </h1>
          {checkOnly && (
            <div className="flex w-full flex-col items-center gap-2">
              <p className="text-[15px] leading-relaxed text-[#5f6368]">
                {solo
                  ? 'You’re not in the room, and nobody sees or hears you. Record yourself here and send the files to the host later.'
                  : 'You’re not in the room. This page tests your camera, microphone and connection on this device.'}
              </p>
              {stream && (
                <a
                  href="#preflight"
                  className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors hover:bg-[#0b57d0]/10 ${focusRing}`}
                >
                  See your checks ↓
                </a>
              )}
              <a
                href={`/r/${encodeURIComponent(slug)}/`}
                className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors hover:bg-[#0b57d0]/10 ${focusRing}`}
              >
                Go to the room
              </a>
            </div>
          )}
          {solo && (
            <SoloTake
              slug={slug}
              stream={stream}
              bitrateId={shownBitrate}
              isHost={isHost}
              onLive={markLive}
            />
          )}
          {/* The check link has no way in: the name field, Join and Present only are
              hidden with the form. */}
          <form
            className="flex w-full flex-col gap-6"
            hidden={checkOnly}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!stream || !name.trim() || reopeningRef.current) return;
              if (!(await okToTakeSeat())) return;
              // A capture change that began while the seat was being asked
              // about may have stopped the microphone: Join again once it is back.
              if (micStoppedRef.current) {
                joiningRef.current = false;
                return;
              }
              chooseBitrate(shownBitrate);
              chooseListening(shownListening);
              chooseTitle(title);
              handedOffRef.current = true;
              if (chosen.length > 0) onSendBackups?.(chosen.map((b) => b.file));
              // The capture that is open at this moment: one that arrived while
              // the seat was being asked about has replaced the preview read above.
              const joined = mmRef.current?.getStream() ?? stream;
              // Kept so a reload of this room opens the way this person joined it.
              try {
                if (joined.getVideoTracks().length === 0) localStorage.setItem(micOnlyKey(slug), '1');
                else localStorage.removeItem(micOnlyKey(slug));
              } catch {
                /* private mode — the choice just doesn't persist */
              }
              onJoin(joined, name.trim(), false, undefined, stereo);
            }}
          >
            <NameField
              name={name}
              onName={(value) => {
                setName(value);
                rememberName(value);
              }}
            />
            <label htmlFor="lobby-title" className="sr-only">
              Your title, optional
            </label>
            <input
              id="lobby-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title or company (optional)"
              maxLength={MAX_TITLE_LENGTH}
              autoComplete="organization-title"
              enterKeyHint="go"
              className={textInput}
            />
            <ListeningField isHost={isHost} capture={capture} />
            <div className="flex w-full flex-col gap-3">
              <button
                type="submit"
                disabled={!stream || !name.trim() || reopening}
                className={`w-full ${primaryBtn}`}
              >
                Join now
              </button>
              {(!stream || reopening) && (
                <p className="text-sm text-[#5f6368]">
                  Join opens once your {(pendingCam ?? camId) === NO_CAMERA ? 'microphone is' : 'camera and mic are'} on.
                </p>
              )}
              {/* A quiet alternative, not a twin of Join: picked by mistake, it
                  joins a guest unrecorded. What it does is said on screen, not
                  only in a tooltip a phone never shows. */}
              {canShareScreen && (
                <div className="flex flex-col items-center">
                  <button
                    type="button"
                    disabled={!name.trim()}
                    onClick={() => void presentOnly(name)}
                    aria-describedby="present-only-hint"
                    className={`min-h-11 rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors enabled:hover:bg-[#0b57d0]/10 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
                  >
                    Present only
                  </button>
                  <span id="present-only-hint" className="text-xs text-[#5f6368]">
                    Joins from this device only to share a screen, with no camera or mic.
                  </span>
                </div>
              )}
              {/* On a phone the checklist sits below the fold, after Join. */}
              {checkLevel === 'fail' && (
                <a
                  href="#preflight"
                  className={`inline-flex min-h-11 items-center self-center rounded-full px-3 text-sm font-medium text-[#b3261e] underline underline-offset-4 lg:hidden ${focusRing}`}
                >
                  Fix before recording — see checks below ↓
                </a>
              )}
            </div>
          </form>
          {/* Disclosure BEFORE joining, not after. The host starts recording for
              the whole room, so by the time the in-call notice appears the
              guest is already being captured — consent has to be offered while
              declining still costs nothing. */}
          {!solo && <RecordingDisclosure isHost={isHost} />}
          <TelemetryNotice />
          <InviteLinks slug={slug} isHost={isHost} />
          {(!checkOnly || solo) && <BackupsPanel slug={slug} isHost={isHost} solo={solo} kept={kept} />}
          {!checkOnly && <UnsavedRecordings kept={kept} />}
          {!checkOnly && <SingleKeysSwitch />}
          {isHost && !checkOnly && <ShowLook slug={slug} />}
          {/* Last in the panel: nothing a guest or a host needs after a crash
              moves down for it. The check page joins no call and leaves it out. */}
          {isHost && !checkOnly && <CalendarInvite slug={slug} />}
        </div>

        {/* Devices + preflight. After the Join panel in the DOM, so a phone's
            single column reaches Join without scrolling past the checklist; on
            desktop the grid puts it back under the preview. */}
        <div className="w-full max-w-2xl lg:col-start-1 lg:row-start-2">
          <DevicePickers solo={solo} capture={capture} />
          {actual && (
            <p className="mt-2 text-center text-xs text-[#5f6368]">
              Capturing {actual} · audio{' '}
              {/* Only the WAV master is uncompressed; without it audio is the MP4's. */}
              {isPcmCaptureSupported()
                ? `${WAV_SAMPLE_RATE / 1000}kHz/24-bit ${channels === 2 ? 'stereo' : 'mono'} uncompressed`
                : '(compressed)'}
              {echoOn && ' · echo cancellation on'}
            </p>
          )}
          {wideForPortrait && (
            <p role="status" className="mt-1 text-center text-xs text-[#7a4f01]">
              This camera gave a wide picture, not a portrait one.
            </p>
          )}
          {otherFps !== null && (
            <p role="status" className="mt-1 text-center text-xs text-[#7a4f01]">
              This camera gives {otherFps} fps at this quality, not {shownFrameRate}.
            </p>
          )}
          {isHighFrameRate(deliveredFps) && (
            <p
              role="status"
              className="mt-2 rounded-2xl bg-[#fef7e0] px-4 py-3 text-left text-sm leading-relaxed text-[#7a4f01]"
            >
              50 and 60 fps need a faster computer and make the video files larger. If the picture
              stutters, pick a lower frame rate.
            </p>
          )}
          {stream && (
            <div className="mt-3">
              <PreflightPanel
                slug={slug}
                stream={stream}
                qualityId={shownQuality}
                bitrateId={shownBitrate}
                frameRate={deliveredFps}
                isHost={isHost}
                onLevel={setCheckLevel}
              />
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
