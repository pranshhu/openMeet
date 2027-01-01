import {
  CHUNK_TIMESLICE_MS,
  RECORDING_MIME,
  RECORDING_AUDIO_BPS,
  ROOM_SLUG_PATTERN,
} from '@openmeet/protocol';
import { PcmRecorder, isPcmCaptureSupported, type FrameSource } from './pcm-recorder';
import type { OnWarn } from './problem';
import { cameraVideoBps } from './quality';
import { BACKUP_STOP_TIMEOUT_MS, mimeForStream, RECORDER_STOP_TIMEOUT_MS } from './recorder';
import { afterRunningTime } from './running-time';
import { resizeWavHeader, WAV_HEAD_MAX_BYTES } from './wav';

type MrFactory = (stream: MediaStream, opts: MediaRecorderOptions) => MediaRecorder;

// Minimal structural shapes for the OPFS APIs we touch, so we don't depend on
// the full DOM lib declaring them (and so tests can inject fakes).
interface OpfsWritable {
  write(data: Blob | BufferSource): Promise<void>;
  close(): Promise<void>;
}
export interface OpfsFileHandle {
  createWritable(opts?: { keepExistingData?: boolean }): Promise<OpfsWritable>;
  getFile(): Promise<File>;
  name?: string;
  kind?: string;
}
export interface OpfsDir {
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<OpfsFileHandle>;
  getDirectoryHandle?(name: string, opts?: { create?: boolean }): Promise<OpfsDir>;
  removeEntry?(name: string, opts?: { recursive?: boolean }): Promise<void>;
  values?(): AsyncIterable<OpfsFileHandle | OpfsDir>;
  name?: string;
  kind?: string;
}
export type OpfsRootGetter = () => Promise<OpfsDir>;

export const BACKUP_PREFIX = 'openmeet-backup';

// Empty file dropped into a backup's directory once its take finalized
// normally: the complete file is then on the host's disk, and the backup is a
// spare for FINALIZED_KEEP_MS. A crash never writes it, so crash backups are
// never cleared.
const FINALIZED_MARK = 'finalized';

/** How long after its take began a finalized backup is kept: seven days. */
const FINALIZED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

// Empty file dropped into the backup of a start that was undone: there is no
// take, so the next lobby deletes it if it could not be removed right away.
const UNDONE_MARK = 'undone';

// Empty file dropped into a guest's backup once the host has all of it. It only
// words the lobby's list: nothing is deleted because of it.
const DELIVERED_MARK = 'delivered';

// How long a recorder waits for the browser's storage to open. Storage that has
// not answered by then is treated as refused: a stop must not wait on it.
const OPEN_LIMIT_MS = 5_000;

const MEMORY_ONLY_WARNING = 'Local storage is unavailable — backup lives in memory only.';

const BACKUP_NAME_RE = new RegExp(`^openmeet-backup-(solo-)?(audio-|screen-)?(\\d{13})-(${ROOM_SLUG_PATTERN})\\.(mp4|wav)$`);

/** The room a backup was recorded in, or null for older backups that don't say. */
export function backupRoom(name: string): string | null {
  return /^openmeet-backup-(?:host-|solo-)?(?:audio-|screen-)?\d+-(.+)\.[^.]+$/.exec(name)?.[1] ?? null;
}

/** Whether a backup is a screen share backup. */
export function isScreenBackup(name: string): boolean {
  return /^openmeet-backup-(?:host-)?screen/.test(name);
}

export interface BackupName {
  kind: 'camera' | 'audio' | 'screen';
  /** When the backup's recorder started, on the clock of the device that made it. */
  startedMs: number;
  room: string;
  ext: 'mp4' | 'wav';
  /** Present only when true: a take its guest recorded alone, outside any call. */
  solo?: true;
}

/**
 * The parts of a backup's file name, or null for anything else: a host's
 * camera or WAV backup, an older name with no room, a name this app never
 * wrote.
 */
export function parseBackupName(name: string): BackupName | null {
  const m = BACKUP_NAME_RE.exec(name);
  if (!m) return null;
  const solo = m[1] !== undefined;
  const prefix = m[2];
  const startedMs = Number(m[3]);
  const room = m[4]!;
  const ext = m[5] as 'mp4' | 'wav';
  const kind: BackupName['kind'] = prefix === 'audio-' ? 'audio' : prefix === 'screen-' ? 'screen' : 'camera';
  // A take recorded alone has no screen share.
  if (solo && kind === 'screen') return null;
  if (kind === 'audio' && ext !== 'wav') return null;
  if ((kind === 'camera' || kind === 'screen') && ext !== 'mp4') return null;
  return { kind, startedMs, room, ext, ...(solo ? { solo: true as const } : {}) };
}

