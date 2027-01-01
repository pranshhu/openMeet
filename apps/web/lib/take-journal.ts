import { ROOM_SLUG_PATTERN, type Role } from '@openmeet/protocol';
import {
  defaultOpfsRoot,
  getDirEntries,
  isDirectoryHandle,
  type OpfsDir,
  type OpfsFileHandle,
  type OpfsRootGetter,
} from './backup-recorder';
import { StreamingSha256, type Sha256State } from './sha256';
import { isTakeLockHeld } from './take-lock';

/** One recorded file the journal holds parts for. Names, not bytes, so take.json stays small. */
export interface JournalFileNote {
  /** The file's name in the recording folder; also its directory's name in the journal. */
  file: string;
  kind: 'camera' | 'wav' | 'screen';
  /** Channel-label key for a guest file (stable across a reconnect); absent for the host's own files. */
  key?: string;
  /** Guest slot, 0-based; absent for the host's own files. */
  slot?: number;
  /** Screen stretch number; absent for a camera or WAV file. */
  segment?: number;
  /** The guest's display name when the file opened; absent for the host's own files. */
  who?: string;
  guestStartHostMs?: number | null;
  rttMs?: number | null;
  /** When the host accepted the estimate behind `guestStartHostMs`, on the host clock. */
  clockAtMs?: number;
  /** Screen stretch start on the host clock; absent for camera and WAV files. */
  startedAtMs?: number | null;
  /** The hash state of everything committed so far, and the wire index it was committed at. */
  sha256State?: { nextIdx: number; words: number[]; remainder: number[]; length: number };
  /** Set when a resume could not put all of this file's parts into the folder; Save to folder then writes the parts over the longer folder file. */
  short?: true;
}

/** What a take cannot read back from its parts: which take it is, and what each file is. */
export interface TakeNotes {
  room: string;
  recordingId: string;
  take: number;
  /** The host's recording start on the host clock; every offset in a report is relative to it. */
  hostStartMs: number;
  files: JournalFileNote[];
  /** This browser's own BackupRecorder directories, one entry per file they hold; `offsetMs` is the start of a shared screen, or of a part recorded after a resume, from `hostStartMs`. */
  backups: { dir: string; file: string; kind: 'camera' | 'wav' | 'screen'; audioOnly?: true; offsetMs?: number }[];
  markers: { atMs: number; label: string; from: Role; name?: string }[];
  /** `RecordingHandles.shareLost`, for the report of a take that goes on, or is saved, after another reload. */
  shareLost?: string[];
}

export interface TakeJournalInit {
  room: string;
  recordingId: string;
  take: number;
  hostStartMs: number;
}

/** One file's parts in a journal, and the position they prove. */
export interface JournalFile {
  /** Memory only: no I/O, no copy. Bytes that do not continue the previous run start a new run. */
  append(offset: number, data: ArrayBuffer): void;
  /** Close the runs appended before this call, one closed part per run, in order; a call waits behind a part already being written, so it resolves only once its own bytes are on disk (or the journal gave up). Never rejects. */
  commit(nextIdx: number, hashState?: Sha256State): Promise<void>;
  /** What the parts on disk prove. Null when nothing usable is committed. `cut` is true when parts were left behind a gap or unreadable part. */
  position(): Promise<{ nextIdx: number; end: number; cut?: true } | null>;
  /** The committed parts of this file, in seq order: where each one's bytes go and how long it is. */
  parts(): Promise<{ offset: number; size: number }[]>;
  /** A commit failed twice on this file, or anywhere in its journal, so this file takes no more bytes. */
  readonly dead: boolean;
}

