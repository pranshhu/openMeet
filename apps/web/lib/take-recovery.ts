import { FileWriter, type FsDirectoryHandle } from './fs-writer';
import { assembleBackupFromDir } from './backup-recorder';
import { resizeWavHeader, WAV_HEADER_BYTES, WAV_HEAD_MAX_BYTES } from './wav';
import { isJournalFileName, type JournalFileNote, type TakeJournal } from './take-journal';
import { buildSyncReport, type GuestSyncInput, type ScreenSegmentInput, type SyncReportInput } from './sync-report';
import { crashCopyNotice } from './notice-log';
import { takeName, writeTakeSidecars } from '../hooks/recording-controller';

export interface RecoveredFile {
  /** The file's name in the recording folder. */
  name: string;
  /** Bytes in that file now, or 0 when nothing usable was written. */
  bytes: number;
  /** journal: rebuilt from parts. backup: copied from this browser's own backup. kept: the folder already had one at least as long, or an ended take's host file whose backup is gone. failed: nothing usable. */
  source: 'journal' | 'backup' | 'kept' | 'failed';
  reason?: string;
  /** Set on a pre-reload host camera file (not audioOnly) whose MP4 holds a header only. */
  noPicture?: true;
}

/**
 * The folder's file for a name, or null when it cannot be read. A missing
 * file, a handle with no getFile, or any error means "cannot tell", so the
 * caller rebuilds instead of trusting a file it never read.
 */
async function existingFile(folder: FsDirectoryHandle, name: string): Promise<Blob | { size: number } | null> {
  try {
    const handle = await folder.getFileHandle(name);
    return typeof handle.getFile === 'function' ? await handle.getFile() : null;
  } catch {
    return null;
  }
}

// MP4 box types, as the four letters read as one number.
const FTYP = 0x66747970;
const MOOV = 0x6d6f6f76;
const TRAK = 0x7472616b;
const TKHD = 0x746b6864;
const MDIA = 0x6d646961;
const MDHD = 0x6d646864;
const MOOF = 0x6d6f6f66;
const MDAT = 0x6d646174;
const TRAF = 0x74726166;
const TFHD = 0x74666864;
const TFDT = 0x74666474;
const TRUN = 0x7472756e;

// What a trun box holds: two fields before its samples, then up to four for each sample.
const DATA_OFFSET = 0x1;
const FIRST_SAMPLE_FLAGS = 0x4;
const SAMPLE_LENGTH = 0x100;
const SAMPLE_FIELDS = [SAMPLE_LENGTH, 0x200, 0x400, 0x800];

/** The content of each box of this type among the boxes in [from, to): where it starts and ends. */
function* boxes(view: DataView, type: number, from: number, to: number): Generator<[number, number]> {
  for (let at = from; at + 8 <= to; at += view.getUint32(at)) {
    if (view.getUint32(at) < 8) return;
    if (view.getUint32(at + 4) === type) yield [at + 8, at + view.getUint32(at)];
  }
}

/**
 * How many seconds of the take an MP4 from MediaRecorder reaches; 0 for one
 * that holds a header only, null when it cannot be read. The tracks are
 * compared in seconds, because Chrome does not always write them in the same order.
 */
