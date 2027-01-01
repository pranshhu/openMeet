import { RECORDING_FRAME_RATE, WAV_BIT_DEPTH, WAV_SAMPLE_RATE, titleFrom, type Role } from '@openmeet/protocol';
import { clockSection, type ClockReading } from './clock-drift';
import { cleanFps } from './quality';
import { programMix, type ProgramMix } from './program-mix';
import type { NoticeRecord } from './notice-log';

export { MAX_CHAT_MESSAGE_LENGTH, MAX_MARKER_LABEL_LENGTH } from '@openmeet/protocol';

export interface ChapterMarker {
  /** Milliseconds from the host's recording start. */
  atMs: number;
  label: string;
  from: Role;
  name?: string;
}

export interface ChatMessage {
  from: Role;
  text: string;
  ts: number;
  fromPeerId?: string;
  fromName?: string;
  self?: boolean;
  /** Sent by someone the host set as not recorded: shown in the call, left out of the take's chat file. */
  notRecorded?: boolean;
  /** Sent to one person only: shown to the two of them, left out of the take's chat file. */
  private?: boolean;
  /** On a private line this tab sent: who it went to, by id and by the Room's role. */
  toPeerId?: string;
  toRole?: Role;
  /** On a line this tab sent: the people it was not handed to. Empty when it went to nobody, because the host removed this page. */
  notDeliveredTo?: { peerId: string; role: Role }[];
}

export interface GuestSyncInput {
  /** 0 writes `guest_*` or `guest-<name>_*`, n writes `guest<n+1>_*` or `guest<n+1>-<name>_*`. */
  slot: number;
  name?: string | undefined;
  file: string;
  /** Only when the WAV master actually received bytes. */
  wavFile?: string | undefined;
  startHostMs: number | null; // guest recorder start on the host clock, or null if sync failed
  rttMs: number | null;
  /** Set when the guest's drain hit its cap with data still queued. */
  drained?: boolean | undefined;
  noWav?: boolean | undefined;
  abandoned?: boolean | undefined;
  timedOut?: boolean | undefined;
  endedEarly?: boolean | undefined;
  /** What this guest's camera track reported when its recorder started, if the host knows. */
  trackFps?: number | null | undefined;
  /** Digest of what the host wrote; absent when the host cannot prove the whole file. */
  sha256Written?: string | undefined;
  /** This guest's file continued after a browser reload; no single digest covers it. */
  resumed?: boolean | undefined;
  /** When the host accepted the estimate `startHostMs` comes from, on the host clock; null when that was not kept. */
  clockAtMs?: number | null | undefined;
  /** A later estimate of the same start, taken as the guest's recording stopped. */
  clockEnd?: ClockReading | undefined;
}

export interface ScreenSegmentInput {
  file: string;
  /** Start relative to the host recording start. */
  offsetMs: number;
  endedEarly?: boolean | undefined;
  sharer?: string | undefined;
}

export interface CallCopyInput {
  file: string;
  /** Start relative to the host recording start. */
  offsetMs: number;
  /** Whose audio it is, when the guest gave a name. */
  name?: string | undefined;
}

/** What the host measured about one file once the take has ended. */
export interface FileCheck {
  /** Size on the host's disk. */
  bytes: number;
  /** Rebuilt from the crash journal, so no digest of what the sender sent can exist. */
  recovered?: boolean | undefined;
  /** The file in the camera's place holds sound and no picture: its recorder had no camera. */
  audioOnly?: boolean | undefined;
  /** Set when a pre-reload host camera file was not saved or holds a header only. */
  noPicture?: boolean | undefined;
  /** The folder refused a write to this file at some time in the take. */
  refused?: boolean | undefined;
  /** Only for a file that arrived from another participant. */
  received?:
    | {
        /** The sender said it had sent everything. */
        finalized: boolean;
        /** The sender's upload stopped before the end: it gave up, or the sender kept it back. */
        abandoned: boolean;
        /** Digest of what the sender sent, as the sender reported it. */
        sha256Sent?: string | undefined;
        /** Digest of what the host wrote. */
        sha256Written: string;
      }
    | undefined;
}

export interface FileVerdict {
  status: 'complete' | 'unverified' | 'incomplete';
  text: string;
}

export interface SyncReportInput {
  recordingId: string;
  hostFile?: string | undefined;
  hostStartMs: number;
  markers?: ChapterMarker[] | undefined;
  /** Uncompressed audio master, if PCM capture ran. */
  hostWavFile?: string | undefined;
  /** Every guest slot that wrote a file, lowest slot first. */
  guests: GuestSyncInput[];
  /** Screen-share segments, in order. */
  screenSegments?: ScreenSegmentInput[] | undefined;
  /** What the host's camera track reported when the take started. */
  hostTrackFps?: number | null | undefined;
  /** One entry per file in the folder, keyed by file name. */
  checks?: ReadonlyMap<string, FileCheck> | undefined;
  /** The host's own copies of each guest's live call audio, in the order they were opened. */
  callCopies?: CallCopyInput[] | undefined;
  /** Set when the take's call-copy file limit was reached, so later stretches have none. */
  callCopiesCapped?: boolean | undefined;
  /** The take was rebuilt from the browser's crash copy, not closed by a live End & save. */
  interrupted?: boolean | undefined;
  /** The take continued after a browser reload. */
  resumed?: boolean | undefined;
  /** Set when a resumed take's pre-reload host camera backup was not copied into the folder. */
  missingHostCamera?: boolean | undefined;
  /** The host's own files, each with its offset from hostStartMs; the take's first file first. */
  hostParts?: { name: string; offsetMs: number; kind: 'camera' | 'wav' }[] | undefined;
  /**
   * Whose microphone ran through the browser's echo cancellation: the host's
   * own, and guest slots. Their camera and audio files hold processed audio.
   */
  echoCancelled?: { host?: boolean | undefined; slots?: readonly number[] | undefined } | undefined;
  /**
   * The name and title each recorded person's tile showed, for lower thirds.
   * Guest titles are keyed by slot.
   */
  nameTags?:
    | {
        hostName?: string | undefined;
        hostTitle?: string | undefined;
        slotTitles?: ReadonlyMap<number, string> | undefined;
      }
    | undefined;
  /** Who was told this take was being recorded, as far as the host's page could know. */
  recordingNotice?: NoticeRecord | undefined;
  /** Guests of whom a file is not in the folder at all, so no row can say so. */
  missingFor?: readonly string[] | undefined;
  /** Guests who were to be recorded and have no file: whether their browser could record at all. */
  withoutFile?: readonly { name: string | null; cannotRecord: boolean }[] | undefined;
  /** What was lost and has no file in the folder: shared screens, and the host's own tracks after a resume. Each sentence once. */
  shareLost?: readonly string[] | undefined;
}