export interface TakeJournal {
  /** The directory's name in browser storage, e.g. `openmeet-take-1759824000000-abc-defg-hij`. */
  readonly dirName: string;
  /** The storage root this journal lives in. */
  readonly root: OpfsDir;
  readonly notes: TakeNotes;
  /** False when an on-disk take.json existed but could not be read. */
  readonly notesOk: boolean;
  /** Bytes in every part of this journal, including parts written by an earlier session. */
  readonly bytes: number;
  /** The browser refused to read a part, a directory or take.json when this journal was opened: `bytes` or `notes` can miss something, so the copy must not be removed as saved. */
  readonly unread: boolean;
  /** A commit failed twice: no file of this journal takes another byte. The failure may have happened in this session or in the one that wrote the journal. */
  readonly dead: boolean;
  /** The take ended with a short guest file; kept only for Save to folder, never offered for Resume. */
  readonly ended: boolean;
  /** Change the notes; the next commit of any file, `flushNotes` or `markEnded` writes them to take.json. */
  note(change: (n: TakeNotes) => void): void;
  /** The journal file for a folder file name. A name that is not a plain file name gets a dead no-op: `dead` true, `position()` null, `parts()` empty, `commit()` resolves without writing. */
  file(name: string): JournalFile;
  /** The name of every file directory this journal holds on disk, noted or not. [] when the directory cannot be read. Never rejects. */
  fileNames(): Promise<string[]>;
  /** Write every committed part of `name`, in order, at its own offset. Resolves with the file's end offset; a part it cannot read ends the walk. Never rejects. */
  replay(name: string, into: { write(position: number, data: Blob): Promise<void> }): Promise<number>;
  /** Write the notes that are not on disk yet: a take with no guest has no commit that does. False when this write failed. Never rejects. */
  flushNotes(): Promise<boolean>;
  /** Flush notes and mark the take ended without deleting the copy. Never rejects. */
  markEnded(): Promise<void>;
  /** Mark finished and remove the journal, trying for up to 20 s while the browser holds the directory. Never rejects. */
  finish(): Promise<void>;
}

const TAKE_PREFIX = 'openmeet-take';
const NOTES_FILE = 'take.json';
const ROOM_RE = new RegExp(`^${ROOM_SLUG_PATTERN}$`);
const PART_RE = /^(\d{6})-(\d+)-(\d+)\.part$/;
const FINISHED_MARK = 'finished';
// Left when a resumed take saved with a short guest file, so the lobby keeps
// the copy for Save to folder while Resume ignores it.
const ENDED_MARK = 'ended';
// Left when a part failed twice, so the next session knows the take went on
// without its crash copy.
const DEAD_MARK = 'dead';
// Anchored and exactly thirteen digits, like parseBackupName: the listing
// parses the number back out of the name, so a leading zero or an unsafe
// integer would not round-trip.
const TAKE_DIR_RE = new RegExp(`^openmeet-take-(\\d{13})-(${ROOM_SLUG_PATTERN})$`);
// The directory names tryOpenOpfs writes, with and without its optional parts.
const BACKUP_DIR_RE = new RegExp(
  `^openmeet-backup-(?:host-)?(?:audio-|screen-)?\\d{13}(?:-${ROOM_SLUG_PATTERN})?$`
);
const KEY_RE = /^[A-Za-z0-9-]{0,64}$/;
// The take's id becomes part of file names in the recording folder.
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const MAX_NOTES_TEXT = 200;
/** A sentence of `shareLost`, with a name in it. */
const MAX_LOST_TEXT = 500;
// Room for every shared screen of a long take: one note that is dropped is a file that no save brings back.
const MAX_BACKUPS = 256;
// Removal retries for up to 20 s while the browser holds the directory.
const FINISH_MAX_RETRIES = 80;
const FINISH_RETRY_DELAY_MS = 250;

/** A file's name in the recording folder, and so its directory's name in the journal: no separators, no leading dot, one known recording extension. */
export function isJournalFileName(name: string): boolean {
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*\.(mp4|wav|webm|m4a)$/u.test(name);
}

/** More non-contiguous appends than this in one commit are dropped: a sender must not decide how many files the host creates. */
export const MAX_RUNS_PER_COMMIT = 8;

type TakeDir = OpfsDir & {
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<OpfsDir>;
};

interface Run {
  offset: number;
  size: number;
  buffers: ArrayBuffer[];
}

interface PartRef {
  offset: number;
  nextIdx: number;
  size: number;
  handle: OpfsFileHandle;
}

/** Shared by every file of one journal, so one double failure stops them all. */
interface JournalState {
  dead: boolean;
  ended: boolean;
  /** The take ended cleanly and no more parts go in; the directory can still be there while the browser refuses to delete it. A write that fails is not storage refusing a live take. */
  finished: boolean;
  bytes: number;
  /** The browser refused to read something in here when it was opened, so `bytes` or the notes can be short of what is there. */
  unread: boolean;
}

function partName(seq: number, offset: number, nextIdx: number): string {
  return `${String(seq).padStart(6, '0')}-${offset}-${nextIdx}.part`;
}

function endOf(parts: PartRef[]): number {
  let end = 0;
  for (const part of parts) {
    if (part.offset + part.size > end) end = part.offset + part.size;
  }
  return end;
}