async function mp4Seconds(file: Blob): Promise<number | null> {
  const read = async (from: number, to: number) => new DataView(await file.slice(from, to).arrayBuffer());
  try {
    let moov: [number, number] | null = null;
    let moof: [number, number] | null = null;
    let last: [number, number] | null = null;
    let at = 0;
    while (at + 16 <= file.size) {
      const head = await read(at, at + 16);
      const type = head.getUint32(4);
      const size = head.getUint32(0) === 1 ? Number(head.getBigUint64(8)) : head.getUint32(0);
      if (at === 0 && type !== FTYP) return null;
      if (type === MDAT && !moof) return null; // not from MediaRecorder: go by size, also when its media is cut short or has size 0
      if (size < 8 || at + size > file.size) break; // cut short, or a hole
      if (type === MOOV) moov = [at, at + size];
      if (type === MOOF) moof = [at, at + size];
      if (type === MDAT) last = moof; // a fragment counts once its media is there
      at += size;
    }
    if (!last) return at > 0 ? 0 : null;
    if (!moov) return null;

    const head = await read(...moov);
    // The track number in tkhd and the units a second in mdhd lie at the same
    // place; version 1 has 64-bit dates before them.
    const field = (start: number) => head.getUint32(start + (head.getUint8(start) === 1 ? 20 : 12));
    const rates = new Map<number, number>();
    for (const trak of boxes(head, TRAK, 8, head.byteLength)) {
      const [tkhd] = boxes(head, TKHD, ...trak);
      const [mdia] = boxes(head, MDIA, ...trak);
      const [mdhd] = mdia ? boxes(head, MDHD, ...mdia) : [];
      if (!tkhd || !mdhd) return null;
      rates.set(field(tkhd[0]), field(mdhd[0]));
    }

    const view = await read(...last);
    let end: number | null = null;
    for (const traf of boxes(view, TRAF, 8, view.byteLength)) {
      const [tfhd] = boxes(view, TFHD, ...traf); // which track
      const [tfdt] = boxes(view, TFDT, ...traf); // where the fragment starts
      const [trun] = boxes(view, TRUN, ...traf); // how long each sample is
      if (!tfhd || !tfdt || !trun) return null;
      const rate = rates.get(view.getUint32(tfhd[0] + 4));
      const flags = view.getUint32(trun[0]) & 0xffffff;
      if (!rate || !(flags & SAMPLE_LENGTH)) return null;
      let units = view.getUint8(tfdt[0]) === 1 ? Number(view.getBigUint64(tfdt[0] + 4)) : view.getUint32(tfdt[0] + 4);
      const step = 4 * SAMPLE_FIELDS.filter((flag) => flags & flag).length;
      let sample = trun[0] + 8 + (flags & DATA_OFFSET ? 4 : 0) + (flags & FIRST_SAMPLE_FLAGS ? 4 : 0);
      for (let left = view.getUint32(trun[0] + 4); left > 0; left--, sample += step) units += view.getUint32(sample);
      end = Math.max(end ?? 0, units / rate);
    }
    return end;
  } catch {
    return null;
  }
}

/** What a header repair needs from a folder file: its bytes, and a writable that starts from them. */
interface RepairableFile {
  getFile?(): Promise<Blob>;
  createWritable(opts: { keepExistingData: true }): Promise<{
    write(data: { type: 'write'; position: number; data: ArrayBufferView }): Promise<void>;
    close(): Promise<void>;
  }>;
}

/**
 * Make the header of a WAV the folder already holds agree with its length. A
 * page that closes commits its files without stopping the recorders, so a WAV
 * it leaves has the placeholder header: no audio declared, all of it present.
 * The file is opened keeping what it holds and only its header is written. A
 * header that is already right, a file that is not a WAV and one that cannot
 * be read are never opened for writing. Never rejects: a repair that fails
 * leaves the file as it was.
 */
export async function repairWavHeader(folder: FsDirectoryHandle, name: string): Promise<void> {
  if (!name.endsWith('.wav')) return;
  try {
    const handle = (await folder.getFileHandle(name)) as unknown as RepairableFile;
    const file = await handle.getFile?.();
    if (!file || typeof file.slice !== 'function' || file.size <= WAV_HEADER_BYTES) return;
    const have = new Uint8Array(await file.slice(0, WAV_HEAD_MAX_BYTES).arrayBuffer());
    // The header a rebuild would leave: the same bytes with the size fields from the length.
    // Anything that is not a WAV header gives null and is left alone.
    const resized = resizeWavHeader(have.buffer, file.size);
    if (!resized) return;
    const want = new Uint8Array(resized);
    if (want.every((byte, i) => byte === have[i])) return;
    const writable = await handle.createWritable({ keepExistingData: true });
    await writable.write({ type: 'write', position: 0, data: want });
    await writable.close();
  } catch {
    // Nothing was closed, so the file is as it was.
  }
}