export interface SummaryFile {
  name: string;
  kind: 'video' | 'audio-only' | 'audio' | 'screen' | 'call';
  detail?: string | undefined;
  participant?: string | undefined;
  bytes?: number | undefined;
  verdict?: FileVerdict | undefined;
}

export interface SyncReport {
  guestMinusHostMs: number | null;
  summary: string; // one-line UI text
  json: string; // sidecar file content (<id>.sync.json)
  chapters: string; // chapters.txt, pasteable into a YouTube/podcast description
  data: SyncReportData; // same content, structured — the summary screen reads this
}

export interface SyncReportData {
  files: { host?: string; [key: string]: string | undefined };
  fileList: SummaryFile[];
  audioMasters: { host: string | null; [key: string]: string | null };
  screenFiles: string[];
  screenSegments?: ScreenSegmentInput[];
  alignment: string;
  backupNote: string;
  integrity: { ok: boolean; text: string };
  warnings: string[];
  /** What is missing and has no row in `fileList`. For the page only: `sync.json` has it in `integrity` and `warnings`. */
  lost: string[];
  markers: { at: string; atMs: number; label: string; from: string; name?: string }[];
  commands: { label: string; cmd: string }[];
  guests?: {
    slot: number;
    name?: string;
    file: string;
    wavFile?: string | null;
    offsetMs: number | null;
    integrity: { ok: boolean; text: string };
    abandoned?: boolean;
    timedOut?: boolean;
    endedEarly?: boolean;
  }[];
}