class JournalFileImpl implements JournalFile {
  private runs: Run[] = [];
  private seq: number;
  private inFlight: Promise<void> | null = null;
  // At most one commit waits behind the one in flight; later callers share it.
  private waiting: {
    promise: Promise<void>;
    resolve: () => void;
    nextIdx: number;
    hashState: Sha256State | undefined;
  } | null = null;

  constructor(
    private readonly journal: TakeJournalImpl,
    private readonly name: string,
    seqStart: number,
  ) {
    this.seq = seqStart;
  }

  get dead(): boolean {
    return this.journal.state.dead;
  }

  append(offset: number, data: ArrayBuffer): void {
    if (this.dead || this.journal.state.finished) return;
    if (!(data instanceof ArrayBuffer) || data.byteLength === 0) return;
    if (!Number.isSafeInteger(offset) || offset < 0) return;
    const last = this.runs[this.runs.length - 1];
    if (last && offset === last.offset + last.size) {
      last.buffers.push(data);
      last.size += data.byteLength;
      return;
    }
    if (this.runs.length >= MAX_RUNS_PER_COMMIT) return;
    this.runs.push({ offset, size: data.byteLength, buffers: [data] });
  }

  commit(nextIdx: number, hashState?: Sha256State): Promise<void> {
    if (this.dead || this.journal.state.finished) return Promise.resolve();
    const idx = Number.isSafeInteger(nextIdx) && nextIdx >= 0 ? nextIdx : 0;
    if (!this.inFlight) {
      const started = this.writeRuns(idx, hashState);
      this.inFlight = started;
      void started.then(() => this.pump());
      return started;
    }
    if (!this.waiting) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      this.waiting = { promise, resolve, nextIdx: idx, hashState };
    } else if (idx > this.waiting.nextIdx) {
      this.waiting.nextIdx = idx;
      this.waiting.hashState = hashState;
    }
    return this.waiting.promise;
  }

  async position(): Promise<{ nextIdx: number; end: number; cut?: true } | null> {
    const read = await this.readParts();
    if (!read || read.parts.length === 0) return null;
    const pos = { nextIdx: read.parts[read.parts.length - 1]!.nextIdx, end: endOf(read.parts) };
    return read.cut ? { ...pos, cut: true } : pos;
  }

  async parts(): Promise<{ offset: number; size: number }[]> {
    const read = await this.readParts();
    return (read?.parts ?? []).map((part) => ({ offset: part.offset, size: part.size }));
  }

  async replayInto(into: { write(position: number, data: Blob): Promise<void> }): Promise<number> {
    const read = await this.readParts();
    let end = 0;
    for (const part of read?.parts ?? []) {
      let blob: Blob;
      try {
        blob = await part.handle.getFile();
      } catch {
        break;
      }
      try {
        await into.write(part.offset, blob);
      } catch {
        break;
      }
      if (part.offset + blob.size > end) end = part.offset + blob.size;
    }
    return end;
  }

  private pump(): void {
    this.inFlight = null;
    const waiting = this.waiting;
    if (!waiting) return;
    this.waiting = null;
    if (this.dead || this.journal.state.finished) {
      this.runs = [];
      waiting.resolve();
      return;
    }
    const started = this.writeRuns(waiting.nextIdx, waiting.hashState);
    this.inFlight = started;
    void started.then(() => {
      waiting.resolve();
      this.pump();
    });
  }

  private async writeRuns(nextIdx: number, hashState?: Sha256State): Promise<void> {
    if (this.dead) return;
    const runs = this.runs;
    this.runs = [];
    for (const run of runs) {
      if (this.journal.state.finished) return;
      const name = partName(this.seq, run.offset, nextIdx);
      if (!(await this.writePart(name, run))) {
        // A journal finished under this commit lost its directory on purpose:
        // that is not storage refusing a take that is still running.
        if (!this.journal.state.finished) {
          this.journal.state.dead = true;
          void this.journal.markDead();
        }
        this.runs = [];
        if (this.waiting) {
          this.waiting.resolve();
          this.waiting = null;
        }
        return;
      }
      this.seq += 1;
      this.journal.state.bytes += run.size;
    }
    // The state is kept beside the index it was committed with: a reader may
    // use it only when that index is the one position() reports.
    const fileNote = this.journal.notes.files.find((f) => f.file === this.name);
    if (hashState && fileNote) {
      this.journal.note(() => {
        fileNote.sha256State = {
          nextIdx,
          words: hashState.words,
          remainder: hashState.remainder,
          length: hashState.length,
        };
      });
    }
    await this.journal.flushNotes();
  }

  private async writePart(name: string, run: Run): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const dir = await this.journal.openFileDir(this.name, true);
        if (!dir) return false;
        const handle = await dir.getFileHandle(name, { create: true });
        const writable = await handle.createWritable();
        await writable.write(new Blob(run.buffers));
        await writable.close();
        return true;
      } catch {
        // A failed step retries once under the same name; a second failure kills the journal.
      }
    }
    return false;
  }

  /** The parts that count, in seq order: the walk stops at the first missing number or unreadable size. */
  private async readParts(): Promise<{ parts: PartRef[]; cut: boolean } | null> {
    const dir = await this.journal.openFileDir(this.name, false);
    if (!dir) return null;
    let entries: Array<OpfsFileHandle | OpfsDir>;
    try {
      entries = await getDirEntries(dir);
    } catch {
      return null;
    }

    const bySeq = new Map<number, { offset: number; nextIdx: number; handle: OpfsFileHandle }>();
    for (const entry of entries) {
      if (isDirectoryHandle(entry) || !entry.name) continue;
      const match = PART_RE.exec(entry.name);
      if (!match) continue;
      const offset = Number(match[2]);
      const nextIdx = Number(match[3]);
      if (!Number.isSafeInteger(offset) || offset < 0) continue;
      if (!Number.isSafeInteger(nextIdx) || nextIdx < 0) continue;
      bySeq.set(Number(match[1]), { offset, nextIdx, handle: entry });
    }

    const counted: PartRef[] = [];
    let seq = 0;
    for (; bySeq.has(seq); seq++) {
      const part = bySeq.get(seq)!;
      let size: number;
      try {
        size = (await part.handle.getFile()).size;
      } catch {
        break;
      }
      if (size > 0) counted.push({ offset: part.offset, nextIdx: part.nextIdx, size, handle: part.handle });
    }
    return { parts: counted, cut: bySeq.size > seq };
  }
}