/** What a file directory no note names can still say about itself: its name is the folder file's name. */
function noteFromName(file: string): JournalFileNote {
  const kind = file.endsWith('.wav') ? 'wav' : file.includes('_screen_') ? 'screen' : 'camera';
  if (kind === 'screen') return { file, kind };
  // guest_<id>.mp4 and guest-<name>_<id>.mp4 are the first guest's files,
  // guest2_<id>.mp4 and guest2-<name>_<id>.mp4 the second's.
  const nth = Number(/^guest(\d{1,2})?[-_]/.exec(file)?.[1] ?? 1);
  return { file, kind, slot: Math.max(0, nth - 1) };
}

/**
 * Every file the crash copy holds: the noted ones, then each file directory no
 * note names. The directories are the truth: a file's note is written after
 * its first part, and one failed write of take.json leaves parts with no note.
 */
async function heldFiles(journal: TakeJournal): Promise<JournalFileNote[]> {
  const noted = new Set(journal.notes.files.map((f) => f.file));
  const unnoted = (await journal.fileNames()).filter((name) => !noted.has(name)).sort();
  return [...journal.notes.files, ...unnoted.map(noteFromName)];
}

interface Rebuilt {
  files: RecoveredFile[];
  /** Bytes of the crash copy's parts that are in the folder. */
  held: number;
  /** Files that are not in the folder in full: a guest file whose parts did not all arrive, a host file whose backup could not be copied. */
  unsaved: string[];
}

async function rebuild(
  journal: TakeJournal,
  folder: FsDirectoryHandle,
  notes: JournalFileNote[],
  tabOnly?: ReadonlyMap<string, Blob>
): Promise<Rebuilt> {
  const files: RecoveredFile[] = [];
  const unsaved: string[] = [];
  let held = 0;

  for (const note of notes) {
    let hasParts = false;
    let writer: FileWriter | null = null;
    let carriedBytes = 0;
    try {
      if (!isJournalFileName(note.file)) {
        files.push({ name: note.file, bytes: 0, source: 'failed', reason: 'bad file name' });
        continue;
      }
      const parts = await journal.file(note.file).parts();
      if (parts.length === 0) {
        files.push({ name: note.file, bytes: 0, source: 'failed', reason: 'nothing was committed' });
        continue;
      }
      hasParts = true;
      const partBytes = parts.reduce((n, p) => n + p.size, 0);
      // A WAV that closed by rewriting its header ends with a part at offset 0,
      // so the last part's end would read the header's size. The parts' furthest byte is the length.
      const journalEnd = Math.max(...parts.map((p) => p.offset + p.size));
      const existing = await existingFile(folder, note.file);
      if (existing && existing.size >= journalEnd && !note.short) {
        await repairWavHeader(folder, note.file);
        files.push({ name: note.file, bytes: existing.size, source: 'kept' });
        held += partBytes;
        continue;
      }
      const carried = Boolean(note.short && existing && existing.size >= journalEnd);
      if (carried) {
        if (!(existing instanceof Blob)) {
          // Opening without copying the longer file first would truncate it on close.
          files.push({ name: note.file, bytes: existing!.size, source: 'failed', reason: 'recovery failed' });
          unsaved.push(note.file);
          continue;
        }
        carriedBytes = existing.size;
      }

      writer = new FileWriter();
      await writer.openIn(folder, note.file);
      if (carried) await writer.write(0, existing as Blob);
      // replay stops at the first part it cannot read or write, so fewer
      // writes than parts is a file that ends early or has a hole.
      let written = 0;
      let head: ArrayBuffer | undefined;
      await journal.replay(note.file, {
        write: async (position, data) => {
          // The file's own header says where its size fields are and how long a sample frame is.
          if (note.kind === 'wav' && position === 0) {
            head = await data.slice(0, WAV_HEAD_MAX_BYTES).arrayBuffer();
          }
          await writer!.write(position, data);
          written += 1;
        },
      });
      // Asked again: another tab may have saved this file in the meantime.
      const there = (await existingFile(folder, note.file))?.size ?? existing?.size ?? 0;
      if (written < parts.length || there > writer.size) {
        const keep = carried || there > writer.size;
        if (keep) await writer.abort();
        else await writer.close();
        files.push({
          name: note.file,
          bytes: keep ? there : writer.size,
          source: 'failed',
          reason: 'rebuilt only in part',
        });
        unsaved.push(note.file);
        continue;
      }
      const last = parts[parts.length - 1];
      // The PCM recorder's final chunk is the real header, at offset 0, after
      // the other parts. A first part is at offset 0 too, so a crash copy of
      // one part holds no final header; the header on disk is the placeholder.
      // A copy no longer than a header holds no sound to declare.
      // A carried WAV may be longer than journalEnd, so repairWavHeader fixes it after close.
      if (
        !carried &&
        note.kind === 'wav' &&
        last &&
        journalEnd > WAV_HEADER_BYTES &&
        !(last.offset === 0 && parts.length > 1)
      ) {
        const header = head && resizeWavHeader(head, journalEnd);
        if (header) await writer.write(0, header);
      }
      await writer.close();
      if (carried && note.kind === 'wav') await repairWavHeader(folder, note.file);
      files.push({ name: note.file, bytes: writer.size, source: 'journal' });
      held += partBytes;
    } catch {
      if (writer && !writer.isClosed) await writer.abort();
      files.push({ name: note.file, bytes: carriedBytes, source: 'failed', reason: 'recovery failed' });
      if (hasParts) unsaved.push(note.file);
    }
  }

  for (const entry of journal.notes.backups) {
    let result: RecoveredFile;
    try {
      result = await copyBackupInto(journal, folder, entry, tabOnly?.get(entry.file));
    } catch {
      result = { name: entry.file, bytes: 0, source: 'failed', reason: 'backup unavailable' };
    }
    if (journal.ended && result.reason === 'backup unavailable') {
      const bytes = (await existingFile(folder, entry.file))?.size ?? 0;
      if (bytes > 0) {
        await repairWavHeader(folder, entry.file);
        result = { name: entry.file, bytes, source: 'kept' };
      }
    }
    files.push(result);
    if (result.source === 'failed') unsaved.push(entry.file);
  }

  return { files, held, unsaved };
}