function chunkFileName(idx: number): string {
  return `${String(idx).padStart(6, '0')}.part`;
}

let lastBackupTimestamp = 0;

function getUniqueBackupDirName(prefix: string): string {
  let now = Date.now();
  if (now <= lastBackupTimestamp) {
    now = lastBackupTimestamp + 1;
  }
  lastBackupTimestamp = now;
  return `${prefix}-${now}`;
}

export async function getDirEntries(dir: OpfsDir): Promise<Array<OpfsFileHandle | OpfsDir>> {
  const entries: Array<OpfsFileHandle | OpfsDir> = [];
  const iterable = typeof dir.values === 'function'
    ? dir.values()
    : typeof (dir as unknown as AsyncIterable<OpfsFileHandle | OpfsDir>)[Symbol.asyncIterator] === 'function'
      ? (dir as unknown as AsyncIterable<OpfsFileHandle | OpfsDir>)
      : null;

  if (!iterable) return [];

  for await (const entry of iterable) {
    if (Array.isArray(entry)) {
      const [name, handle] = entry;
      if (handle) {
        if (!handle.name) (handle as { name?: string }).name = name;
        entries.push(handle as OpfsFileHandle | OpfsDir);
      }
    } else if (entry) {
      entries.push(entry as OpfsFileHandle | OpfsDir);
    }
  }
  return entries;
}

export function isDirectoryHandle(handle: OpfsFileHandle | OpfsDir): handle is OpfsDir {
  if (handle.kind === 'directory') return true;
  if (handle.kind === 'file') return false;
  return typeof (handle as OpfsDir).getDirectoryHandle === 'function' ||
    (typeof (handle as OpfsDir).getFileHandle === 'function' && typeof (handle as OpfsFileHandle).createWritable !== 'function');
}

async function patchWavHeader(parts: Blob[]): Promise<BlobPart[] | null> {
  if (parts.length === 0 || !parts[0]) return null;
  try {
    const head = await parts[0].slice(0, WAV_HEAD_MAX_BYTES).arrayBuffer();
    const resized = resizeWavHeader(head, parts.reduce((sum, part) => sum + part.size, 0));
    if (!resized) return null;
    return [resized, parts[0].slice(resized.byteLength), ...parts.slice(1)];
  } catch {
    return null;
  }
}

export async function assembleBackupFromDir(
  dir: OpfsDir,
  dirName: string,
  preferredExt?: string,
  preferredType?: string,
): Promise<File | null> {
  let entries: Array<OpfsFileHandle | OpfsDir>;
  try {
    entries = await getDirEntries(dir);
  } catch {
    return null;
  }

  const chunkEntries: Array<{ idx: number; handle: OpfsFileHandle }> = [];

  for (const entry of entries) {
    if (isDirectoryHandle(entry)) continue;
    const name = entry.name;
    if (name && /^\d+\.part$/.test(name)) {
      const idx = parseInt(name.slice(0, -5), 10);
      chunkEntries.push({ idx, handle: entry as OpfsFileHandle });
    }
  }

  if (chunkEntries.length === 0) return null;

  chunkEntries.sort((a, b) => a.idx - b.idx);

  const chunkFiles: File[] = [];
  let newestLastModified = 0;

  for (const item of chunkEntries) {
    try {
      const file = await item.handle.getFile();
      if (file && file.size > 0) {
        chunkFiles.push(file);
        if (file.lastModified > newestLastModified) {
          newestLastModified = file.lastModified;
        }
      }
    } catch {
      // Skip unreadable chunk file
    }
  }

  if (chunkFiles.length === 0) return null;

  const patched = await patchWavHeader(chunkFiles);
  if (patched) {
    return new File(patched, `${dirName}.wav`, {
      type: 'audio/wav',
      lastModified: newestLastModified || Date.now(),
    });
  }

  const ext = preferredExt ?? 'mp4';
  const type = preferredType ?? RECORDING_MIME;
  try {
    return new File(chunkFiles, `${dirName}.${ext}`, {
      type,
      lastModified: newestLastModified || Date.now(),
    });
  } catch {
    return null;
  }
}