/** The no-op a refused file name gets: no I/O, no path, no throw. */
const DEAD_FILE: JournalFile = {
  append: () => {},
  commit: () => Promise.resolve(),
  position: () => Promise.resolve(null),
  parts: () => Promise.resolve([]),
  dead: true,
};

class TakeJournalImpl implements TakeJournal {
  readonly state: JournalState;
  private readonly files = new Map<string, JournalFileImpl>();
  /** A note change that is not on disk yet; the next commit or `markEnded` writes it. */
  private notesDirty = false;

  constructor(
    readonly dirName: string,
    readonly root: OpfsDir,
    private readonly dir: TakeDir,
    state: JournalState,
    private readonly seqByName: Map<string, number>,
    readonly notes: TakeNotes,
    readonly notesOk: boolean,
  ) {
    this.state = state;
  }

  get bytes(): number {
    return this.state.bytes;
  }

  get unread(): boolean {
    return this.state.unread;
  }

  get dead(): boolean {
    return this.state.dead;
  }

  get ended(): boolean {
    return this.state.ended;
  }

  note(change: (n: TakeNotes) => void): void {
    change(this.notes);
    this.notesDirty = true;
  }

  /**
   * Write the notes when a commit or `markEnded` calls it. A failed write
   * leaves them dirty for the next call: the parts are the take and the notes
   * are only its label, so a bad label must not kill the journal. False means
   * this call's own write failed; true does not prove the notes are on disk,
   * because an earlier write can still be running.
   */
  async flushNotes(): Promise<boolean> {
    if (this.state.finished || !this.notesDirty) return true;
    this.notesDirty = false;
    try {
      const handle = await this.dir.getFileHandle(NOTES_FILE, { create: true });
      const writable = await handle.createWritable();
      await writable.write(new Blob([JSON.stringify(this.notes)]));
      await writable.close();
      return true;
    } catch {
      this.notesDirty = true;
      return false;
    }
  }

  file(name: string): JournalFile {
    if (!isJournalFileName(name)) return DEAD_FILE;
    const existing = this.files.get(name);
    if (existing) return existing;
    const file = new JournalFileImpl(this, name, this.seqByName.get(name) ?? 0);
    this.files.set(name, file);
    return file;
  }

  async fileNames(): Promise<string[]> {
    try {
      const names: string[] = [];
      for (const entry of await getDirEntries(this.dir)) {
        if (isDirectoryHandle(entry) && entry.name && isJournalFileName(entry.name)) names.push(entry.name);
      }
      return names;
    } catch {
      return [];
    }
  }