/** Rebuild every file this journal holds into `folder`, noted or not. Never rejects; one result per file. */
export async function recoverTake(journal: TakeJournal, folder: FsDirectoryHandle): Promise<RecoveredFile[]> {
  return (await rebuild(journal, folder, await heldFiles(journal))).files;
}

/**
 * Copy one of the host's own backups into `folder` under the file name the notes recorded, or `tabOnly`, the
 * whole of one that browser storage did not take all of. Never rejects.
 */
export async function copyBackupInto(
  journal: TakeJournal,
  folder: FsDirectoryHandle,
  entry: { dir: string; file: string; kind: 'camera' | 'wav' | 'screen'; audioOnly?: true },
  tabOnly?: Blob
): Promise<RecoveredFile> {
  let file: Blob | null = tabOnly ?? null;
  try {
    if (!isJournalFileName(entry.file)) {
      return { name: entry.file, bytes: 0, source: 'failed', reason: 'bad file name' };
    }
    if (!file) {
      const root = journal.root;
      const getDirectory = root.getDirectoryHandle;
      if (typeof getDirectory !== 'function') {
        return { name: entry.file, bytes: 0, source: 'failed', reason: 'backup unavailable' };
      }
      const dir = await getDirectory.call(root, entry.dir);
      file = await assembleBackupFromDir(dir, entry.dir, entry.kind === 'wav' ? 'wav' : 'mp4');
    }
    if (!file) return { name: entry.file, bytes: 0, source: 'failed', reason: 'backup unavailable' };

    const checkPicture = entry.kind === 'camera' && !entry.audioOnly;
    let offered: number | null | undefined;
    const existing = await existingFile(folder, entry.file);
    if (existing) {
      // The backup has key frames of its own, so more bytes do not mean more picture.
      const byReach = entry.kind === 'camera' && existing instanceof Blob;
      const have = byReach ? await mp4Seconds(existing) : null;
      if (byReach) offered = await mp4Seconds(file);
      if (have !== null && offered != null ? have >= offered : existing.size >= file.size) {
        await repairWavHeader(folder, entry.file);
        const noPicture = checkPicture && have === 0;
        return { name: entry.file, bytes: existing.size, source: 'kept', ...(noPicture ? { noPicture: true } : {}) };
      }
    }

    const writer = new FileWriter();
    await writer.openIn(folder, entry.file);
    await writer.write(0, file);
    await writer.close();
    const noPicture = checkPicture && (offered !== undefined ? offered : await mp4Seconds(file)) === 0;
    return { name: entry.file, bytes: file.size, source: 'backup', ...(noPicture ? { noPicture: true } : {}) };
  } catch {
    return { name: entry.file, bytes: 0, source: 'failed', reason: file ? NOT_WRITTEN : 'backup unavailable' };
  }
}