/** Seven days have passed since the take of this backup began. False for a name that says no time. */
function isPastKeeping(dirName: string): boolean {
  return Date.now() - Number(/-(\d{13})(?=-|$)/.exec(dirName)?.[1]) > FINALIZED_KEEP_MS;
}

/**
 * Non-empty leftover backups in OPFS, newest first. [] when OPFS is absent.
 * Deleted here instead of listed: backups of takes that finalized normally,
 * seven days after the take began, and backups of starts that were undone.
 */
export async function findBackups(root?: OpfsRootGetter): Promise<File[]> {
  const getRoot = root ?? defaultOpfsRoot();
  if (!getRoot) return [];
  let rootDir: OpfsDir;
  try {
    rootDir = await getRoot();
  } catch {
    return [];
  }

  const files: File[] = [];
  try {
    const entries = await getDirEntries(rootDir);

    for (const entry of entries) {
      if (!isDirectoryHandle(entry)) continue;

      const dirName = entry.name;
      if (!dirName || !dirName.startsWith(BACKUP_PREFIX)) continue;

      const marked = (mark: string) => entry.getFileHandle(mark).then(() => true, () => false);
      if ((await marked(UNDONE_MARK)) || (isPastKeeping(dirName) && (await marked(FINALIZED_MARK)))) {
        await rootDir.removeEntry?.(dirName, { recursive: true }).catch(() => {});
        continue;
      }

      try {
        const file = await assembleBackupFromDir(entry, dirName);
        if (file && file.size > 0) {
          files.push(file);
        }
      } catch {
        // Skip unreadable backup directories
      }
    }
  } catch {
    return [];
  }

  files.sort((a, b) => b.lastModified - a.lastModified);
  return files;
}

/** Look for a mark of a backup, or put it there. The directory is never created: a copy deleted a moment ago stays deleted. */
async function backupMark(mark: string, name: string, root: OpfsRootGetter | undefined, create: boolean): Promise<boolean> {
  const dirName = name.replace(/\.[^.]+$/, '');
  const getRoot = root ?? defaultOpfsRoot();
  if (!getRoot || !dirName.startsWith(BACKUP_PREFIX)) return false;
  try {
    const dir = await (await getRoot()).getDirectoryHandle?.(dirName, { create: false });
    if (!dir) return false;
    await dir.getFileHandle(mark, { create });
    return true;
  } catch {
    return false;
  }
}

/** Note that the host has all of this backup, given by its file or directory name. Never rejects. */
export async function markDelivered(name: string, root?: OpfsRootGetter): Promise<void> {
  await backupMark(DELIVERED_MARK, name, root, true);
}

/** Whether the host is known to have all of this backup. False whenever that cannot be read. */
export function isDelivered(name: string, root?: OpfsRootGetter): Promise<boolean> {
  return backupMark(DELIVERED_MARK, name, root, false);
}

/** Whether this backup's take finalized normally, so that openMeet deletes it after seven days. False whenever that cannot be read. */
export function isFinalized(name: string, root?: OpfsRootGetter): Promise<boolean> {
  return backupMark(FINALIZED_MARK, name, root, false);
}

/** Remove one backup by name. Resolves only when it is gone: a missing one is, a storage that cannot be asked is not. */
export async function deleteBackup(name: string, root?: OpfsRootGetter): Promise<void> {
  const dir = await (root ?? defaultOpfsRoot())?.().catch(() => null);
  if (typeof dir?.removeEntry !== 'function') throw new Error('Storage is unavailable');

  const dirName = name.replace(/\.[^.]+$/, '');
  try {
    await dir.removeEntry(dirName, { recursive: true });
    return;
  } catch (err) {
    if ((err as { name?: string })?.name === 'NotFoundError') {
      if (dirName !== name) {
        try {
          await dir.removeEntry(name, { recursive: true });
          return;
        } catch (innerErr) {
          if ((innerErr as { name?: string })?.name === 'NotFoundError') {
            return;
          }
          throw innerErr;
        }
      }
      return;
    }
    throw err;
  }
}