  /** Storage that refused a part twice may refuse this too; the journal is dead either way. Never rejects. */
  async markDead(): Promise<void> {
    try {
      await this.dir.getFileHandle(DEAD_MARK, { create: true });
    } catch {
      // Without the mark the next session reads this journal as alive.
    }
  }

  async replay(name: string, into: { write(position: number, data: Blob): Promise<void> }): Promise<number> {
    const file = this.file(name);
    return file instanceof JournalFileImpl ? file.replayInto(into) : 0;
  }

  async markEnded(): Promise<void> {
    this.state.ended = true;
    // A write of its own: one that is still running can fail, and a note that comes in meanwhile is no failure.
    this.notesDirty = true;
    if (!(await this.flushNotes())) return;
    try {
      await this.dir.getFileHandle(ENDED_MARK, { create: true });
    } catch {
      // Without the mark the next session reads this journal as resumable.
    }
  }

  async finish(): Promise<void> {
    this.state.finished = true;
    try {
      await this.dir.getFileHandle(FINISHED_MARK, { create: true });
    } catch {
      // A marker that cannot be written leaves removal as the only cleanup.
    }
    for (let attempt = 0; attempt <= FINISH_MAX_RETRIES; attempt++) {
      const result = await removeFinishedDir(this.root, this.dir, this.dirName);
      if (result !== 'locked' || attempt === FINISH_MAX_RETRIES) return;
      await new Promise<void>((r) => setTimeout(r, FINISH_RETRY_DELAY_MS));
    }
  }