/** `H:MM:SS` past one hour, `M:SS` below it — the convention YouTube parses. */
export function formatTimecode(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** `1.5 GB`, `812 MB`, `44 kB`, `0 B`: decimal units, as file managers show them. */
export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} kB`;
  return `${n} B`;
}

// Names, chapter labels and chat text originate from other participants and
// are written directly to the host's disk. Every run of control characters,
// separators and bidirectional controls becomes one space; joiners are kept
// so joined emoji and scripts that need them survive.
export const sanitizeText = (s: string) => s.replace(/[\p{Cc}\p{Z}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]+/gu, ' ');

// A name comes from another participant and ends up in text on the host's disk,
// so every use of one goes through this first.
const cleanNameOf = (name: unknown): string =>
  typeof name === 'string' ? sanitizeText(name).trim() : '';

// A name with no letter, digit, punctuation or symbol left after cleaning has
// nothing a reader could use to tell who is meant, so it is not shown.
export const whoOf = (name: unknown, fallback: string): string => {
  const clean = cleanNameOf(name);
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(clean) ? clean : fallback;
};

// A name and a title come from other participants and end up in text on the
// host's disk, so both are cleaned; a title is then kept only when it still
// fits the length every tile shows.
function personTag(name: unknown, title: unknown) {
  const n = cleanNameOf(name);
  const t = titleFrom(cleanNameOf(title));
  return { ...(n ? { name: n } : {}), ...(t ? { title: t } : {}) };
}

/**
 * Every recorded person with their name, title and files, or null when nobody
 * has a title. A guest the host set as not recorded has no slot, so is not here.
 */
function nameTagsSection(input: SyncReportInput, hostParts: readonly { name: string }[]) {
  const tags = input.nameTags;
  const hostFiles = [...new Set([input.hostFile, input.hostWavFile, ...hostParts.map((p) => p.name)])].filter(
    (f): f is string => Boolean(f)
  );
  const people = [
    ...(input.hostFile || input.hostWavFile
      ? [{ role: 'host' as const, ...personTag(tags?.hostName, tags?.hostTitle), files: hostFiles }]
      : []),
    ...[...input.guests]
      .sort((a, b) => a.slot - b.slot)
      .map((g) => ({
        role: 'guest' as const,
        slot: g.slot,
        ...personTag(g.name, tags?.slotTitles?.get(g.slot)),
        files: [g.file, g.wavFile].filter((f): f is string => Boolean(f)),
      })),
  ];
  return people.some((p) => 'title' in p) ? { note: NAME_TAGS_NOTE, people } : null;
}

/**
 * Chapter list in description format.
 *
 * A leading 0:00 entry is synthesised when the first marker isn't at the very
 * start, because YouTube silently ignores the whole list otherwise. The output
 * is meant to be pasted as-is, so it has to be valid without editing.
 */
export function buildChapters(markers: ChapterMarker[]): string {
  const sorted = [...markers].sort((a, b) => a.atMs - b.atMs);
  const lines = sorted.map((m) => {
    const clean = sanitizeText(m.label || '').trim();
    return `${formatTimecode(m.atMs)} ${clean || 'Marker'}`;
  });
  if (sorted.length === 0) return '';
  if ((sorted[0] as ChapterMarker).atMs >= 1000) lines.unshift('0:00 Start');
  return lines.join('\n') + '\n';
}

/** Plain chat log of the take: [m:ss] role Name: text. */
export function buildChatLog(
  messages: ChatMessage[],
  opts: { startMs: number; endMs: number; localName: string }
): string {
  const inWindow = messages.filter((m) => !m.notRecorded && !m.private && m.ts >= opts.startMs && m.ts <= opts.endMs);
  if (inWindow.length === 0) return '';
  const lines = inWindow.map((m) => {
    const time = formatTimecode(m.ts - opts.startMs);
    const rawName = m.self ? (opts.localName || m.fromName) : m.fromName;
    const speaker = rawName ? `${m.from} ${sanitizeText(rawName)}` : m.from;
    const text = sanitizeText(m.text);
    return `[${time}] ${speaker}: ${text}`;
  });
  return lines.join('\n') + '\n';
}

function remuxCmd(file: string): string {
  const out = file.replace(/\.[^.]+$/, '') + '_seekable.mp4';
  // -tag:v avc1 re-tags the video track regardless of whether it was recorded as
  // avc1 or avc3 (same H.264 bytestream, different parameter-set signalling) — the
  // file an editor opens is always avc1, which is the tag editors expect.
  return `ffmpeg -i "${file}" -c copy -tag:v avc1 -movflags +faststart "${out}"`;
}

/**
 * Pair a video file with its uncompressed audio master, losslessly.
 *
 * The output is .mov, not .mp4: MP4 has no standard way to carry linear PCM, so
 * muxing the WAV into MP4 would mean re-encoding the audio and throwing away the
 * exact thing the WAV exists to preserve. MOV carries PCM natively, and every
 * editor that opens MP4 opens MOV.
 */
function muxWavCmd(video: string, wav: string): string {
  const out = video.replace(/\.[^.]+$/, '') + '_master.mov';
  return `ffmpeg -i "${video}" -i "${wav}" -map 0:v -map 1:a -c:v copy -c:a copy -tag:v avc1 "${out}"`;
}

const seconds = (ms: number) => (ms / 1000).toFixed(3);

// The remux with a start delay. Real padding would mean encoding black frames,
// so the delay is an empty edit in the container and the stream is copied as is.
function alignVideoCmd(file: string, padMs: number): string {
  const out = file.replace(/\.[^.]+$/, '') + '_aligned.mp4';
  return `ffmpeg -itsoffset ${seconds(padMs)} -i "${file}" -c copy -tag:v avc1 -movflags +faststart "${out}"`;
}

// PCM in, PCM out at the depth the master was written in, so every sample after
// the silence is the one in the master. all=1 delays every channel, not only the
// first; the depth is named because ffmpeg writes 16-bit WAV otherwise; -rf64
// keeps a copy that crosses 4 GiB readable.
function alignWavCmd(file: string, padMs: number): string {
  const out = file.replace(/\.[^.]+$/, '') + '_aligned.wav';
  return `ffmpeg -i "${file}" -af "adelay=${padMs}:all=1" -c:a pcm_s${WAV_BIT_DEPTH}le -rf64 auto "${out}"`;
}

// The FLAC beside a master: the same name with a .flac extension.
function flacName(file: string): string {
  return file.replace(/\.[^.]+$/, '') + '.flac';
}

// A FLAC beside the master: the same samples in a file that is usually smaller.
// Nothing names a depth or a channel count, because ffmpeg's FLAC encoder keeps
// the input's.
export function flacCmd(file: string): string {
  return `ffmpeg -i "${file}" -c:a flac "${flacName(file)}"`;
}

// Decodes the master and its FLAC copy and prints one MD5 line for each. Both are
// hashed as PCM at the master's depth: ffmpeg's md5 output is 16-bit unless told
// otherwise, which would leave the low byte of every sample out of the comparison.
export function flacCheckCmd(file: string): string {
  const pcm = `-c:a pcm_s${WAV_BIT_DEPTH}le -f md5 -`;
  return `ffmpeg -v error -i "${file}" -i "${flacName(file)}" -map 0:a ${pcm} -map 1:a ${pcm}`;
}

const FLAC_NOTE =
  'Optional. openMeet records WAV. Each encode command writes a FLAC beside a WAV master: the same samples in a ' +
  'file that is usually smaller, with the depth, the rate and the channels the WAV has. Each check command ' +
  'decodes the WAV and its FLAC and prints two MD5 lines. When the two lines are the same the FLAC holds every ' +
  'sample of the WAV, and only then is it safe to delete the WAV; when they differ, or ffmpeg prints an error, ' +
  'keep the WAV and encode again. The pairing and aligned-copy commands read the WAV, so run them before ' +
  'deleting it.';

const ALIGNED_HINT =
  "The aligned-copy commands under Commands for ffmpeg write copies that start when the host's recording starts, " +
  "so each copy lines up with the host's files at 00:00 on a timeline. Audio copies get real silence. " +
  'Video copies are not re-encoded: the delay is stored in the file, and an editor that ignores it needs ' +
  'the clip moved by the time shown with its command.';

const AUDIO_ONLY_NOTE =
  'These files were recorded with no camera. Each is an MP4 that holds compressed audio and no picture, so it has no pairing command and no frame-rate entry. Edit from the WAV master of the same person.';

const FRAME_RATE_NOTE =
  "MediaRecorder has no constant-frame-rate setting, so the frame rate inside these files can vary. requestedFps is the rate a camera is asked for by default. trackFps is what the browser reported that camera running at when its recording started, or null when that was not reported; a screen is only captured when it changes, so screen files have none. Neither is a count of the frames in a file. For that, run the file's measure command: it decodes the file with your own ffmpeg, and its last VFR line reads 0.000000 when every frame interval is the same.";

const CONFORM_NOTE =
  'Each conform command re-encodes the video to a constant frame rate: trackFps when it is known, requestedFps otherwise. That is not lossless and it is slow; the audio is copied untouched. Run it only when an editor drifts or refuses a file. The result is seekable, so it replaces the remux for that file; for every other file the lossless remux under seekability is still the one to run.';

const NAME_TAGS_NOTE =
  "Each recorded person's name and title as their tile showed them in the call. Nothing is drawn into the video files; use these for lower thirds.";

const ECHO_DETAIL = 'echo cancellation on';

const ECHO_NOTE =
  "These files were recorded with the browser's echo cancellation on, chosen in the lobby by the person they belong to because they were listening on speakers. Their audio is processed, not raw: the other voices are taken out of it, so it may not line up by waveform against the other files. That person's own backup and the host's call-audio copy of them hold the same processed audio.";

/**
 * ffmpeg's spelling of a frame rate: the NTSC rates as the exact fractions
 * editors use, the rest as reported.
 */
function ffmpegRate(fps: number): string {
  for (const n of [24000, 30000, 60000]) {
    if (Math.abs(fps - n / 1001) < 0.01) return `${n}/1001`;
  }
  return String(fps);
}

// Runs on the user's machine: vfrdet counts the frame intervals that differ.
// The tab writes the encoder's bytes without reading them back, so it has no
// such count to offer.
function measureFpsCmd(file: string): string {
  return `ffmpeg -hide_banner -i "${file}" -an -vf vfrdet -f null -`;
}

/**
 * Re-encode to a constant frame rate. Unlike remuxCmd this is not lossless: a
 * frame rate cannot be changed by copying the stream. The fps filter rather
 * than -fps_mode or -vsync, because -fps_mode is missing before ffmpeg 5.1 and
 * -vsync is deprecated after it; the filter works in both. Audio is copied.
 */
function conformCmd(file: string, fps: number): string {
  const out = file.replace(/\.[^.]+$/, '') + '_cfr.mp4';
  return `ffmpeg -i "${file}" -vf fps=${ffmpegRate(fps)} -c:v libx264 -crf 18 -c:a copy -movflags +faststart "${out}"`;
}

/**
 * One video file's frame-rate entry. The reported rate is bounded here, where
 * it becomes part of a command, whatever the caller was handed.
 */
function frameRateEntry(file: string, kind: 'camera' | 'screen', reported?: number | null) {
  const trackFps = kind === 'camera' ? cleanFps(reported) : null;
  return {
    file,
    kind,
    trackFps,
    measure: measureFpsCmd(file),
    conform: conformCmd(file, trackFps ?? RECORDING_FRAME_RATE),
  };
}

/** What the page and the report say about guests whose files did not open. */
export const lateFilesText = (names: readonly string[]): string =>
  `The folder did not open every file for ${names.join(', ')} in time, so a file is missing or incomplete here. They may still have it in their own backup.`;

/** What the report says about a share that ran through the host's reload: nothing after it was recorded until the sharer shared again. */
export const unrecordedShareText = (name: string): string =>
  `${whoOf(name, 'A guest')}’s shared screen was not recorded in full: a part after the reload is missing. Their browser may still have a safety copy: ask them to open the room link again.`;

/** Integrity verdict for the transferred guest track. */
export function integrityVerdict(sent?: string, written?: string): { ok: boolean; text: string } {
  if (!sent || !written) {
    return { ok: false, text: 'Integrity not verified — one of the digests is missing.' };
  }
  return sent === written
    ? { ok: true, text: 'Integrity verified — bytes written match bytes sent (sha256).' }
    : { ok: false, text: 'INTEGRITY MISMATCH — the received file differs from what was sent. Keep the guest backup.' };
}

const HOST_MISSING_TEXT = 'The host’s recording from before the reload was not saved, or its file has no picture.';

/**
 * One file's verdict, in words a host can act on.
 *
 * A file that arrived from a guest is complete only when the sender said it
 * had sent everything and the two digests agree; anything short of that says
 * what is missing and where the full copy is. The host's own files never
 * travelled, so there is nothing to compare: they are complete once they
 * hold bytes, unless the folder refused a part of one or a camera file from
 * before a reload has no picture.
 */
export function fileVerdict(
  c: FileCheck | undefined,
  who: string,
  kind: SummaryFile['kind'] = 'video'
): FileVerdict {
  if (!c) return { status: 'unverified', text: 'Not verified. This file was not checked.' };
  const r = c.received;
  const ask = `Ask ${who} for the backup their browser kept; it is listed in the lobby on their device.`;
  const incomplete = (text: string): FileVerdict => ({ status: 'incomplete', text });
  if (c.noPicture) return incomplete(HOST_MISSING_TEXT);
  if (c.refused && !r) {
    return incomplete(
      `Incomplete. The folder stopped taking this file during the take, so part of it is missing.${
        kind === 'call' ? '' : ' This browser’s safety copy may have the rest.'
      }`
    );
  }
  if (c.bytes === 0) {
    return incomplete(
      r
        ? `Empty. Nothing arrived from ${who}. If they were recording, ask them for the backup their browser kept; it is listed in the lobby on their device.`
        : // A screen segment has no downloaded backup in the summary, so its
          // sentence names none.
          kind === 'screen'
          ? 'Empty. Nothing was recorded.'
          : "Empty. Nothing was recorded. Your browser's backup, if it caught anything, is under Safety copies in the Take panel; download it before you leave the call."
    );
  }
  if (c.recovered) {
    return {
      status: 'unverified',
      text: 'Not verified. This file was rebuilt from the browser’s crash copy, so there was no checksum to compare.',
    };
  }
  if (!r) return { status: 'complete', text: 'Complete. Recorded on this computer.' };
  if (r.abandoned) {
    return incomplete(
      `Incomplete. The upload from ${who} stopped before the end, so this file ends early. Their backup has the rest.`
    );
  }
  if (r.sha256Sent && r.sha256Sent === r.sha256Written) {
    return { status: 'complete', text: `Complete. Matches what ${who} sent (SHA-256).` };
  }
  if (r.sha256Sent || (r.finalized && c.refused)) {
    return incomplete(
      `Incomplete. Part of this file is missing or damaged: it differs from what ${who} sent${r.sha256Sent ? ' (SHA-256)' : ''}. ${ask}`
    );
  }
  if (r.finalized) {
    return { status: 'unverified', text: `Complete, not verified. No checksum arrived from ${who} to compare.` };
  }
  return incomplete(`Incomplete. No finish signal arrived from ${who}, so this file may end early. ${ask}`);
}

/**
 * Builds the editor companion for a finished recording:
 *  - #2 alignment: the start-time offset between the host and guest files so they
 *    can be lined up on a multicam timeline (they start at independent click times).
 *  - #3 seekability: a lossless (no re-encode) ffmpeg remux that adds a seek index
 *    + faststart, since MediaRecorder writes the container progressively.
 * Pure — no I/O — so it is fully unit-testable; the caller writes/downloads `json`.
 */
export function buildSyncReport(input: SyncReportInput): SyncReport {
  const { recordingId, hostFile, hostStartMs, guests } = input;
  // A file recorded with no camera. Without its check a file reads as a camera file.
  const audioOnly = (file: string | undefined) =>
    file !== undefined && input.checks?.get(file)?.audioOnly === true;
  const markers = input.markers ?? [];
  const screenSegments = input.screenSegments ?? [];
  const screenFiles = screenSegments.map((s) => s.file);
  // The host's own track is one file per part once a take is picked up after a
  // reload: the pre-crash part and the file written from the reload onward.
  const hostParts = input.hostParts ?? [];
  const hostFilePart = hostParts.find((p) => p.name === hostFile);
  const hostWavPart = hostParts.find((p) => p.name === input.hostWavFile);
  const extraHostParts = hostParts.filter(
    (p) => p.name !== hostFile && p.name !== input.hostWavFile
  );
  // A guest's display name is theirs to choose, and this goes to the host's disk.
  const callCopies = (input.callCopies ?? []).map((c) => {
    const name = cleanNameOf(c.name);
    return { file: c.file, offsetMs: c.offsetMs, ...(name ? { name } : {}) };
  });

  const filesRecord: SyncReportData['files'] = hostFile ? { host: hostFile } : {};
  const audioMastersRecord: SyncReportData['audioMasters'] = { host: input.hostWavFile ?? null };
  const remuxCommands: { label: string; cmd: string }[] = hostFile
    ? [{ label: 'Make the host file seekable (lossless)', cmd: remuxCmd(hostFile) }]
    : [];
  const seekabilityMap: Record<string, string> = hostFile
    ? { remuxHost: remuxCmd(hostFile) }
    : {};
  const combineMap: Record<string, string> = {
    ...(input.hostWavFile && hostFile && !audioOnly(hostFile) ? { host: muxWavCmd(hostFile, input.hostWavFile) } : {}),
  };
  const combineCommands: { label: string; cmd: string }[] = input.hostWavFile && hostFile && !audioOnly(hostFile)
    ? [{ label: 'Host: pair video with the uncompressed audio master', cmd: muxWavCmd(hostFile, input.hostWavFile) }]
    : [];

  const warnings: string[] = [];
  if (input.interrupted) {
    warnings.push('This recording was interrupted — the files were rebuilt from the browser’s copy after it closed.');
  }
  if (input.resumed) {
    warnings.push(
      "This recording continued after a browser reload, so the host's own track is in more than one file. " +
        "Each one's offset from the start is in hostParts."
    );
  }
  const guestReports: NonNullable<SyncReportData['guests']> = [];
  const timelineGuests: {
    slot: number;
    name: string | undefined;
    file: string;
    startUnixMs: number | null;
    offsetMs: number | null;
    rttMs: number | null;
  }[] = [];
  const alignmentLines: string[] = [];

  const alignedFiles: { file: string; padMs: number | null; cmd?: string }[] = [];
  const alignCommands: { label: string; cmd: string }[] = [];
  const align = (file: string, offsetMs: number | null, who: string, wav = false) => {
    // Zero is the floor: a guest starts on the host's signal, so an estimate
    // that puts it before the host is clock-sync error, and zero is nearer the
    // truth than the estimate.
    const padMs =
      offsetMs === null || !Number.isFinite(offsetMs) ? null : Math.max(0, Math.round(offsetMs));
    if (!padMs) {
      alignedFiles.push({ file, padMs });
      return;
    }
    const cmd = wav ? alignWavCmd(file, padMs) : alignVideoCmd(file, padMs);
    alignedFiles.push({ file, padMs, cmd });
    alignCommands.push({
      label: wav
        ? `${who}: aligned copy of the audio master (${seconds(padMs)} s of silence added)`
        : `${who}: aligned copy of the ${audioOnly(file) ? 'audio' : 'video'} (starts ${seconds(padMs)} s in)`,
      cmd,
    });
  };
  if (hostFile) align(hostFile, hostFilePart?.offsetMs ?? 0, 'Host');
  if (input.hostWavFile) align(input.hostWavFile, hostWavPart?.offsetMs ?? 0, 'Host', true);
  for (const p of extraHostParts) align(p.name, p.offsetMs, 'Host', p.kind === 'wav');

  for (const g of guests) {
    const { slot } = g;
    const key = slot === 0 ? 'guest' : `guest${slot + 1}`;
    const defaultName = slot === 0 ? 'Guest' : `Guest ${slot + 1}`;
    const cleanName = cleanNameOf(g.name);
    const displayName = cleanName || defaultName;

    filesRecord[key] = g.file;
    audioMastersRecord[key] = g.wavFile ?? null;

    const remuxKey = slot === 0 ? 'remuxGuest' : `remuxGuest${slot + 1}`;
    seekabilityMap[remuxKey] = remuxCmd(g.file);
    remuxCommands.push({
      label: `Make the ${slot === 0 && !cleanName ? 'guest' : displayName} file seekable (lossless)`,
      cmd: remuxCmd(g.file),
    });

    if (g.wavFile && !audioOnly(g.file)) {
      combineMap[key] = muxWavCmd(g.file, g.wavFile);
      combineCommands.push({
        label: `${slot === 0 && !cleanName ? 'Guest' : displayName}: pair video with the uncompressed audio master`,
        cmd: muxWavCmd(g.file, g.wavFile),
      });
    } else if (g.noWav) {
      warnings.push(`no WAV master for ${displayName}`);
    }

    // Offset
    const guestMinusHostMs = g.startHostMs === null ? null : g.startHostMs - hostStartMs;
    align(g.file, guestMinusHostMs, displayName);
    if (g.wavFile) align(g.wavFile, guestMinusHostMs, displayName, true);

    if (guestMinusHostMs === null) {
      if (guests.length === 1) {
        warnings.push('Clock sync did not converge, so the start offset is unknown. Align by waveform.');
        alignmentLines.push('Clock sync unavailable — align the two files by their audio waveform (clap/slate).');
      } else {
        warnings.push(`Clock sync did not converge for ${displayName}, so the start offset is unknown. Align by waveform.`);
        alignmentLines.push(`Clock sync unavailable for ${displayName} — align by audio waveform.`);
      }
    } else {
      if (guests.length === 1 && !cleanName) {
        alignmentLines.push(
          guestMinusHostMs >= 0
            ? `Guest started ${guestMinusHostMs} ms AFTER host. Shift the guest clip +${guestMinusHostMs} ms (later) relative to host.`
            : `Guest started ${-guestMinusHostMs} ms BEFORE host. Shift the guest clip ${guestMinusHostMs} ms (earlier) relative to host.`
        );
      } else {
        alignmentLines.push(
          guestMinusHostMs >= 0
            ? `${displayName} started ${guestMinusHostMs} ms AFTER host. Shift the ${displayName} clip +${guestMinusHostMs} ms (later) relative to host.`
            : `${displayName} started ${-guestMinusHostMs} ms BEFORE host. Shift the ${displayName} clip ${guestMinusHostMs} ms (earlier) relative to host.`
        );
      }
    }

    // Integrity: the camera file's verdict, under the key scripts already read.
    // A resumed file is two stretches joined in one name, so no single digest of
    // what was sent can stand for it, and that is said rather than left generic.
    const camera = g.resumed
      ? {
          status: 'unverified' as const,
          text: 'Not verified — this file continued after a browser reload, so no single digest covers it.',
        }
      : fileVerdict(input.checks?.get(g.file), whoOf(cleanName, 'the guest'), 'video');
    const integrity = { ok: camera.status === 'complete', text: camera.text };
    if (g.resumed) {
      warnings.push(guests.length === 1 ? integrity.text : `${displayName}: ${integrity.text}`);
    }

    if (g.drained === false) {
      warnings.push(
        guests.length === 1
          ? 'The guest could not finish sending within the drain window — the guest file may be short. Use the guest backup for the tail.'
          : `${displayName} could not finish sending within the drain window — the file may be short. Use the guest backup for the tail.`
      );
    }

    const endedEarly = Boolean(g.abandoned || g.timedOut || g.endedEarly);
    const abandoned = Boolean(g.abandoned);
    const timedOut = Boolean(g.timedOut);

    guestReports.push({
      slot,
      ...(cleanName ? { name: cleanName } : {}),
      file: g.file,
      wavFile: g.wavFile ?? null,
      offsetMs: guestMinusHostMs,
      integrity,
      ...(abandoned ? { abandoned: true } : {}),
      ...(timedOut ? { timedOut: true } : {}),
      ...(endedEarly ? { endedEarly: true } : {}),
    });
    timelineGuests.push({
      slot,
      name: cleanName || undefined,
      file: g.file,
      startUnixMs: g.startHostMs,
      offsetMs: guestMinusHostMs,
      rttMs: g.rttMs,
    });
  }

  const primaryGuestMinusHostMs = guestReports[0]?.offsetMs ?? null;

  // How each guest's offset was measured and whether the clocks held. It is a
  // companion: a failure here must not cost the take its sync file.
  let clock: ReturnType<typeof clockSection> = null;
  try {
    clock = clockSection(
      hostStartMs,
      // A name is the guest's to choose, and this goes to the host's disk.
      guests.map((g) => ({ ...g, name: cleanNameOf(g.name) || undefined }))
    );
  } catch {
    // The report is written without the section.
  }

  // Another companion, built the same way.
  let nameTags: ReturnType<typeof nameTagsSection> = null;
  try {
    nameTags = nameTagsSection(input, hostParts);
  } catch {
    // The report is written without the section.
  }

  const backupNote =
    "The offset applies to the guest files the host wrote (guest-<name>_*, guest2-<name>_*, ...), not to a participant's own backup copy, which started at a different instant.";

  const alignment = alignmentLines.join('\n');

  const fileList: SummaryFile[] = [
    ...(hostFile
      ? [
          {
            name: hostFile,
            kind: audioOnly(hostFile) ? ('audio-only' as const) : ('video' as const),
            ...(hostFilePart && hostFilePart.offsetMs > 0
              ? { detail: `continues from ${seconds(hostFilePart.offsetMs)} s` }
              : {}),
          },
        ]
      : []),
    ...guests.map((g) => {
      const participant = cleanNameOf(g.name);
      return {
        name: g.file,
        kind: audioOnly(g.file) ? ('audio-only' as const) : ('video' as const),
        ...(participant ? { participant } : {}),
      };
    }),
    ...(input.hostWavFile
      ? [
          {
            name: input.hostWavFile,
            kind: 'audio' as const,
            ...(hostWavPart && hostWavPart.offsetMs > 0
              ? { detail: `continues from ${seconds(hostWavPart.offsetMs)} s` }
              : {}),
          },
        ]
      : []),
    ...guests
      .filter((g) => Boolean(g.wavFile))
      .map((g) => {
        const participant = cleanNameOf(g.name);
        return {
          name: g.wavFile!,
          kind: 'audio' as const,
          ...(participant ? { participant } : {}),
        };
      }),
    ...screenSegments.map((s) => {
      const sharer = cleanNameOf(s.sharer);
      const parts = [
        sharer,
        `+${s.offsetMs}ms`,
      ].filter(Boolean);
      return {
        name: s.file,
        kind: 'screen' as const,
        detail: parts.join(', '),
        ...(sharer ? { participant: sharer } : {}),
      };
    }),
    ...callCopies.map((c) => ({
      name: c.file,
      kind: 'call' as const,
      detail: [c.name, `+${c.offsetMs}ms`].filter(Boolean).join(', '),
      ...(c.name ? { participant: c.name } : {}),
    })),
    // Appended after every other row so a resumed take never pushes the
    // host file, or a guest's, out of the position a reader expects.
    ...extraHostParts.map((p) => ({
      name: p.name,
      kind: p.kind === 'wav' ? ('audio' as const) : ('video' as const),
      detail: p.offsetMs > 0 ? `continues from ${seconds(p.offsetMs)} s` : 'the part before the reload',
    })),
  ].map((f: SummaryFile) => {
    const c = input.checks?.get(f.name);
    const who = whoOf(f.participant, f.kind === 'screen' ? 'the sharer' : 'the guest');
    return { ...f, ...(c ? { bytes: c.bytes } : {}), verdict: fileVerdict(c, who, f.kind) };
  });

  // The host's own files of this session, and both files of each such guest. A
  // host file from before a reload is left out: what its microphone was asked
  // for is not known here.
  const echoSlots = new Set(input.echoCancelled?.slots ?? []);
  const echoFiles = [
    ...(input.echoCancelled?.host ? [hostFile, input.hostWavFile] : []),
    ...guests.filter((g) => echoSlots.has(g.slot)).flatMap((g) => [g.file, g.wavFile]),
  ].filter((f): f is string => Boolean(f));
  for (const f of fileList) {
    if (echoFiles.includes(f.name)) f.detail = [f.detail, ECHO_DETAIL].filter(Boolean).join(', ');
  }

  const flagged = fileList.filter((f) => f.verdict?.status !== 'complete').length;
  const missing = [...new Set((input.missingFor ?? []).map((name) => whoOf(name, 'a guest')))];
  const noFile = [
    ...(input.shareLost ?? []),
    ...(missing.length > 0 ? [lateFilesText(missing)] : []),
    ...new Set(
      (input.withoutFile ?? []).map((g) =>
        g.cannotRecord
          ? `${whoOf(g.name, 'A guest')} was not recorded: their browser can’t record MP4.`
          : `No recording from ${whoOf(g.name, 'a guest')} arrived. Their browser may still have a safety copy: ask them to open the room link again.`
      )
    ),
  ];
  const problems = [
    ...(flagged > 0
      ? [`Not every file is complete and verified (${flagged} of ${fileList.length}). Each file's verdict says why.`]
      : []),
    ...noFile,
    ...(input.missingHostCamera && flagged === 0 ? [HOST_MISSING_TEXT] : []),
  ];
  const overallIntegrity = { ok: problems.length === 0, text: problems.join(' ') || 'Every file is complete.' };
  if (!overallIntegrity.ok) warnings.push(overallIntegrity.text);
  if (input.missingHostCamera && flagged > 0) warnings.push(HOST_MISSING_TEXT);

  const screenRemuxCommands = screenFiles.map((f, i) => ({
    label: `Make screen segment ${i + 1} seekable`,
    cmd: remuxCmd(f),
  }));
  screenSegments.forEach((s, i) => align(s.file, s.offsetMs, `Screen segment ${i + 1}`));

  // A companion like the clock section: a failure here must not cost the take
  // its sync file.
  let program: ProgramMix | null = null;
  try {
    program = programMix(input, alignedFiles, fileList);
  } catch {
    // The report is written without the section.
  }

  // Every WAV master this report lists is a row of kind audio: the host's, each
  // guest's, and the host's file from before a reload. A call-audio copy is not
  // one: it was never lossless.
  const flacFiles = fileList
    .filter((f) => f.kind === 'audio')
    .map((f) => ({ file: f.name, encode: flacCmd(f.name), check: flacCheckCmd(f.name) }));
  // Each label starts with the file's name: the summary keys a row by its label,
  // and a take that continued after a reload has two host files.
  const flacCommands = flacFiles.flatMap((f) => [
    { label: `${f.file}: FLAC copy, lossless and usually smaller`, cmd: f.encode },
    {
      label: `${f.file}: check the FLAC copy, and delete the WAV only if its two MD5 lines match and ffmpeg prints no error`,
      cmd: f.check,
    },
  ]);

  const commands: { label: string; cmd: string }[] = [
    ...remuxCommands,
    ...screenRemuxCommands,
    ...combineCommands,
    ...alignCommands,
    ...flacCommands,
    ...(program ? [program.row] : []),
  ];

  const audioOnlyFiles = [hostFile, ...guests.map((g) => g.file)].filter(
    (f): f is string => audioOnly(f)
  );

  const report = {
    recordingId,
    files: filesRecord,
    ...(hostParts.length > 0
      ? { hostParts: hostParts.map((p) => ({ file: p.name, offsetMs: p.offsetMs, kind: p.kind })) }
      : {}),
    timeline: {
      hostStartUnixMs: hostStartMs,
      guestStartUnixMs: guests[0]?.startHostMs ?? null, // expressed on the host clock
      guestMinusHostMs: primaryGuestMinusHostMs,
      clockSyncRttMs: guests[0]?.rttMs ?? null,
      ...(guests.length > 1 ? { guests: timelineGuests } : {}),
      ...(screenSegments.length > 0 ? { screenSegments } : {}),
    },
    alignment,
    backupNote,
    markers: markers
      .slice()
      .sort((a, b) => a.atMs - b.atMs)
      .map((m) => ({
        at: formatTimecode(m.atMs),
        atMs: m.atMs,
        label: sanitizeText(m.label || '').trim(),
        from: m.from,
        ...(cleanNameOf(m.name) ? { name: cleanNameOf(m.name) } : {}),
      })),
    audioMasters: {
      ...audioMastersRecord,
      // The rate is fixed: capture runs the mic through an AudioContext at
      // WAV_SAMPLE_RATE, so a device that runs at another rate is resampled.
      note:
        `Uncompressed ${WAV_BIT_DEPTH}-bit PCM at ${WAV_SAMPLE_RATE / 1000} kHz, whatever rate the ` +
        'microphone ran at. Edit from these; the MP4 audio track is the convenience copy.',
    },
    ...(audioOnlyFiles.length > 0 ? { audioOnly: { note: AUDIO_ONLY_NOTE, files: audioOnlyFiles } } : {}),
    screenFiles,
    ...(screenSegments.length > 0 ? { screenSegments } : {}),
    ...(guests.length > 0 ? { guests: guestReports } : {}),
    ...(callCopies.length > 0 || input.callCopiesCapped
      ? {
          callCopies: {
            note:
              "The host's own recording of each guest's live call audio: call quality, as the host heard it. A fallback for a guest track that is missing or short. Place each file at its offsetMs from the host start." +
              (input.callCopiesCapped
                ? ' The take reached its file limit, so later stretches have no copy.'
                : ''),
            files: callCopies,
          },
        }
      : {}),
    ...(echoFiles.length > 0 ? { echoCancellation: { note: ECHO_NOTE, files: echoFiles } } : {}),
    ...(nameTags ? { nameTags } : {}),
    ...(input.recordingNotice ? { recordingNotice: input.recordingNotice } : {}),
    integrity: overallIntegrity.text,
    verification: fileList.map((f) => ({
      file: f.name,
      bytes: f.bytes ?? null,
      status: f.verdict?.status,
      detail: f.verdict?.text,
    })),
    warnings,
    seekability: {
      note: 'MediaRecorder writes MP4 progressively and may lack a seek index/duration until remuxed. This is lossless (no re-encode) and fast.',
      ...seekabilityMap,
      ...(screenFiles.length > 0 ? { remuxScreen: screenFiles.map(remuxCmd) } : {}),
    },
    combine: {
      note: 'Pairs each camera file with its uncompressed audio master, losslessly. Output is .mov because MP4 cannot carry linear PCM without re-encoding.',
      ...combineMap,
    },
    aligned: {
      note:
        "Each cmd writes a copy that starts at the host's recording start, so the copies and the host's own files " +
        'all go at 00:00 on a timeline. padMs is how late the file starts: 0 needs no copy, null means the start ' +
        "is unknown (align by waveform). A start estimated before the host's counts as 0. WAV copies get real " +
        'silence, losslessly. MP4 copies are not re-encoded and are seekable like the remux copies: the delay is ' +
        'stored as an edit list, and an editor that ignores it needs the clip moved by padMs.',
      files: alignedFiles,
    },
    ...(clock ? { clock } : {}),
    ...(flacFiles.length > 0 ? { flac: { note: FLAC_NOTE, files: flacFiles } } : {}),
    ...(program ? { program: program.section } : {}),
    frameRate: {
      note: FRAME_RATE_NOTE,
      requestedFps: RECORDING_FRAME_RATE,
      conformNote: CONFORM_NOTE,
      files: [
        ...(hostFile && !audioOnly(hostFile) ? [frameRateEntry(hostFile, 'camera', input.hostTrackFps)] : []),
        ...guests.filter((g) => !audioOnly(g.file)).map((g) => frameRateEntry(g.file, 'camera', g.trackFps)),
        ...screenFiles.map((f) => frameRateEntry(f, 'screen')),
      ],
    },
    generatedBy: 'openMeet',
  };

  const summary =
    primaryGuestMinusHostMs === null
      ? 'Clock sync unavailable — align tracks by waveform (see sync.json).'
      : `Guest started ${primaryGuestMinusHostMs >= 0 ? '+' : ''}${primaryGuestMinusHostMs} ms vs host (±${guests[0]?.rttMs ?? '?'} ms RTT). See sync.json.`;

  return {
    guestMinusHostMs: primaryGuestMinusHostMs,
    summary,
    json: JSON.stringify(report, null, 2),
    chapters: buildChapters(markers),
    data: {
      files: filesRecord,
      fileList,
      audioMasters: audioMastersRecord,
      screenFiles,
      ...(screenSegments.length > 0 ? { screenSegments } : {}),
      alignment: alignCommands.length > 0 ? [alignment, ALIGNED_HINT].filter(Boolean).join('\n') : alignment,
      backupNote,
      integrity: overallIntegrity,
      warnings,
      lost: [...noFile, ...(input.missingHostCamera ? [HOST_MISSING_TEXT] : [])],
      markers: report.markers,
      commands,
      ...(guests.length > 0 ? { guests: guestReports } : {}),
    },
  };
}