export interface BackupRecorderOpts {
  stream?: MediaStream;
  mrFactory?: MrFactory;
  mimeType?: string;
  audioBitsPerSecond?: number;
  // Injectable for tests; defaults to navigator.storage.getDirectory (OPFS).
  opfsRoot?: OpfsRootGetter;
  fileName?: string;
  /** Room slug, carried in the backup's name so the lobby can say where it came from. */
  room?: string;
  onWarn?: OnWarn;
  frameSource?: FrameSource;
  onError?: (err: unknown) => void;
}

export function defaultOpfsRoot(): OpfsRootGetter | null {
  const storage = (globalThis.navigator as { storage?: { getDirectory?: () => Promise<OpfsDir> } })
    ?.storage;
  return storage?.getDirectory ? () => storage.getDirectory!() : null;
}

/**
 * Safety net: writes committed per-chunk files (NNNNNN.part) into an OPFS directory
 * (<BACKUP_PREFIX>-<Date.now()>), ensuring chunks survive tab crashes. Falls back
 * to the in-RAM path when OPFS is unavailable (older engines / test env).
 *
 * Each recording gets its own directory. A take that finalized normally is
 * marked (markFinalized) and cleared by the first lobby opened seven days after
 * it began; anything else stays until Lobby Delete.
 */
export class BackupRecorder {
  private readonly opts: BackupRecorderOpts;
  private mr: MediaRecorder | null = null;
  private pcm: PcmRecorder | null = null;
  private parts: Blob[] = []; // RAM fallback sink
  private backupDir: OpfsDir | null = null;
  private backupDirName: string | null = null;
  private chunkIndex = 0;
  private openPromise: Promise<void> | null = null;
  private writeTail: Promise<void> = Promise.resolve();
  private opfsOk = false;
  private opfsWrote = false;
  private openGivenUp = false;
  private warnedStorageFailure = false;
  private stoppedResult: Blob | null | undefined = undefined;
  private stopPromise: Promise<Blob | null> | null = null;
  private resolveFlush?: () => void;
  private readonly flushDone = new Promise<void>((r) => {
    this.resolveFlush = r;
  });

  constructor(opts: BackupRecorderOpts) {
    this.opts = opts;
  }

  /** The OPFS directory this backup writes its parts into, or null before the open finished or when storage was unusable. */
  get dirName(): string | null {
    return this.backupDirName;
  }

  /** Whether any chunk reached the disk: false for a backup whose directory opened and took none. */
  get wroteToDisk(): boolean {
    return this.opfsWrote;
  }

  /** Whether the whole backup is on the disk: a chunk reached it and none stayed in memory (false after storage filled part way). */
  get wholeOnDisk(): boolean {
    return this.opfsWrote && this.parts.length === 0;
  }

  /** Resolves when the storage probe finished, whether or not storage was usable. */
  whenOpen(): Promise<void> {
    return (this.openPromise ?? Promise.resolve()).catch(() => {});
  }

  /** Resolves once the recorder has flushed or RECORDER_STOP_TIMEOUT_MS elapsed; stop() waits longer for the last piece, up to BACKUP_STOP_TIMEOUT_MS. */
  whenFlushed(): Promise<void> {
    return this.flushDone;
  }

  isWav(): boolean {
    return (this.opts.mimeType ?? '').includes('wav');
  }

  writeChunk(chunk: Blob | ArrayBuffer): void {
    if (chunk instanceof Blob && chunk.size === 0) return;
    if (chunk instanceof ArrayBuffer && chunk.byteLength === 0) return;
    this.writeTail = this.writeTail.then(() => this.consume(chunk));
  }