/** The backup is there and the folder did not take it: another save can still write it. */
const NOT_WRITTEN = 'backup could not be written';

export interface SaveResult {
  files: RecoveredFile[];
  /** The folder's sync sidecar name, or null when it could not be written. */
  json: string | null;
  /** True when the chapters sidecar was written, or an ended take's was already there. */
  chapters: boolean;
  /** Set when the crash copy was left in browser storage: part of it is not in the folder, it could not be read in full, or the folder did not take the sync file or one of the host's own backups. */
  kept?: true;
  /** Set when a file is not in the folder in full: the names of those files. A guest file the crash copy holds no parts for, or whose parts could not be read, is not one. */
  unsaved?: string[];
}

/**
 * Rebuild a journal into `folder` and write its sidecars. The journal is
 * removed only when every byte it holds is in the folder and the sync file and
 * the host's own backups were written; otherwise it stays for another save. A
 * backup that is gone does not keep it. `tabOnly`: the host's own files that
 * only this tab holds whole, by the name in the notes. Never rejects.
 */
export async function saveRecoveredTake(
  journal: TakeJournal,
  folder: FsDirectoryHandle,
  tabOnly?: ReadonlyMap<string, Blob>
): Promise<SaveResult> {
  const noted = await heldFiles(journal);
  const { files, held, unsaved } = await rebuild(journal, folder, noted, tabOnly);
  const problems = unsaved.length > 0 ? { unsaved } : {};
  try {
    const notes = journal.notes;
    // Every file the journal holds parts for came from a guest; the host's own
    // files are only in notes.backups. A rebuilt file has no sender digest, so
    // only the guests' checks are marked recovered.
    const guestFiles = new Set(noted.map((f) => f.file));
    const fileByName = new Map(files.map((f) => [f.name, f] as const));
    const hostCam = notes.backups.find((b) => b.kind === 'camera');
    const short = new Set(unsaved);
    const checks = new Map(
      [...fileByName].map(([name, f]) => {
        if (!guestFiles.has(name)) {
          const missingHostCam =
            f.source === 'failed' && notes.backups.some((b) => b.kind === 'camera' && !b.audioOnly && b.file === name);
          return [name, { bytes: f.bytes, ...(f.noPicture || missingHostCam ? { noPicture: true } : {}) }] as const;
        }
        // A file that stopped short is not a rebuilt one: it reads incomplete,
        // with the guest's own backup named as the place the rest is.
        return short.has(name)
          ? ([name, { bytes: f.bytes, received: { finalized: false, abandoned: false, sha256Written: '' } }] as const)
          : ([name, { bytes: f.bytes, recovered: true }] as const);
      })
    );

    const guests: GuestSyncInput[] = [];
    for (const note of noted) {
      if (note.kind !== 'camera') continue;
      const slot = note.slot ?? 0;
      // The live path names a WAV master only when its receiver wrote bytes; a
      // note whose file got nothing must not claim one was saved.
      const wav = noted.find(
        (f) => f.kind === 'wav' && (f.slot ?? 0) === slot && (fileByName.get(f.file)?.bytes ?? 0) > 0
      );
      guests.push({
        slot,
        name: note.who,
        file: note.file,
        ...(wav ? { wavFile: wav.file } : {}),
        noWav: !wav,
        startHostMs: note.guestStartHostMs ?? null,
        rttMs: note.rttMs ?? null,
        clockAtMs: note.clockAtMs ?? null,
        // The stream never reached recording-finalized, so the file cannot be
        // known to be whole.
        endedEarly: true,
      });
    }

    // The notes name the host's WAV whether or not its backup could be copied;
    // a file that is not in the folder, or holds no more than a header, has no
    // row and no command.
    const hostParts: NonNullable<SyncReportInput['hostParts']> = [];
    for (const { file, kind, offsetMs = 0 } of notes.backups) {
      if (kind === 'screen') continue;
      if (kind === 'wav' && ((await existingFile(folder, file))?.size ?? 0) <= WAV_HEADER_BYTES) continue;
      hostParts.push({ name: file, offsetMs, kind });
    }
    // The one of the same part as the camera file: the two are paired in one command.
    const hostWav = hostParts.find((p) => p.kind === 'wav' && p.offsetMs === (hostCam?.offsetMs ?? 0));
    const screenSegments: ScreenSegmentInput[] = [
      ...noted
        .filter((f) => f.kind === 'screen')
        .map((note) => ({
          file: note.file,
          offsetMs: Math.max(0, (note.startedAtMs ?? notes.hostStartMs) - notes.hostStartMs),
          endedEarly: true,
          ...(note.who ? { sharer: note.who } : {}),
        })),
      ...notes.backups
        .filter((b) => b.kind === 'screen')
        .map(({ file, offsetMs = 0 }) => ({ file, offsetMs })),
    ];

    const report = buildSyncReport({
      recordingId: notes.recordingId,
      ...(hostCam ? { hostFile: hostCam.file } : {}),
      ...(hostWav ? { hostWavFile: hostWav.name } : {}),
      // Of the camera and the WAV, only a part recorded after a resume has a start of its own.
      ...(notes.backups.some((b) => b.kind !== 'screen' && b.offsetMs !== undefined) ? { hostParts, resumed: true } : {}),
      hostStartMs: notes.hostStartMs,
      markers: notes.markers,
      guests,
      screenSegments,
      checks,
      shareLost: notes.shareLost,
      interrupted: true,
      recordingNotice: crashCopyNotice(noted),
    });

    // A take whose record could not be read has no id: its start time names the sidecars.
    const id = notes.recordingId || String(notes.hostStartMs);
    const syncName = takeName('sync', id, notes.take, 'json');
    const chaptersName = takeName('chapters', id, notes.take, 'txt');
    // Two calls: a chapters failure must not be reported as a sync failure.
    // shortcut: a sync file that an earlier press of Save to folder wrote for a file with a gap stays too; tell the two apart when that is ever seen.
    const hasSync = journal.ended && ((await existingFile(folder, syncName))?.size ?? 0) > 0;
    const hasChapters = journal.ended && ((await existingFile(folder, chaptersName))?.size ?? 0) > 0;
    const jsonOk = hasSync || (await writeTakeSidecars(folder, [{ name: syncName, content: report.json }]));
    const chaptersOk =
      hasChapters || (await writeTakeSidecars(folder, [{ name: chaptersName, content: report.chapters }]));
    // journal.bytes counts only what could be read when it was opened, so a
    // refusal (`unread`) or a part/directory this walk never opened keeps the journal too.
    const whole =
      jsonOk && !journal.unread && held >= journal.bytes && !files.some((f) => f.reason === NOT_WRITTEN);
    if (whole) {
      try {
        await journal.finish();
      } catch {
        // The row stays; a later save can finish the job.
      }
    }
    return {
      files,
      json: jsonOk ? syncName : null,
      chapters: hasChapters || (chaptersOk && Boolean(report.chapters)),
      ...(whole ? {} : { kept: true as const }),
      ...problems,
    };
  } catch {
    return { files, json: null, chapters: false, kept: true, ...problems };
  }
}