  /** The take directory's subdirectory for one file, created only when a part is written. */
  async openFileDir(name: string, create: boolean): Promise<OpfsDir | null> {
    try {
      return await this.dir.getDirectoryHandle(name, { create });
    } catch {
      return null;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A string the notes may keep, or undefined when it is the wrong type or too long. */
function shortString(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length <= max ? value : undefined;
}

function fileNoteFrom(value: unknown): JournalFileNote | null {
  if (!isRecord(value)) return null;
  if (typeof value.file !== 'string' || !isJournalFileName(value.file)) return null;
  if (value.kind !== 'camera' && value.kind !== 'wav' && value.kind !== 'screen') return null;

  const note: JournalFileNote = { file: value.file, kind: value.kind };
  // What is not usable is dropped, never the entry: one peer's bad value must
  // not cost the take its other files, and there is no bound on how many files
  // a long take opens.
  if (typeof value.key === 'string' && KEY_RE.test(value.key)) note.key = value.key;
  if (typeof value.slot === 'number' && Number.isSafeInteger(value.slot) && value.slot >= 0) note.slot = value.slot;
  if (typeof value.segment === 'number' && Number.isSafeInteger(value.segment) && value.segment >= 1) {
    note.segment = value.segment;
  }
  const who = shortString(value.who, MAX_NOTES_TEXT);
  if (who !== undefined) note.who = who;
  const guestStart = value.guestStartHostMs;
  if (guestStart === null || (typeof guestStart === 'number' && Number.isFinite(guestStart))) {
    note.guestStartHostMs = guestStart;
  }
  const rtt = value.rttMs;
  if (rtt === null || (typeof rtt === 'number' && Number.isFinite(rtt))) note.rttMs = rtt;
  if (typeof value.clockAtMs === 'number' && Number.isFinite(value.clockAtMs)) note.clockAtMs = value.clockAtMs;
  if (typeof value.startedAtMs === 'number' && Number.isFinite(value.startedAtMs)) note.startedAtMs = value.startedAtMs;
  const sha256State = sha256StateFrom(value.sha256State);
  if (sha256State) note.sha256State = sha256State;
  if (value.short === true) note.short = true;
  return note;
}

/**
 * The hash state a note carries, or null when the record is not one. The
 * hasher's own reader decides the shape; a `nextIdx` that is not a position
 * makes it unusable whatever the words are.
 */
function sha256StateFrom(value: unknown): JournalFileNote['sha256State'] | null {
  if (!isRecord(value)) return null;
  if (typeof value.nextIdx !== 'number' || !Number.isSafeInteger(value.nextIdx) || value.nextIdx < 0) return null;
  const hash = StreamingSha256.fromJSON(value);
  return hash ? { nextIdx: value.nextIdx, ...hash.toJSON() } : null;
}

function backupNoteFrom(value: unknown): TakeNotes['backups'][number] | null {
  if (!isRecord(value)) return null;
  if (typeof value.dir !== 'string' || !BACKUP_DIR_RE.test(value.dir)) return null;
  if (typeof value.file !== 'string' || !isJournalFileName(value.file)) return null;
  if (value.kind !== 'camera' && value.kind !== 'wav' && value.kind !== 'screen') return null;
  return {
    dir: value.dir,
    file: value.file,
    kind: value.kind,
    ...(value.audioOnly === true ? { audioOnly: true } : {}),
    ...(typeof value.offsetMs === 'number' && Number.isFinite(value.offsetMs) && value.offsetMs >= 0
      ? { offsetMs: value.offsetMs }
      : {}),
  };
}

function markerFrom(value: unknown): TakeNotes['markers'][number] | null {
  if (!isRecord(value)) return null;
  if (typeof value.atMs !== 'number' || !Number.isFinite(value.atMs)) return null;
  if (value.from !== 'host' && value.from !== 'guest' && value.from !== 'producer') return null;
  const label = shortString(value.label, MAX_NOTES_TEXT);
  if (label === undefined) return null;

  const marker: TakeNotes['markers'][number] = { atMs: value.atMs, label, from: value.from };
  const name = shortString(value.name, MAX_NOTES_TEXT);
  if (name !== undefined) marker.name = name;
  return marker;
}

/** The record a take.json holds, or null when it is not one. Unknown extra keys are ignored, so a record a newer build wrote still reads. */
function notesFrom(value: unknown): TakeNotes | null {
  if (!isRecord(value)) return null;
  const room = shortString(value.room, 64);
  const recordingId =
    typeof value.recordingId === 'string' && ID_RE.test(value.recordingId) ? value.recordingId : undefined;
  if (room === undefined || recordingId === undefined) return null;
  if (typeof value.take !== 'number' || !Number.isSafeInteger(value.take) || value.take < 1) return null;
  if (typeof value.hostStartMs !== 'number' || !Number.isFinite(value.hostStartMs) || value.hostStartMs < 0) return null;
  if (!Array.isArray(value.files) || !Array.isArray(value.backups) || !Array.isArray(value.markers)) return null;

  const files: JournalFileNote[] = [];
  for (const entry of value.files) {
    const note = fileNoteFrom(entry);
    if (note) files.push(note);
  }
  const backups: TakeNotes['backups'] = [];
  for (const entry of value.backups.slice(0, MAX_BACKUPS)) {
    const note = backupNoteFrom(entry);
    if (note) backups.push(note);
  }
  const markers: TakeNotes['markers'] = [];
  for (const entry of value.markers) {
    const marker = markerFrom(entry);
    if (marker) markers.push(marker);
  }
  const shareLost = (Array.isArray(value.shareLost) ? value.shareLost : []).flatMap((t) => shortString(t, MAX_LOST_TEXT) ?? []);
  return {
    room,
    recordingId,
    take: value.take,
    hostStartMs: value.hostStartMs,
    files,
    backups,
    markers,
    ...(shareLost.length > 0 ? { shareLost } : {}),
  };
}

/** A file handle if present, null if missing, or false if refused (marking `state.unread`). */
async function readHandle(dir: TakeDir, name: string, state: JournalState): Promise<OpfsFileHandle | null | false> {
  try {
    return await dir.getFileHandle(name);
  } catch (err) {
    if ((err as { name?: string } | null | undefined)?.name === 'NotFoundError') return null;
    state.unread = true;
    return false;
  }
}

/** The notes a take directory already holds, or the fallback with `ok` false. Never rejects. */
async function adoptNotes(
  dir: TakeDir,
  fallback: TakeNotes,
  state: JournalState,
): Promise<{ notes: TakeNotes; ok: boolean }> {
  const handle = await readHandle(dir, NOTES_FILE, state);
  if (!handle) return { notes: fallback, ok: handle === null };
  let bytes: ArrayBuffer;
  try {
    bytes = await (await handle.getFile()).arrayBuffer();
  } catch {
    state.unread = true;
    return { notes: fallback, ok: false };
  }
  try {
    const record = notesFrom(JSON.parse(new TextDecoder().decode(bytes)));
    return record ? { notes: record, ok: true } : { notes: fallback, ok: false };
  } catch {
    return { notes: fallback, ok: false };
  }
}

/** Null means no usable storage, never a rejection. */
export async function openTakeJournal(
  init: TakeJournalInit,
  root?: OpfsRootGetter,
): Promise<TakeJournal | null> {
  if (typeof navigator !== 'undefined') {
    void (navigator as { storage?: { persist?: () => Promise<boolean> } }).storage?.persist?.();
  }

  // The take directory's name has to stay listable, so anything the listing
  // could not recognise gets no journal at all.
  if (!Number.isFinite(init.hostStartMs) || init.hostStartMs < 0) return null;
  if (typeof init.room !== 'string' || !ROOM_RE.test(init.room)) return null;

  const getRoot = root ?? defaultOpfsRoot();
  if (!getRoot) return null;
  let rootDir: OpfsDir;
  try {
    rootDir = await getRoot();
  } catch {
    return null;
  }
  if (!rootDir || typeof rootDir.getDirectoryHandle !== 'function') return null;

  const dirName = `${TAKE_PREFIX}-${init.hostStartMs}-${init.room}`;
  try {
    const dir = (await rootDir.getDirectoryHandle(dirName, { create: true })) as TakeDir;

    // Probe createWritable up front (detect Safari 15.2-25 where OPFS exists but createWritable is missing)
    const probe = await dir.getFileHandle('.probe', { create: true });
    if (typeof probe.createWritable !== 'function') {
      await dir.removeEntry?.('.probe').catch(() => {});
      await rootDir.removeEntry?.(dirName, { recursive: true }).catch(() => {});
      return null;
    }
    await dir.removeEntry?.('.probe').catch(() => {});

    // A continued journal starts where the last session stopped: its bytes and
    // the next seq of every file directory are read back once, here.
    const state: JournalState = { dead: false, ended: false, finished: false, bytes: 0, unread: false };
    state.dead = Boolean(await readHandle(dir, DEAD_MARK, state));
    state.ended = Boolean(await readHandle(dir, ENDED_MARK, state));
    const seqByName = new Map<string, number>();
    try {
      for (const entry of await getDirEntries(dir)) {
        if (!isDirectoryHandle(entry) || !entry.name) continue;
        let nextSeq = 0;
        for (const part of await getDirEntries(entry)) {
          if (isDirectoryHandle(part) || !part.name) continue;
          const match = PART_RE.exec(part.name);
          if (!match) continue;
          const seq = Number(match[1]);
          if (seq >= nextSeq) nextSeq = seq + 1;
          try {
            state.bytes += (await part.getFile()).size;
          } catch {
            // A part whose size cannot be read contributes nothing and marks the journal unread.
            state.unread = true;
          }
        }
        seqByName.set(entry.name, nextSeq);
      }
    } catch {
      // An unreadable listing leaves an empty journal rather than no journal.
      state.unread = true;
    }

    const fallback: TakeNotes = {
      room: init.room,
      recordingId: init.recordingId,
      take: init.take,
      hostStartMs: init.hostStartMs,
      files: [],
      backups: [],
      markers: [],
    };
    const adopted = await adoptNotes(dir, fallback, state);

    return new TakeJournalImpl(dirName, rootDir, dir, state, seqByName, adopted.notes, adopted.ok);
  } catch {
    return null;
  }
}

/** Whether any file subdirectory of a take directory holds a part. */
async function hasPart(dir: OpfsDir): Promise<boolean> {
  try {
    for (const sub of await getDirEntries(dir)) {
      if (!isDirectoryHandle(sub)) continue;
      for (const part of await getDirEntries(sub)) {
        if (!isDirectoryHandle(part) && part.name && PART_RE.test(part.name)) return true;
      }
    }
  } catch {
    return true; // a directory that cannot be walked may still hold a take
  }
  return false;
}

/** Remove a finished take directory, restoring its mark if removal is refused so Resume never offers it. */
async function removeFinishedDir(
  rootDir: OpfsDir,
  dir: OpfsDir,
  dirName: string,
): Promise<'gone' | 'locked' | 'other'> {
  try {
    await rootDir.removeEntry?.(dirName, { recursive: true });
    return 'gone';
  } catch (err) {
    const name = (err as { name?: string } | null | undefined)?.name;
    if (name === 'NotFoundError') return 'gone';
    try {
      await dir.getFileHandle(FINISHED_MARK, { create: true });
    } catch {
      // Best effort: the next listing tries again.
    }
    return name === 'NoModificationAllowedError' ? 'locked' : 'other';
  }
}

export interface FinishedTakeJournal {
  dirName: string;
  room: string;
  startedMs: number;
  bytes: number;
}

/**
 * Finished take journals that could not be deleted, newest first. Never opens
 * `.probe` (a locked directory can refuse it) and never rejects.
 */
export async function findFinishedTakeJournals(root?: OpfsRootGetter): Promise<FinishedTakeJournal[]> {
  const getRoot = root ?? defaultOpfsRoot();
  if (!getRoot) return [];
  let rootDir: OpfsDir;
  try {
    rootDir = await getRoot();
  } catch {
    return [];
  }

  const found: FinishedTakeJournal[] = [];
  try {
    for (const entry of await getDirEntries(rootDir)) {
      if (!isDirectoryHandle(entry) || !entry.name) continue;
      const match = TAKE_DIR_RE.exec(entry.name);
      if (!match) continue;
      if (!(await entry.getFileHandle(FINISHED_MARK).then(() => true, () => false))) continue;

      if ((await removeFinishedDir(rootDir, entry, entry.name)) === 'gone') continue;

      let bytes = 0;
      try {
        for (const sub of await getDirEntries(entry)) {
          if (!isDirectoryHandle(sub)) continue;
          try {
            for (const part of await getDirEntries(sub)) {
              if (isDirectoryHandle(part) || !part.name || !PART_RE.test(part.name)) continue;
              try {
                bytes += (await part.getFile()).size;
              } catch {}
            }
          } catch {}
        }
      } catch {}
      found.push({ dirName: entry.name, room: match[2]!, startedMs: Number(match[1]), bytes });
    }
  } catch {
    return [];
  }

  found.sort((a, b) => b.startedMs - a.startedMs);
  return found;
}

/**
 * Live take journals in OPFS, newest first. [] when OPFS is absent. A finished
 * journal, and one that holds neither a part nor a usable record, is deleted
 * here instead of listed.
 */
export async function findTakeJournals(root?: OpfsRootGetter): Promise<TakeJournal[]> {
  const getRoot = root ?? defaultOpfsRoot();
  if (!getRoot) return [];
  let rootDir: OpfsDir;
  try {
    rootDir = await getRoot();
  } catch {
    return [];
  }

  const found: { startedMs: number; journal: TakeJournal }[] = [];
  try {
    for (const entry of await getDirEntries(rootDir)) {
      if (!isDirectoryHandle(entry) || !entry.name) continue;
      const match = TAKE_DIR_RE.exec(entry.name);
      if (!match) continue;
      const dirName = entry.name;

      if (await entry.getFileHandle(FINISHED_MARK).then(() => true, () => false)) {
        await removeFinishedDir(rootDir, entry, dirName);
        continue;
      }

      // Reuse the opener so a listed journal is live: its bytes, next seq,
      // file(), replay() and root all come from the same code a new one uses.
      const journal = await openTakeJournal(
        { room: match[2]!, recordingId: '', take: 1, hostStartMs: Number(match[1]) },
        async () => rootDir,
      );
      if (!journal) continue;

      const recordOnDisk = await entry.getFileHandle(NOTES_FILE).then(() => true, () => false);
      if (!journal.unread && !(await hasPart(entry)) && (!recordOnDisk || !journal.notesOk)) {
        // A take's directory holds nothing until its first commit, so while a
        // tab records this room an empty one may be that take's, not a leftover.
        if (!(await isTakeLockHeld(match[2]!))) {
          await rootDir.removeEntry?.(dirName, { recursive: true }).catch(() => {});
        }
        continue;
      }
      found.push({ startedMs: Number(match[1]), journal });
    }
  } catch {
    return [];
  }

  found.sort((a, b) => b.startedMs - a.startedMs);
  return found.map((item) => item.journal);
}

/** Remove one take journal by directory name. A name this app never wrote deletes nothing; errors other than a missing directory reject so the lobby keeps the row. */
export async function deleteTakeJournal(dirName: string, root?: OpfsRootGetter): Promise<void> {
  const getRoot = root ?? defaultOpfsRoot();
  if (!getRoot) return;
  if (!TAKE_DIR_RE.test(dirName)) return;

  const dir = await getRoot();
  if (!dir || typeof dir.removeEntry !== 'function') {
    throw new Error('Browser storage is unavailable');
  }

  const sub = await dir.getDirectoryHandle?.(dirName).catch(() => null);
  const marks: string[] = [];
  for (const mark of [FINISHED_MARK, ENDED_MARK, DEAD_MARK]) {
    if (await sub?.getFileHandle(mark).then(() => true, () => false)) marks.push(mark);
  }

  try {
    await dir.removeEntry(dirName, { recursive: true });
  } catch (err) {
    if ((err as { name?: string } | null | undefined)?.name === 'NotFoundError') return;
    for (const mark of marks) await sub?.getFileHandle(mark, { create: true }).catch(() => {});
    throw err;
  }
}