  start(): void {
    if (typeof navigator !== 'undefined') {
      void (navigator as { storage?: { persist?: () => Promise<boolean> } }).storage?.persist?.();
    }
    this.openPromise = this.openWithinLimit();

    if (this.isWav()) {
      if (this.opts.stream && (isPcmCaptureSupported() || this.opts.frameSource) && this.opts.stream.getAudioTracks().length > 0) {
        let seenFirst = false;
        this.pcm = new PcmRecorder({
          stream: this.opts.stream,
          onChunk: (c) => {
            if (c.header.offset === 0) {
              if (seenFirst) return;
              seenFirst = true;
            }
            this.writeChunk(c.payload);
          },
          ...(this.opts.frameSource ? { frameSource: this.opts.frameSource } : {}),
          ...(this.opts.onError ? { onError: this.opts.onError } : {}),
        });
        this.pcm.start();
      }
      return;
    }

    if (!this.opts.stream) return;
    const factory = this.opts.mrFactory ?? ((s, o) => new MediaRecorder(s, o));
    const hasVideo = this.opts.stream.getVideoTracks?.().length !== 0;
    const mrOpts: MediaRecorderOptions & { videoKeyFrameIntervalDuration?: number } = {
      mimeType: mimeForStream(this.opts.stream, this.opts.mimeType ?? RECORDING_MIME),
      // Sized like the file this backs up: the preset for the camera's real
      // resolution, at the level joined with. A backup at another bitrate is not
      // a stand-in for the take, and the lobby's storage estimate assumes the
      // two match.
      videoBitsPerSecond: cameraVideoBps(this.opts.stream.getVideoTracks?.()[0]),
      audioBitsPerSecond: this.opts.audioBitsPerSecond ?? RECORDING_AUDIO_BPS,
      // Chrome hands over MP4 video only in whole groups between key frames, so a crash loses the open group.
      ...(hasVideo ? { videoKeyFrameIntervalDuration: CHUNK_TIMESLICE_MS } : {}),
    };
    const mr = factory(this.opts.stream, mrOpts);
    this.mr = mr;
    mr.ondataavailable = (ev: BlobEvent) => {
      if (!ev.data || ev.data.size === 0) return;
      this.writeChunk(ev.data);
    };
    mr.start(hasVideo ? CHUNK_TIMESLICE_MS / 2 : CHUNK_TIMESLICE_MS);
  }

  /**
   * The finished backup, or **null** when there isn't a usable one.
   *
   * Built from the committed chunk Files in index order by reference.
   * Returns null if no chunk was committed.
   */
  async stop(): Promise<Blob | null> {
    if (this.stoppedResult !== undefined) {
      return this.stoppedResult;
    }
    if (this.stopPromise) {
      return this.stopPromise;
    }
    this.stopPromise = (async () => {
      const cancel = afterRunningTime(RECORDER_STOP_TIMEOUT_MS, () => this.resolveFlush?.());
      try {
        const mr = this.mr;
        if (mr && mr.state !== 'inactive') {
          let cancelWait = () => {};
          await new Promise<void>((resolve) => {
            mr.onstop = () => resolve();
            mr.stop();
            cancelWait = afterRunningTime(BACKUP_STOP_TIMEOUT_MS, resolve);
          });
          cancelWait();
        }
        if (this.pcm) {
          await this.pcm.stopAndFlush();
        }
      } finally {
        cancel();
        this.resolveFlush?.();
      }
      // The final ondataavailable fires before onstop; awaiting writeTail captures it.
      await this.openPromise?.catch(() => {});
      await this.writeTail.catch(() => {});

      let onDiskFile: File | null = null;
      if (this.backupDir && this.backupDirName) {
        onDiskFile = await assembleBackupFromDir(this.backupDir, this.backupDirName, this.ext(), this.opts.mimeType ?? RECORDING_MIME);
      }

      // Whether any bytes ever reached OPFS. If they did, the RAM `parts` array can
      // only ever hold POST-failure fragments — an MP4 with no init segment, which
      // no player opens. It must never be handed over as if it were the backup.
      if (this.opfsWrote && !onDiskFile) {
        this.stoppedResult = null;
        return null;
      }

      const allParts: Blob[] = onDiskFile ? [onDiskFile, ...this.parts] : this.parts;
      if (allParts.length === 0) {
        this.stoppedResult = null;
        return null;
      }

      const patched = await patchWavHeader(allParts);
      let result: Blob;
      if (patched) {
        result = onDiskFile
          ? new File(patched, onDiskFile.name, { type: 'audio/wav', lastModified: onDiskFile.lastModified })
          : this.inMemory(patched, 'audio/wav');
      } else {
        result = onDiskFile
          ? (this.parts.length > 0 ? new File([onDiskFile, ...this.parts], onDiskFile.name, { type: onDiskFile.type, lastModified: Date.now() }) : onDiskFile)
          : this.inMemory(this.parts, this.opts.mimeType ?? RECORDING_MIME);
      }

      this.stoppedResult = result;
      return result;
    })();
    return this.stopPromise;
  }

  /**
   * Mark the backup as a spare, so a lobby deletes it seven days after the take
   * began. Call ONLY when the take's file is known to be complete: the backup
   * may otherwise be the only whole copy.
   */
  async markFinalized(): Promise<void> {
    await this.backupDir?.getFileHandle(FINALIZED_MARK, { create: true }).catch(() => {});
  }

  /** Mark the backup of a start that was undone, so the next lobby deletes it. Call ONLY when there is no take. */
  async markUndone(): Promise<void> {
    await this.backupDir?.getFileHandle(UNDONE_MARK, { create: true }).catch(() => {});
  }

  /** Resolves when storage has opened or been refused, or when it has not answered within the limit. */
  private openWithinLimit(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.openGivenUp = true;
        this.opts.onWarn?.(MEMORY_ONLY_WARNING, 'no-crash-copy');
        resolve();
      }, OPEN_LIMIT_MS);
      void this.tryOpenOpfs().then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async tryOpenOpfs(): Promise<void> {
    const getRoot = this.opts.opfsRoot ?? defaultOpfsRoot();
    if (!getRoot) {
      this.opfsOk = false;
      this.backupDir = null;
      this.backupDirName = null;
      this.opts.onWarn?.(MEMORY_ONLY_WARNING, 'no-crash-copy');
      return;
    }
    try {
      const root = await getRoot();
      if (typeof root.getDirectoryHandle !== 'function') {
        throw new Error('getDirectoryHandle is not a function');
      }
      const prefix = this.opts.fileName
        ? this.opts.fileName.replace(/\.(mp4|webm|wav)$/, '')
        : (this.isWav() ? `${BACKUP_PREFIX}-audio` : BACKUP_PREFIX);
      const dirName = getUniqueBackupDirName(prefix) + (this.opts.room ? `-${this.opts.room}` : '');
      const dir = await root.getDirectoryHandle(dirName, { create: true });

      // Probe createWritable up front (detect Safari 15.2-25 where OPFS exists but createWritable is missing)
      const probe = await dir.getFileHandle('.probe', { create: true });
      if (typeof probe.createWritable !== 'function') {
        await dir.removeEntry?.('.probe').catch(() => {});
        await root.removeEntry?.(dirName, { recursive: true }).catch(() => {});
        throw new Error('createWritable is not supported');
      }
      await dir.removeEntry?.('.probe').catch(() => {});

      // The answer came after the recorder gave up: no backup is kept in this directory.
      if (this.openGivenUp) {
        await root.removeEntry?.(dirName, { recursive: true }).catch(() => {});
        return;
      }
      this.backupDir = dir;
      this.backupDirName = dirName;
      this.opfsOk = true;
    } catch {
      if (this.openGivenUp) return;
      this.opfsOk = false;
      this.backupDir = null;
      this.backupDirName = null;
      this.opts.onWarn?.(MEMORY_ONLY_WARNING, 'no-crash-copy');
    }
  }

  private async consume(chunk: Blob | ArrayBuffer): Promise<void> {
    await this.openPromise?.catch(() => {});
    if (this.opfsOk && this.backupDir) {
      const chunkName = chunkFileName(this.chunkIndex);
      const writeOnce = async () => {
        const fileHandle = await this.backupDir!.getFileHandle(chunkName, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(chunk);
        await writable.close();
      };
      try {
        await writeOnce();
        this.opfsWrote = true;
        this.chunkIndex++;
        return;
      } catch {
        // Retry once on storage write failure
        try {
          await writeOnce();
          this.opfsWrote = true;
          this.chunkIndex++;
          return;
        } catch {
          this.opfsOk = false;
          if (!this.warnedStorageFailure) {
            this.warnedStorageFailure = true;
            this.opts.onWarn?.('Storage write failed — backup is continuing in memory only.', 'no-crash-copy');
          }
        }
      }
    }

    const blob = chunk instanceof Blob ? chunk : new Blob([chunk]);
    this.parts.push(blob);
  }

  /**
   * The copy held in memory. A backup whose directory opened has a name, also
   * when none of its chunks could be written there, and is handed over under
   * it, so it can still be returned to the host. One with no directory has none.
   */
  private inMemory(parts: BlobPart[], type: string): Blob {
    return this.backupDirName
      ? new File(parts, `${this.backupDirName}.${this.ext()}`, { type })
      : new Blob(parts, { type });
  }

  private ext(): string {
    if (this.isWav()) return 'wav';
    return (this.opts.mimeType ?? RECORDING_MIME).includes('mp4') ? 'mp4' : 'webm';
  }
}
