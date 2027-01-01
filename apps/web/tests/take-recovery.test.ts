import { describe, it, expect, vi } from 'vitest';
import { copyBackupInto, recoverTake, saveRecoveredTake } from '@/lib/take-recovery';
import type { FsDirectoryHandle } from '@/lib/fs-writer';
import { findTakeJournals, openTakeJournal, type TakeJournal, type TakeNotes } from '@/lib/take-journal';
import { WAV_HEADER_BYTES, wavHeader } from '@/lib/wav';
import { FakeDirectoryHandle, FakeFileHandle } from './fake-opfs';

function fakeWritable() {
  const calls: { position: number; data: unknown }[] = [];
  const write = vi.fn((arg: { position: number; data: unknown }) => {
    calls.push({ position: arg.position, data: arg.data });
    return Promise.resolve();
  });
  return { write, calls, close: vi.fn().mockResolvedValue(undefined), abort: vi.fn().mockResolvedValue(undefined) };
}

type FakeWritable = ReturnType<typeof fakeWritable>;

interface SeedFile {
  size: number;
  /** False stands for a handle the browser cannot read a length from. */
  getFile?: boolean;
}

/** A recording folder: seeded names, or a created one when `create` is set. A name in `refuse` cannot be opened for writing. */
function fakeFolder(seed: Record<string, SeedFile> = {}, refuse: string[] = []) {
  const files = new Map<string, Required<SeedFile>>(
    Object.entries(seed).map(([name, f]) => [name, { size: f.size, getFile: f.getFile !== false }])
  );
  // One entry per createWritable() call: the folder was opened for writing.
  const opened: { name: string; writable: FakeWritable }[] = [];
  // What each closed writable left in its file, keyed by name: a name that is
  // absent was never closed, so it was never written.
  const written = new Map<string, { data: Uint8Array; closed: boolean }>();
  const getFileHandle = vi.fn(async (name: string, opts?: { create?: boolean }) => {
    let record = files.get(name);
    if (!record) {
      if (!opts?.create) {
        const err = new Error('not found');
        err.name = 'NotFoundError';
        throw err;
      }
      record = { size: 0, getFile: true };
      files.set(name, record);
    }
    const held = record;
    let data: Uint8Array = new Uint8Array(0);
    return {
      name,
      getFile: held.getFile ? async () => ({ size: held.size }) : undefined,
      createWritable: async () => {
        if (refuse.includes(name)) throw new Error('permission denied');
        const writable = fakeWritable();
        opened.push({ name, writable });
        return {
          write: (arg: { position: number; data: unknown }) => {
            data = arg.data as Uint8Array;
            return writable.write(arg);
          },
          close: async () => {
            await writable.close();
            written.set(name, { data, closed: true });
          },
        };
      },
    };
  });
  return { getFileHandle, opened, written };
}

/** The journal directory the host's own backups live under. */
type FakePartHandle = { name: string; getFile(): Promise<File> };

class FakeDir {
  readonly entries = new Map<string, FakeDir | FakePartHandle>();
  readonly getDirectoryHandle = vi.fn(
    async (name: string, opts?: { create?: boolean }): Promise<FakeDir> => {
      const found = this.entries.get(name);
      if (found instanceof FakeDir) return found;
      if (!found && opts?.create) {
        const dir = new FakeDir(name);
        this.entries.set(name, dir);
        return dir;
      }
      const err = new Error('not found');
      err.name = 'NotFoundError';
      throw err;
    }
  );

  constructor(readonly name: string = '') {}

  async *values() {
    for (const entry of this.entries.values()) yield entry;
  }
}

function backupDir(name: string, chunks: Uint8Array[]): FakeDir {
  const dir = new FakeDir(name);
  chunks.forEach((bytes, i) => {
    const part = `${String(i).padStart(6, '0')}.part`;
    dir.entries.set(part, { name: part, getFile: async () => new File([bytes as BlobPart], part) });
  });
  return dir;
}

interface Part {
  offset: number;
  size: number;
  data: Blob;
}

function part(offset: number, size: number): Part {
  return { offset, size, data: new Blob([new Uint8Array(size)]) };
}

interface FakeFileNote {
  parts: Part[];
  failReplay?: boolean;
}

function fakeJournal(
  notes: TakeNotes,
  files: Record<string, FakeFileNote> = {},
  root: FakeDir = new FakeDir('root')
) {
  const file = vi.fn((name: string) => {
    const held = files[name] ?? { parts: [] };
    return {
      parts: () => Promise.resolve(held.parts.map(({ offset, size }) => ({ offset, size }))),
      replay: async (into: { write(position: number, data: Blob): Promise<void> }) => {
        if (held.failReplay) throw new Error('replay failed');
        let end = 0;
        for (const p of held.parts) {
          await into.write(p.offset, p.data);
          end = Math.max(end, p.offset + p.size);
        }
        return end;
      },
    };
  });
  const replay = vi.fn((name: string, into: { write(position: number, data: Blob): Promise<void> }) =>
    file(name).replay(into)
  );
  const finish = vi.fn().mockResolvedValue(undefined);
  // As the real journal: a directory exists only for a file that got a part,
  // and bytes counts every part of every directory.
  const held = Object.entries(files).filter(([, f]) => f.parts.length > 0);
  const fileNames = () => Promise.resolve(held.map(([name]) => name));
  const bytes = held.reduce((n, [, f]) => n + f.parts.reduce((m, p) => m + p.size, 0), 0);
  return { journal: { notes, root, file, replay, finish, fileNames, bytes } as unknown as TakeJournal, file, finish };
}

function notesWith(over: Partial<TakeNotes> = {}): TakeNotes {
  return {
    room: 'abc-defg-hij',
    recordingId: 'rec-1',
    take: 1,
    hostStartMs: 1_700_000_000_000,
    files: [],
    backups: [],
    markers: [],
    ...over,
  };
}

const folderOf = (folder: ReturnType<typeof fakeFolder>) => folder as unknown as FsDirectoryHandle;

const BACKUP_DIR = 'openmeet-backup-host-1-abc-defg-hij';

describe('recoverTake', () => {
  it('rebuilds a file from its parts, at their own offsets and by reference', async () => {
    // Removal that must fail this test: skipping the journal.replay call, or the writer.close.
    const first = part(0, 10);
    const second = part(1_310_720, 5);
    const notes = notesWith({ files: [{ file: 'guest_r.mp4', kind: 'camera' }] });
    const { journal } = fakeJournal(notes, { 'guest_r.mp4': { parts: [first, second] } });
    const folder = fakeFolder();

    const results = await recoverTake(journal, folderOf(folder));

    expect(results).toEqual([{ name: 'guest_r.mp4', bytes: 1_310_725, source: 'journal' }]);
    expect(folder.opened.map((o) => o.name)).toEqual(['guest_r.mp4']);
    const calls = folder.opened[0]!.writable.calls;
    expect(calls.map((c) => c.position)).toEqual([0, 1_310_720]);
    expect(calls[0]!.data).toBe(first.data);
    expect(calls[1]!.data).toBe(second.data);
    expect(folder.opened[0]!.writable.close).toHaveBeenCalledOnce();
  });

  it('leaves a folder file that is already at least as long as the journal version', async () => {
    // Removal that must fail this test: the existing-size comparison in recoverTake.
    const notes = notesWith({ files: [{ file: 'guest_r.mp4', kind: 'camera' }] });
    const { journal } = fakeJournal(notes, {
      'guest_r.mp4': { parts: [part(0, 10), part(1_310_720, 5)] },
    });
    const folder = fakeFolder({ 'guest_r.mp4': { size: 1_310_725 } });

    const results = await recoverTake(journal, folderOf(folder));

    expect(results).toEqual([{ name: 'guest_r.mp4', bytes: 1_310_725, source: 'kept' }]);
    // The length is asked for without create: a missing file must stay missing.
    expect(folder.getFileHandle).toHaveBeenCalledWith('guest_r.mp4');
    expect(folder.opened).toEqual([]);
  });

  it('measures the journal version by its furthest part, not its last one', async () => {
    // Removal that must fail this test: taking the length from the last part's
    // offset + size, so a completed WAV reads as 44.
    const notes = notesWith({ files: [{ file: 'host_r.wav', kind: 'wav' }] });
    const { journal } = fakeJournal(notes, {
      'host_r.wav': { parts: [part(100, 10), part(0, 44)] },
    });
    const folder = fakeFolder({ 'host_r.wav': { size: 44 } });

    const results = await recoverTake(journal, folderOf(folder));

    expect(results).toEqual([{ name: 'host_r.wav', bytes: 110, source: 'journal' }]);
  });

  it('rebuilds when the folder cannot say how long its file is', async () => {
    // Removal that must fail this test: treating a failed getFileHandle, or a
    // handle with no getFile, as a reason to keep the folder's file.
    const noFile = fakeFolder();
    const noGetFile = fakeFolder({ 'guest_r.mp4': { size: 999, getFile: false } });

    for (const folder of [noFile, noGetFile]) {
      const notes = notesWith({ files: [{ file: 'guest_r.mp4', kind: 'camera' }] });
      const { journal } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 4)] } });

      const results = await recoverTake(journal, folderOf(folder));

      expect(results).toEqual([{ name: 'guest_r.mp4', bytes: 4, source: 'journal' }]);
      expect(folder.opened.map((o) => o.name)).toEqual(['guest_r.mp4']);
    }
  });

  const mono = { sampleRate: 48000, channels: 1, bitDepth: 24 };
  const headerPart = (channels: number): Part => ({
    offset: 0,
    size: WAV_HEADER_BYTES,
    data: new Blob([wavHeader({ ...mono, channels }, 0)]),
  });
  const bytesAt = (data: unknown) => Array.from(new Uint8Array(data as ArrayBuffer));

  it('repairs a WAV whose final header never arrived', async () => {
    // Removal that must fail this test: the resizeWavHeader call, or its condition.
    const notes = notesWith({ files: [{ file: 'host_r.wav', kind: 'wav' }] });
    const { journal } = fakeJournal(notes, {
      'host_r.wav': { parts: [headerPart(1), part(WAV_HEADER_BYTES, 999)] },
    });
    const folder = fakeFolder();

    const results = await recoverTake(journal, folderOf(folder));

    expect(results).toEqual([{ name: 'host_r.wav', bytes: WAV_HEADER_BYTES + 999, source: 'journal' }]);
    const calls = folder.opened[0]!.writable.calls;
    expect(calls.map((c) => c.position)).toEqual([0, WAV_HEADER_BYTES, 0]);
    // 999 bytes of 3-byte frames: all of them are frames.
    expect(bytesAt(calls[2]!.data)).toEqual(bytesAt(wavHeader(mono, 999)));
  });

  it.each([
    [1, 65535],
    [2, 65532],
  ])('declares only whole sample frames for a rebuilt WAV of %i channel(s) that was cut part-way through one', async (channels, declared) => {
    // A crash copy ends where a 64 KiB piece of the stream ended, which is not a frame boundary.
    const notes = notesWith({ files: [{ file: 'guest_r.wav', kind: 'wav', slot: 0 }] });
    const { journal } = fakeJournal(notes, {
      'guest_r.wav': { parts: [headerPart(channels), part(WAV_HEADER_BYTES, 65536)] },
    });
    const folder = fakeFolder();

    await recoverTake(journal, folderOf(folder));

    const calls = folder.opened[0]!.writable.calls;
    expect(calls.map((c) => c.position)).toEqual([0, WAV_HEADER_BYTES, 0]);
    expect(bytesAt(calls[2]!.data)).toEqual(bytesAt(wavHeader({ ...mono, channels }, declared)));
  });

  it('writes no header for a rebuilt WAV whose crash copy has no header part', async () => {
    const notes = notesWith({ files: [{ file: 'guest_r.wav', kind: 'wav', slot: 0 }] });
    const { journal } = fakeJournal(notes, { 'guest_r.wav': { parts: [part(WAV_HEADER_BYTES, 65536)] } });
    const folder = fakeFolder();

    await recoverTake(journal, folderOf(folder));

    expect(folder.opened[0]!.writable.calls.map((c) => c.position)).toEqual([WAV_HEADER_BYTES]);
  });

  it('leaves a WAV whose final write already is the real header', async () => {
    // Removal that must fail this test: the last.offset !== 0 condition, so
    // every WAV gets patched.
    const notes = notesWith({ files: [{ file: 'host_r.wav', kind: 'wav' }] });
    const { journal } = fakeJournal(notes, {
      'host_r.wav': { parts: [part(44, 1000), part(0, 44)] },
    });
    const folder = fakeFolder();

    const results = await recoverTake(journal, folderOf(folder));

    expect(results).toEqual([{ name: 'host_r.wav', bytes: 1044, source: 'journal' }]);
    expect(folder.opened[0]!.writable.calls.map((c) => c.position)).toEqual([44, 0]);
  });

  it('copies the host backups the notes name', async () => {
    // Removal that must fail this test: the notes.backups loop.
    const chunks = [new Uint8Array(10), new Uint8Array(5)];
    const root = new FakeDir('root');
    root.entries.set(BACKUP_DIR, backupDir(BACKUP_DIR, chunks));
    const notes = notesWith({ backups: [{ dir: BACKUP_DIR, file: 'host_r.mp4', kind: 'camera' }] });
    const { journal } = fakeJournal(notes, {}, root);
    const folder = fakeFolder();

    const results = await recoverTake(journal, folderOf(folder));

    expect(results).toEqual([{ name: 'host_r.mp4', bytes: 15, source: 'backup' }]);
    const calls = folder.opened[0]!.writable.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]!.position).toBe(0);
    expect((calls[0]!.data as Blob).size).toBe(15);
    expect(folder.opened[0]!.writable.close).toHaveBeenCalledOnce();
  });

  it('leaves a folder file that is already as long as the backup', async () => {
    // Removal that must fail this test: the existing-size comparison in copyBackupInto.
    const chunks = [new Uint8Array(10), new Uint8Array(5)];
    const root = new FakeDir('root');
    root.entries.set(BACKUP_DIR, backupDir(BACKUP_DIR, chunks));
    const notes = notesWith({ backups: [{ dir: BACKUP_DIR, file: 'host_r.mp4', kind: 'camera' }] });
    const { journal } = fakeJournal(notes, {}, root);
    const folder = fakeFolder({ 'host_r.mp4': { size: 15 } });

    const results = await recoverTake(journal, folderOf(folder));

    expect(results).toEqual([{ name: 'host_r.mp4', bytes: 15, source: 'kept' }]);
    expect(folder.opened).toEqual([]);
  });

  it('reports a backup it cannot assemble as failed, and resolves', async () => {
    // Removal that must fail this test: letting the missing-directory rejection
    // escape copyBackupInto, or dropping the null-file check (the folder would
    // then be asked for a length before anything is written).
    const missing = new FakeDir('root');
    const empty = new FakeDir('root');
    empty.entries.set(BACKUP_DIR, backupDir(BACKUP_DIR, []));

    for (const root of [missing, empty]) {
      const { journal } = fakeJournal(notesWith(), {}, root);
      const folder = fakeFolder();

      const result = await copyBackupInto(journal, folderOf(folder), {
        dir: BACKUP_DIR,
        file: 'host_r.mp4',
        kind: 'camera',
      });

      expect(result).toMatchObject({ name: 'host_r.mp4', bytes: 0, source: 'failed' });
      expect(folder.getFileHandle).not.toHaveBeenCalled();
      expect(folder.opened).toEqual([]);
    }
  });

  it('reports failed when the storage root cannot open a directory', async () => {
    // Removal that must fail this test: none — the outer catch reports the same
    // failed result. It pins the contract the resume path needs: a root without
    // getDirectoryHandle still gets a result instead of a rejection.
    const root = { name: 'root' } as unknown as FakeDir;
    const { journal } = fakeJournal(notesWith(), {}, root);
    const folder = fakeFolder();

    const result = await copyBackupInto(journal, folderOf(folder), {
      dir: BACKUP_DIR,
      file: 'host_r.mp4',
      kind: 'camera',
    });

    expect(result).toMatchObject({ name: 'host_r.mp4', bytes: 0, source: 'failed' });
    expect(folder.opened).toEqual([]);
  });

  it('keeps a backup that cannot be assembled as one failed result', async () => {
    // Removal that must fail this test: the try around each copyBackupInto call.
    const notes = notesWith({ backups: [{ dir: BACKUP_DIR, file: 'host_r.mp4', kind: 'camera' }] });
    const { journal } = fakeJournal(notes, {}, new FakeDir('root'));
    const folder = fakeFolder();

    const results = await recoverTake(journal, folderOf(folder));

    expect(results).toMatchObject([{ name: 'host_r.mp4', bytes: 0, source: 'failed' }]);
    expect(folder.getFileHandle).not.toHaveBeenCalled();
  });

  it('returns the journal files before the backups', async () => {
    // Removal that must fail this test: appending the backups anywhere but
    // after the journal files.
    const root = new FakeDir('root');
    root.entries.set(BACKUP_DIR, backupDir(BACKUP_DIR, [new Uint8Array(5)]));
    const notes = notesWith({
      files: [{ file: 'guest_r.mp4', kind: 'camera' }],
      backups: [{ dir: BACKUP_DIR, file: 'host_r.mp4', kind: 'camera' }],
    });
    const { journal } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } }, root);
    const folder = fakeFolder();

    const results = await recoverTake(journal, folderOf(folder));

    expect(results.map((r) => [r.name, r.source])).toEqual([
      ['guest_r.mp4', 'journal'],
      ['host_r.mp4', 'backup'],
    ]);
  });

  it('returns one result per named file, failures included, in order', async () => {
    // Removal that must fail this test: the empty-parts check, or the per-file
    // try that turns a replay throw into a result.
    const notes = notesWith({
      files: [
        { file: 'a.mp4', kind: 'camera' },
        { file: 'b.mp4', kind: 'camera' },
        { file: 'c.mp4', kind: 'camera' },
        { file: 'd.mp4', kind: 'camera' },
      ],
    });
    const { journal } = fakeJournal(notes, {
      'a.mp4': { parts: [part(0, 3)] },
      'b.mp4': { parts: [] },
      'c.mp4': { parts: [part(0, 3)], failReplay: true },
      'd.mp4': { parts: [part(0, 7)] },
    });
    const folder = fakeFolder();

    const results = await recoverTake(journal, folderOf(folder));

    expect(results.map((r) => [r.name, r.source, r.bytes])).toEqual([
      ['a.mp4', 'journal', 3],
      ['b.mp4', 'failed', 0],
      ['c.mp4', 'failed', 0],
      ['d.mp4', 'journal', 7],
    ]);
    expect(results[1]!.reason).toBe('nothing was committed');
  });

  it('refuses a stored name that is not a plain file name, without opening anything', async () => {
    // Removal that must fail this test: the isJournalFileName checks before any
    // path or part is touched.
    const entry = { dir: BACKUP_DIR, file: '../escape.mp4', kind: 'camera' as const };
    const notes = notesWith({
      files: [{ file: '../escape.mp4', kind: 'camera' }],
      backups: [entry],
    });
    const root = new FakeDir('root');
    const { journal, file } = fakeJournal(notes, {}, root);
    const folder = fakeFolder();

    const direct = await copyBackupInto(journal, folderOf(folder), entry);
    const results = await recoverTake(journal, folderOf(folder));

    expect(direct).toMatchObject({
      name: '../escape.mp4',
      bytes: 0,
      source: 'failed',
      reason: 'bad file name',
    });
    expect(results[0]).toMatchObject({
      name: '../escape.mp4',
      bytes: 0,
      source: 'failed',
      reason: 'bad file name',
    });
    expect(results[1]).toMatchObject({
      name: '../escape.mp4',
      source: 'failed',
      reason: 'bad file name',
    });
    expect(file).not.toHaveBeenCalled();
    expect(root.getDirectoryHandle).not.toHaveBeenCalled();
    expect(folder.getFileHandle).not.toHaveBeenCalled();
    expect(folder.opened).toEqual([]);
  });
});

const HOST_CAM = 'openmeet-backup-host-1-abc-defg-hij';
const HOST_WAV = 'openmeet-backup-host-audio-1-abc-defg-hij';
const INTERRUPTED =
  'This recording was interrupted — the files were rebuilt from the browser’s copy after it closed.';

describe('saveRecoveredTake', () => {
  /** The file a closed writable left in the folder, parsed as JSON. */
  const savedJson = (folder: ReturnType<typeof fakeFolder>, name: string) =>
    JSON.parse(new TextDecoder().decode(folder.written.get(name)!.data));

  it('writes the sync sidecar, names the host files from the notes, and removes the journal', async () => {
    // Removal that must fail this test: the sync writeTakeSidecars call, the
    // journal.finish call, the hostFile or hostWavFile spread, or the screen mapping.
    const start = 1_700_000_000_000;
    const notes = notesWith({
      hostStartMs: start,
      files: [
        { file: 'guest_r.mp4', kind: 'camera', slot: 0 },
        { file: 'guest_screen_r.mp4', kind: 'screen', segment: 1, startedAtMs: start + 4000, who: 'Bob' },
      ],
      backups: [
        { dir: HOST_CAM, file: 'host_r.mp4', kind: 'camera' },
        { dir: HOST_WAV, file: 'host_r.wav', kind: 'wav' },
      ],
    });
    // The root holds no backup directory: the report must name the host's files
    // from the notes, not from a copy it could assemble. The folder already
    // holds the host's WAV, so it is listed.
    const { journal, finish } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } });
    const folder = fakeFolder({ 'host_r.wav': { size: 1000 } });

    const result = await saveRecoveredTake(journal, folderOf(folder));

    const json = savedJson(folder, 'sync_rec-1.json');
    expect(json.warnings[0]).toBe(INTERRUPTED);
    expect(json.files.host).toBe('host_r.mp4');
    expect(json.audioMasters.host).toBe('host_r.wav');
    expect(json.timeline.screenSegments[0]).toEqual({
      file: 'guest_screen_r.mp4',
      offsetMs: 4000,
      endedEarly: true,
      sharer: 'Bob',
    });
    expect(finish).toHaveBeenCalledOnce();
    expect(result.json).toBe('sync_rec-1.json');
  });

  it('writes no chapters file when nothing was marked, and says so', async () => {
    // Removal that must fail this test: dropping && Boolean(report.chapters)
    // from the result, or writing the chapters content regardless of empty,
    // past the skip writeTakeSidecars does.
    const notes = notesWith({ files: [{ file: 'guest_r.mp4', kind: 'camera', slot: 0 }] });
    const { journal } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } });
    const folder = fakeFolder();

    const result = await saveRecoveredTake(journal, folderOf(folder));

    expect(folder.getFileHandle).not.toHaveBeenCalledWith('chapters_rec-1.txt', { create: true });
    expect(folder.written.has('chapters_rec-1.txt')).toBe(false);
    expect(result.chapters).toBe(false);
  });

  it('writes the chapters file and keeps the markers when something was marked', async () => {
    // Removal that must fail this test: the chapters writeTakeSidecars call, or
    // handing the notes' markers to the report.
    const notes = notesWith({
      files: [{ file: 'guest_r.mp4', kind: 'camera', slot: 0 }],
      markers: [{ atMs: 5000, label: 'Intro', from: 'host' }],
    });
    const { journal } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } });
    const folder = fakeFolder();

    const result = await saveRecoveredTake(journal, folderOf(folder));

    expect(new TextDecoder().decode(folder.written.get('chapters_rec-1.txt')!.data)).toBe(
      '0:00 Start\n0:05 Intro\n'
    );
    expect(result.chapters).toBe(true);
    expect(savedJson(folder, 'sync_rec-1.json').markers[0]).toMatchObject({
      atMs: 5000,
      label: 'Intro',
      from: 'host',
    });
  });

  it('keeps the sync file when only the chapters write fails', async () => {
    // Removal that must fail this test: merging the two writeTakeSidecars calls
    // into one, so a chapters failure nulls the sync file.
    const notes = notesWith({
      files: [{ file: 'guest_r.mp4', kind: 'camera', slot: 0 }],
      markers: [{ atMs: 5000, label: 'Intro', from: 'host' }],
    });
    const { journal, finish } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } });
    const folder = fakeFolder({}, ['chapters_rec-1.txt']);

    const result = await saveRecoveredTake(journal, folderOf(folder));

    expect(result.json).toBe('sync_rec-1.json');
    expect(result.chapters).toBe(false);
    expect(folder.written.has('sync_rec-1.json')).toBe(true);
    expect(finish).toHaveBeenCalledOnce();
  });

  it('maps the journal notes to guests without inventing a digest', async () => {
    // Removal that must fail this test: sha256Sent on the guest mapping (the
    // integrity text becomes a mismatch), recovered: true in checks (the row
    // becomes complete), endedEarly: true, or taking the WAV note without
    // checking what its file got.
    const start = 1_700_000_000_000;
    const notes = notesWith({
      hostStartMs: start,
      files: [
        { file: 'guest_r.mp4', kind: 'camera', slot: 0, who: 'Bob', guestStartHostMs: start + 1500, rttMs: 42 },
        { file: 'guest_r.wav', kind: 'wav', slot: 0 },
      ],
    });
    const { journal } = fakeJournal(notes, {
      'guest_r.mp4': { parts: [part(0, 3)] },
      'guest_r.wav': { parts: [part(0, 44)] },
    });
    const folder = fakeFolder();

    await saveRecoveredTake(journal, folderOf(folder));

    const json = savedJson(folder, 'sync_rec-1.json');
    expect(json.guests[0]).toMatchObject({
      slot: 0,
      name: 'Bob',
      file: 'guest_r.mp4',
      wavFile: 'guest_r.wav',
      offsetMs: 1500,
      endedEarly: true,
    });
    expect(json.guests[0].integrity.text).toContain('Not verified');
    expect(json.timeline.clockSyncRttMs).toBe(42);
    expect(json.verification).toContainEqual(
      expect.objectContaining({ file: 'guest_r.mp4', status: 'unverified', bytes: 3 })
    );
  });

  it('leaves out a WAV note whose file got no bytes, and warns', async () => {
    // Removal that must fail this test: taking the WAV note without asking
    // byName what its file got.
    const start = 1_700_000_000_000;
    const notes = notesWith({
      hostStartMs: start,
      files: [
        { file: 'guest_r.mp4', kind: 'camera', slot: 0, who: 'Bob', guestStartHostMs: start + 1500, rttMs: 42 },
        { file: 'guest_r.wav', kind: 'wav', slot: 0 },
      ],
    });
    const { journal } = fakeJournal(notes, {
      'guest_r.mp4': { parts: [part(0, 3)] },
      'guest_r.wav': { parts: [] },
    });
    const folder = fakeFolder();

    await saveRecoveredTake(journal, folderOf(folder));

    const json = savedJson(folder, 'sync_rec-1.json');
    expect(json.guests[0].wavFile).toBeNull();
    expect(json.warnings).toContain('no WAV master for Bob');
  });

  it('keeps the journal when the sync file cannot be written, and never rejects', async () => {
    // Removal that must fail this test: the if (jsonOk) guard around finish.
    const notes = notesWith({ files: [{ file: 'guest_r.mp4', kind: 'camera', slot: 0 }] });
    const { journal, finish } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } });
    const folder = fakeFolder({}, ['sync_rec-1.json']);

    const result = await saveRecoveredTake(journal, folderOf(folder));

    expect(result).toEqual({
      files: [{ name: 'guest_r.mp4', bytes: 3, source: 'journal' }],
      json: null,
      chapters: false,
      kept: true,
    });
    expect(finish).not.toHaveBeenCalled();
  });

  it('resolves when building the report throws', async () => {
    // Removal that must fail this test: the try around the report and the
    // sidecar writes, which turns a throw into a result.
    const buildSpy = vi
      .spyOn(await import('@/lib/sync-report'), 'buildSyncReport')
      .mockImplementationOnce(() => {
        throw new Error('boom');
      });
    const notes = notesWith({ files: [{ file: 'guest_r.mp4', kind: 'camera', slot: 0 }] });
    const { journal, finish } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } });
    const folder = fakeFolder();
    try {
      const result = await saveRecoveredTake(journal, folderOf(folder));

      expect(result).toEqual({
        files: [{ name: 'guest_r.mp4', bytes: 3, source: 'journal' }],
        json: null,
        chapters: false,
        kept: true,
      });
      expect(finish).not.toHaveBeenCalled();
    } finally {
      buildSpy.mockRestore();
    }
  });

  it('never gives a screen segment a negative offset', async () => {
    // Removal that must fail this test: dropping Math.max(0, …) from the offset.
    const start = 1_700_000_000_000;
    const notes = notesWith({
      hostStartMs: start,
      files: [
        { file: 'guest_r.mp4', kind: 'camera', slot: 0 },
        { file: 'guest_screen_r.mp4', kind: 'screen', segment: 1, startedAtMs: start - 5000, who: 'Bob' },
      ],
    });
    const { journal } = fakeJournal(notes, {
      'guest_r.mp4': { parts: [part(0, 3)] },
      'guest_screen_r.mp4': { parts: [part(0, 3)] },
    });
    const folder = fakeFolder();

    await saveRecoveredTake(journal, folderOf(folder));

    const json = savedJson(folder, 'sync_rec-1.json');
    expect(json.timeline.screenSegments[0].offsetMs).toBe(0);
  });

  it('gives a guest note with no slot the first slot', async () => {
    // Removal that must fail this test: dropping the ?? 0 default on the slot.
    const notes = notesWith({ files: [{ file: 'guest_r.mp4', kind: 'camera', who: 'Bob' }] });
    const { journal } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } });
    const folder = fakeFolder();

    await saveRecoveredTake(journal, folderOf(folder));

    expect(savedJson(folder, 'sync_rec-1.json').guests[0].slot).toBe(0);
  });

  it('keeps the host files copied from the backups out of the rebuilt verdict', async () => {
    // Removal that must fail this test: marking every check recovered instead
    // of only the guests' files.
    const notes = notesWith({
      files: [{ file: 'guest_r.mp4', kind: 'camera', slot: 0, who: 'Bob' }],
      backups: [{ dir: HOST_CAM, file: 'host_r.mp4', kind: 'camera' }],
    });
    const root = new FakeDir('root');
    root.entries.set(HOST_CAM, backupDir(HOST_CAM, [new Uint8Array(10)]));
    const { journal } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } }, root);
    const folder = fakeFolder();

    await saveRecoveredTake(journal, folderOf(folder));

    const json = savedJson(folder, 'sync_rec-1.json');
    expect(json.verification).toContainEqual(
      expect.objectContaining({
        file: 'host_r.mp4',
        status: 'complete',
        detail: 'Complete. Recorded on this computer.',
      })
    );
    expect(json.verification).toContainEqual(expect.objectContaining({ file: 'guest_r.mp4', status: 'unverified' }));
  });
});

/**
 * A recording folder that keeps bytes at their positions. A file is in the
 * folder only once its writable closed, as in the browser, and a writable
 * starts empty unless it was opened keeping what the file holds.
 */
class DiskFolder {
  readonly files = new Map<string, Uint8Array>();
  /** One entry per file opened for writing, in order. */
  readonly opened: string[] = [];
  /** name -> the most bytes that file may reach; a write past it rejects like a full disk. */
  readonly room = new Map<string, number>();
  /** Names that cannot be opened for writing: held open by another program, or read-only. */
  readonly locked = new Set<string>();
  /** As Chrome: once a write was refused, closing the file fails and nothing of it is kept. */
  failedWriteLosesFile = false;
  readonly aborted: string[] = [];
  readonly closed: string[] = [];
  readonly writeCalls: { name: string; position: number; bytes: number; head: Uint8Array }[] = [];

  async getFileHandle(name: string, opts?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!opts?.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
      this.files.set(name, new Uint8Array(0));
    }
    return {
      name,
      getFile: async () => new Blob([this.files.get(name)! as BlobPart]),
      createWritable: async (opts?: { keepExistingData?: boolean }) => {
        if (this.locked.has(name)) throw Object.assign(new Error('locked'), { name: 'NoModificationAllowedError' });
        this.opened.push(name);
        let buf = opts?.keepExistingData ? this.files.get(name)!.slice() : new Uint8Array(0);
        let refused = false;
        return {
          write: async (arg: { position: number; data: ArrayBuffer | ArrayBufferView | Blob }) => {
            const d = arg.data;
            const bytes =
              d instanceof Blob
                ? new Uint8Array(await d.arrayBuffer())
                : d instanceof ArrayBuffer
                  ? new Uint8Array(d)
                  : new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
            this.writeCalls.push({
              name,
              position: arg.position,
              bytes: bytes.length,
              head: bytes.slice(0, 80),
            });
            const end = arg.position + bytes.length;
            const cap = this.room.get(name);
            if (cap !== undefined && end > cap) {
              refused = true;
              throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
            }
            if (end > buf.length) {
              const next = new Uint8Array(end);
              next.set(buf);
              buf = next;
            }
            buf.set(bytes, arg.position);
          },
          abort: async () => {
            this.aborted.push(name);
          },
          close: async () => {
            if (refused && this.failedWriteLosesFile) throw new Error('the stream is in an errored state');
            this.closed.push(name);
            this.files.set(name, buf);
          },
        };
      },
    };
  }
}

describe('saving a take from its crash copy', () => {
  const ROOM = 'xyz-abcd-pqr';
  const START = 1_760_000_000_000;
  const TAKE_DIR = `openmeet-take-${START}-${ROOM}`;
  const asFolder = (f: DiskFolder) => f as unknown as FsDirectoryHandle;
  const fill = (n: number, v: number) => new Uint8Array(n).fill(v).buffer;

  /** A take's crash copy as a crash leaves it: `parts` committed parts of 1000 bytes for each named file. */
  async function crashedTake(files: Record<string, number>, noted = Object.keys(files)) {
    const root = new FakeDirectoryHandle('root');
    const getRoot = async () => root as never;
    const live = (await openTakeJournal({ room: ROOM, recordingId: 'rec1', take: 1, hostStartMs: START }, getRoot))!;
    noted.forEach((file, slot) => live.note((n) => n.files.push({ file, kind: 'camera', slot, who: `Guest ${slot + 1}` })));
    for (const [name, parts] of Object.entries(files)) {
      const file = live.file(name);
      for (let i = 0; i < parts; i++) {
        file.append(i * 1000, fill(1000, i + 1));
        await file.commit(i + 1);
      }
    }
    const takeDir = root.entries.get(TAKE_DIR) as FakeDirectoryHandle;
    // The next page load lists what storage holds.
    const listed = async () => (await findTakeJournals(getRoot))[0]!;
    return { root, takeDir, listed, live };
  }

  const reportIn = (folder: DiskFolder, name: string) => JSON.parse(new TextDecoder().decode(folder.files.get(name)!));

  it('puts every committed byte in the folder and then removes the crash copy', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 2 });
    const folder = new DiskFolder();

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result).toEqual({
      files: [{ name: 'guest_rec1.mp4', bytes: 2000, source: 'journal' }],
      json: 'sync_rec1.json',
      chapters: false,
    });
    expect([...folder.files.get('guest_rec1.mp4')!.slice(998, 1002)]).toEqual([1, 1, 2, 2]);
    expect(take.root.entries.has(TAKE_DIR)).toBe(false);
  });

  it('says what a resume of the take had already lost', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 1 });
    const lost = `${'A long name '.repeat(20)}’s shared screen was not recorded in full.`;
    take.live.note((n) => (n.shareLost = [lost]));
    await take.live.flushNotes();
    const folder = new DiskFolder();
    await saveRecoveredTake(await take.listed(), asFolder(folder));
    expect(reportIn(folder, 'sync_rec1.json').integrity).toContain(lost);
  });

  it('keeps the crash copy when the folder runs out of room part way through a file', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 4 });
    const full = new DiskFolder();
    full.room.set('guest_rec1.mp4', 2500);

    const result = await saveRecoveredTake(await take.listed(), asFolder(full));

    expect(result.files).toEqual([
      { name: 'guest_rec1.mp4', bytes: 2000, source: 'failed', reason: 'rebuilt only in part' },
    ]);
    expect(result.unsaved).toEqual(['guest_rec1.mp4']);
    expect(result.kept).toBe(true);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);
    // The sync file describes the folder as it is: a file that stops early.
    expect(reportIn(full, 'sync_rec1.json').verification).toContainEqual(
      expect.objectContaining({ file: 'guest_rec1.mp4', bytes: 2000, status: 'incomplete' })
    );

    // Nothing was lost: a folder with room takes all of it, and only then does the copy go.
    const roomy = new DiskFolder();
    const again = await saveRecoveredTake(await take.listed(), asFolder(roomy));
    expect(again.files).toEqual([{ name: 'guest_rec1.mp4', bytes: 4000, source: 'journal' }]);
    expect(again.kept).toBeUndefined();
    expect(again.unsaved).toBeUndefined();
    expect(take.root.entries.has(TAKE_DIR)).toBe(false);
  });

  async function endedShortTake(kind: 'camera' | 'wav' = 'camera', fileName = kind === 'wav' ? 'guest_rec1.wav' : 'guest_rec1.mp4') {
    const root = new FakeDirectoryHandle('root');
    const getRoot = async () => root as never;
    const live = (await openTakeJournal({ room: ROOM, recordingId: 'rec1', take: 1, hostStartMs: START }, getRoot))!;
    live.note((n) => n.files.push({ file: fileName, kind, slot: 0, who: 'Guest 1', short: true } as never));
    const file = live.file(fileName);
    if (kind === 'wav') {
      const part0 = new Uint8Array(100).fill(1);
      part0.set(new Uint8Array(wavHeader({ sampleRate: 48000, channels: 1, bitDepth: 16 }, 0)).subarray(0, WAV_HEADER_BYTES), 0);
      file.append(0, part0.buffer);
    } else {
      file.append(0, fill(100, 1));
    }
    await file.commit(1);
    file.append(100, fill(100, 2));
    await file.commit(2);
    const takeDir = root.entries.get(TAKE_DIR) as FakeDirectoryHandle;
    await takeDir.getFileHandle('ended', { create: true });
    const listed = async () => (await findTakeJournals(getRoot))[0]!;
    return { root, takeDir, listed, fileName };
  }

  it('fills a hole in a short file while keeping its longer tail and finishes the ended journal', async () => {
    const take = await endedShortTake();
    const existing = new Uint8Array(500);
    existing.fill(1, 0, 100);
    existing.fill(0, 100, 200);
    existing.fill(9, 200, 500);
    const folder = new DiskFolder();
    folder.files.set(take.fileName, existing);

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.kept).toBeUndefined();
    expect(result.files).toEqual([{ name: take.fileName, bytes: 500, source: 'journal' }]);
    const after = folder.files.get(take.fileName)!;
    expect([...after.slice(0, 100)]).toEqual(Array(100).fill(1));
    expect([...after.slice(100, 200)]).toEqual(Array(100).fill(2));
    expect([...after.slice(200, 500)]).toEqual(Array(300).fill(9));
    expect(take.root.entries.has(TAKE_DIR)).toBe(false);
  });

  it('repairs a carried WAV header after close to declare the longer file length, never journalEnd', async () => {
    const take = await endedShortTake('wav');
    const existing = new Uint8Array(500);
    existing.set(new Uint8Array(wavHeader({ sampleRate: 48000, channels: 1, bitDepth: 16 }, 0)).subarray(0, WAV_HEADER_BYTES), 0);
    existing.fill(1, WAV_HEADER_BYTES, 100);
    existing.fill(0, 100, 200);
    existing.fill(9, 200, 500);
    const folder = new DiskFolder();
    folder.files.set(take.fileName, existing);

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.kept).toBeUndefined();
    const after = folder.files.get(take.fileName)!;
    const view = new DataView(after.buffer, after.byteOffset, after.byteLength);
    expect(view.getUint32(4, true)).toBe(500 - 8);
    expect(view.getUint32(WAV_HEADER_BYTES - 4, true)).toBe(500 - WAV_HEADER_BYTES);
    // Only the post-close repairWavHeader write writes a header at position 0.
    const headerWrites = folder.writeCalls.filter(
      (w) => w.name === take.fileName && w.position === 0 && w.bytes <= 80 && w.bytes >= 44
    );
    expect(headerWrites).toHaveLength(1);
    expect(new DataView(headerWrites[0]!.head.buffer, headerWrites[0]!.head.byteOffset, headerWrites[0]!.head.byteLength).getUint32(4, true)).toBe(500 - 8);
    expect(take.root.entries.has(TAKE_DIR)).toBe(false);
  });

  it('aborts without closing when replay stops short or throws, leaving the longer folder file untouched', async () => {
    const take = await endedShortTake();
    const existing = new Uint8Array(500).fill(9);
    existing.fill(0, 100, 200);
    const folder = new DiskFolder();
    folder.files.set(take.fileName, existing.slice());
    const j1 = await take.listed();
    const realReplay = j1.replay.bind(j1);
    j1.replay = async (name, into) => {
      let count = 0;
      return realReplay(name, {
        write: async (pos, data) => {
          count += 1;
          if (count === 2) throw new Error('disk refused');
          await into.write(pos, data);
        },
      });
    };

    const r1 = await saveRecoveredTake(j1, asFolder(folder));
    expect(r1.kept).toBe(true);
    expect(r1.unsaved).toEqual([take.fileName]);
    expect(r1.files).toEqual([{ name: take.fileName, bytes: 500, source: 'failed', reason: 'rebuilt only in part' }]);
    expect(folder.closed.filter((n) => n === take.fileName)).toEqual([]);
    expect(folder.aborted).toContain(take.fileName);
    expect([...folder.files.get(take.fileName)!]).toEqual([...existing]);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);

    // Also when replay itself throws.
    const folder2 = new DiskFolder();
    folder2.files.set(take.fileName, existing.slice());
    const j2 = await take.listed();
    j2.replay = async () => {
      throw new Error('replay boom');
    };
    const r2 = await saveRecoveredTake(j2, asFolder(folder2));
    expect(r2.kept).toBe(true);
    expect(r2.unsaved).toEqual([take.fileName]);
    expect(folder2.closed.filter((n) => n === take.fileName)).toEqual([]);
    expect(folder2.aborted).toContain(take.fileName);
    expect([...folder2.files.get(take.fileName)!]).toEqual([...existing]);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);
  });

  it('refuses to open a short file when existing cannot be read as a Blob', async () => {
    const take = await endedShortTake();
    const openSpy = vi.fn();
    const folder = {
      getFileHandle: vi.fn(async (name: string) => ({
        name,
        getFile: async () => ({ size: 500 }),
        createWritable: async () => {
          openSpy(name);
          return fakeWritable();
        },
      })),
    } as unknown as FsDirectoryHandle;

    const result = await saveRecoveredTake(await take.listed(), folder);
    expect(openSpy).not.toHaveBeenCalledWith(take.fileName);
    expect(result.kept).toBe(true);
    expect(result.unsaved).toEqual([take.fileName]);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);
  });

  it('preserves existing non-empty sidecars for an ended journal, replaces empty sync, and handles retry and another folder', async () => {
    const take = await endedShortTake();
    const existing = new Uint8Array(500).fill(9);
    existing.fill(0, 100, 200);
    const folder = new DiskFolder();
    folder.files.set(take.fileName, existing.slice());
    folder.files.set('sync_rec1.json', new TextEncoder().encode('{"kept":"resumed"}'));
    folder.files.set('chapters_rec1.txt', new TextEncoder().encode('00:00 Intro'));

    // First press fails replay -> sidecars untouched and copy kept.
    const j1 = await take.listed();
    j1.replay = async () => {
      throw new Error('transient');
    };
    const r1 = await saveRecoveredTake(j1, asFolder(folder));
    expect(r1.kept).toBe(true);
    expect(new TextDecoder().decode(folder.files.get('sync_rec1.json')!)).toBe('{"kept":"resumed"}');
    expect(new TextDecoder().decode(folder.files.get('chapters_rec1.txt')!)).toBe('00:00 Intro');

    const j2 = await take.listed();
    j2.notes.markers.push({ atMs: 1000, label: 'New', from: 'host' });
    const r2 = await saveRecoveredTake(j2, asFolder(folder));
    expect(r2.json).toBe('sync_rec1.json');
    expect(r2.chapters).toBe(true);
    expect(r2.kept).toBeUndefined();
    expect(new TextDecoder().decode(folder.files.get('sync_rec1.json')!)).toBe('{"kept":"resumed"}');
    expect(new TextDecoder().decode(folder.files.get('chapters_rec1.txt')!)).toBe('00:00 Intro');
    expect(take.root.entries.has(TAKE_DIR)).toBe(false);

    // Empty 0-byte sync_rec1.json IS replaced.
    const takeEmpty = await endedShortTake();
    const folderEmpty = new DiskFolder();
    folderEmpty.files.set('sync_rec1.json', new Uint8Array(0));
    const rEmpty = await saveRecoveredTake(await takeEmpty.listed(), asFolder(folderEmpty));
    expect(rEmpty.json).toBe('sync_rec1.json');
    expect(folderEmpty.files.get('sync_rec1.json')!.length).toBeGreaterThan(0);

    // Another folder (empty) writes all journal bytes and a fresh sync_rec1.json and finishes.
    const takeOther = await endedShortTake();
    const otherFolder = new DiskFolder();
    const rOther = await saveRecoveredTake(await takeOther.listed(), asFolder(otherFolder));
    expect(rOther.kept).toBeUndefined();
    expect(otherFolder.files.get(takeOther.fileName)!.length).toBe(200);
    expect(otherFolder.files.get('sync_rec1.json')!.length).toBeGreaterThan(0);
    expect(takeOther.root.entries.has(TAKE_DIR)).toBe(false);
  });

  it('reports chapters true for an ended take with no markers when chapters_rec1.txt already has text', async () => {
    // Removal that must fail this test: the leading hasChapters || in SaveResult.chapters.
    const take = await endedShortTake();
    const folder = new DiskFolder();
    folder.files.set('chapters_rec1.txt', new TextEncoder().encode('00:00 Kept'));

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.chapters).toBe(true);
    expect(new TextDecoder().decode(folder.files.get('chapters_rec1.txt')!)).toBe('00:00 Kept');
  });

  it('replaces an old sync_rec1.json when the take has not ended', async () => {
    // Removal that must fail this test: the journal.ended guard on hasSync.
    const take = await crashedTake({ 'guest_rec1.mp4': 1 });
    const folder = new DiskFolder();
    folder.files.set('sync_rec1.json', new TextEncoder().encode('{"old":true}'));

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.json).toBe('sync_rec1.json');
    expect(new TextDecoder().decode(folder.files.get('sync_rec1.json')!)).not.toBe('{"old":true}');
  });

  it('aborts and reports the existing size when the first write of a carried file is refused', async () => {
    // Removal that must fail this test: tracking carriedBytes for the outer catch.
    const take = await endedShortTake();
    const existing = new Uint8Array(500).fill(9);
    const folder = new DiskFolder();
    folder.files.set(take.fileName, existing.slice());
    folder.room.set(take.fileName, 100);

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.files).toEqual([{ name: take.fileName, bytes: 500, source: 'failed', reason: 'recovery failed' }]);
    expect(result.unsaved).toEqual([take.fileName]);
    expect(result.kept).toBe(true);
    expect(folder.closed.filter((n) => n === take.fileName)).toEqual([]);
    expect(folder.aborted).toContain(take.fileName);
    expect([...folder.files.get(take.fileName)!]).toEqual([...existing]);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);
  });

  it('keeps a folder file shorter than the crash copy when replay stops before passing it', async () => {
    // Removal that must fail this test: checking existingFile size before closing and aborting when there > writer.size.
    const t1 = await endedShortTake();
    const f1 = new DiskFolder();
    const shortExisting = new Uint8Array(150).fill(7);
    f1.files.set(t1.fileName, shortExisting.slice());
    const j1 = await t1.listed();
    const realReplay1 = j1.replay.bind(j1);
    j1.replay = async (name, into) => {
      let n = 0;
      return realReplay1(name, {
        write: async (pos, data) => {
          if (++n === 2) throw new Error('stopped');
          await into.write(pos, data);
        },
      });
    };
    const r1 = await saveRecoveredTake(j1, asFolder(f1));
    expect(r1.kept).toBe(true);
    expect(r1.unsaved).toEqual([t1.fileName]);
    expect(r1.files).toContainEqual({ name: t1.fileName, bytes: 150, source: 'failed', reason: 'rebuilt only in part' });
    expect(f1.aborted).toContain(t1.fileName);
    expect(f1.closed.filter((n) => n === t1.fileName)).toEqual([]);
    expect([...f1.files.get(t1.fileName)!]).toEqual([...shortExisting]);
    expect(t1.root.entries.has(TAKE_DIR)).toBe(true);
  });

  it('keeps a folder file that grows during a replay that stops early', async () => {
    // Removal that must fail this test: re-reading existingFile size after replay instead of reusing the earlier check.
    const t2 = await endedShortTake();
    const f2 = new DiskFolder();
    const grown2 = new Uint8Array(300).fill(8);
    const j2 = await t2.listed();
    const realReplay2 = j2.replay.bind(j2);
    j2.replay = async (name, into) => {
      let n = 0;
      return realReplay2(name, {
        write: async (pos, data) => {
          if (++n === 2) {
            f2.files.set(t2.fileName, grown2.slice());
            throw new Error('stopped');
          }
          await into.write(pos, data);
        },
      });
    };
    const r2 = await saveRecoveredTake(j2, asFolder(f2));
    expect(r2.kept).toBe(true);
    expect(r2.unsaved).toEqual([t2.fileName]);
    expect(r2.files).toContainEqual({ name: t2.fileName, bytes: 300, source: 'failed', reason: 'rebuilt only in part' });
    expect(f2.aborted).toContain(t2.fileName);
    expect(f2.closed.filter((n) => n === t2.fileName)).toEqual([]);
    expect([...f2.files.get(t2.fileName)!]).toEqual([...grown2]);
    expect(t2.root.entries.has(TAKE_DIR)).toBe(true);
  });

  it('keeps a folder file that is longer than the crash copy when replay reaches its end', async () => {
    // Removal that must fail this test: the || there > writer.size condition before closing.
    const t3 = await endedShortTake();
    const f3 = new DiskFolder();
    const grown3 = new Uint8Array(500).fill(6);
    const j3 = await t3.listed();
    const realReplay3 = j3.replay.bind(j3);
    j3.replay = async (name, into) => {
      const end = await realReplay3(name, into);
      f3.files.set(t3.fileName, grown3.slice());
      return end;
    };
    const r3 = await saveRecoveredTake(j3, asFolder(f3));
    expect(r3.kept).toBe(true);
    expect(r3.unsaved).toEqual([t3.fileName]);
    expect(r3.files).toContainEqual({ name: t3.fileName, bytes: 500, source: 'failed', reason: 'rebuilt only in part' });
    expect(f3.aborted).toContain(t3.fileName);
    expect(f3.closed.filter((n) => n === t3.fileName)).toEqual([]);
    expect([...f3.files.get(t3.fileName)!]).toEqual([...grown3]);
    expect(t3.root.entries.has(TAKE_DIR)).toBe(true);
  });

  const hostEntry = {
    dir: 'openmeet-backup-host-camera-1760000000000-xyz-abcd-pqr',
    file: 'host_rec1.mp4',
    kind: 'camera' as const,
  };

  it('keeps an ended take host file when its backup is gone and the file is in the folder', async () => {
    // Removal that must fail this test: the journal.ended backup fallback.
    const tKept = await endedShortTake();
    const jKept = await tKept.listed();
    jKept.notes.backups.push(hostEntry);
    const fKept = new DiskFolder();
    fKept.files.set('host_rec1.mp4', new Uint8Array(400).fill(5));
    const rKept = await saveRecoveredTake(jKept, asFolder(fKept));
    expect(rKept.files).toContainEqual({ name: 'host_rec1.mp4', bytes: 400, source: 'kept' });
    expect(rKept.unsaved).toBeUndefined();
  });

  it('fails an ended take host file when its backup is gone and the file is absent from the folder', async () => {
    const tAbsent = await endedShortTake();
    const jAbsent = await tAbsent.listed();
    jAbsent.notes.backups.push(hostEntry);
    const rAbsent = await saveRecoveredTake(jAbsent, asFolder(new DiskFolder()));
    expect(rAbsent.files).toContainEqual({
      name: 'host_rec1.mp4',
      bytes: 0,
      source: 'failed',
      reason: 'backup unavailable',
    });
    expect(rAbsent.unsaved).toEqual(['host_rec1.mp4']);
  });

  it('fails a non-ended take host file when its backup is gone even if the file is in the folder', async () => {
    const tOpen = await crashedTake({ 'guest_rec1.mp4': 1 });
    const jOpen = await tOpen.listed();
    jOpen.notes.backups.push(hostEntry);
    const fOpen = new DiskFolder();
    fOpen.files.set('host_rec1.mp4', new Uint8Array(400).fill(5));
    const rOpen = await saveRecoveredTake(jOpen, asFolder(fOpen));
    expect(rOpen.files).toContainEqual({
      name: 'host_rec1.mp4',
      bytes: 0,
      source: 'failed',
      reason: 'backup unavailable',
    });
    expect(rOpen.unsaved).toEqual(['host_rec1.mp4']);
  });

  it('fails an ended take host file when a longer backup is in storage and the folder file is locked', async () => {
    // Removal that must fail this test: distinguishing file in copyBackupInto's catch.
    const tLocked = await endedShortTake();
    const backup = await tLocked.root.getDirectoryHandle(hostEntry.dir, { create: true });
    const chunk = await backup.getFileHandle('000000.part', { create: true });
    const cw = await chunk.createWritable();
    await cw.write(new Uint8Array(600).fill(3));
    await cw.close();
    const jLocked = await tLocked.listed();
    jLocked.notes.backups.push(hostEntry);
    const fLocked = new DiskFolder();
    const prevHost = new Uint8Array(200).fill(4);
    fLocked.files.set('host_rec1.mp4', prevHost.slice());
    fLocked.locked.add('host_rec1.mp4');
    const rLocked = await saveRecoveredTake(jLocked, asFolder(fLocked));
    expect(rLocked.files).toContainEqual({
      name: 'host_rec1.mp4',
      bytes: 0,
      source: 'failed',
      reason: 'backup could not be written',
    });
    expect(rLocked.unsaved).toEqual(['host_rec1.mp4']);
    expect([...fLocked.files.get('host_rec1.mp4')!]).toEqual([...prevHost]);
  });

  it('keeps and repairs an ended take host WAV when its backup is gone and the folder WAV has a placeholder header', async () => {
    const tWav = await endedShortTake();
    const jWav = await tWav.listed();
    jWav.notes.backups.push({
      dir: 'openmeet-backup-host-audio-1760000000000-xyz-abcd-pqr',
      file: 'host_rec1.wav',
      kind: 'wav',
    });
    const fWav = new DiskFolder();
    fWav.files.set('host_rec1.wav', wavBytes(200, 0));
    const rWav = await saveRecoveredTake(jWav, asFolder(fWav));
    expect(rWav.files).toContainEqual({ name: 'host_rec1.wav', bytes: WAV_HEADER_BYTES + 200, source: 'kept' });
    expect(fWav.files.get('host_rec1.wav')).toEqual(wavBytes(200, 200));
  });

  it('keeps the crash copy when a refused write costs the whole file, as Chrome does', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 3 });
    const full = new DiskFolder();
    full.room.set('guest_rec1.mp4', 1500);
    full.failedWriteLosesFile = true;

    const result = await saveRecoveredTake(await take.listed(), asFolder(full));

    expect(result.files).toEqual([{ name: 'guest_rec1.mp4', bytes: 0, source: 'failed', reason: 'recovery failed' }]);
    expect(result.unsaved).toEqual(['guest_rec1.mp4']);
    expect(result.json).toBe('sync_rec1.json');
    expect(result.kept).toBe(true);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);
  });

  it('keeps the crash copy when the folder refuses one of two files', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 1, 'guest2_rec1.mp4': 3 });
    const folder = new DiskFolder();
    folder.locked.add('guest2_rec1.mp4');

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.files.map((f) => [f.name, f.source, f.bytes])).toEqual([
      ['guest_rec1.mp4', 'journal', 1000],
      ['guest2_rec1.mp4', 'failed', 0],
    ]);
    expect(result.unsaved).toEqual(['guest2_rec1.mp4']);
    expect(result.kept).toBe(true);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);
  });

  it('keeps the crash copy when one of its parts cannot be read', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 4 });
    const fileDir = take.takeDir.entries.get('guest_rec1.mp4') as FakeDirectoryHandle;
    const second = fileDir.entries.get([...fileDir.entries.keys()].sort()[1]!) as FakeFileHandle;
    second.getFile = async () => {
      throw Object.assign(new Error('gone'), { name: 'NotReadableError' });
    };
    const folder = new DiskFolder();

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    // What can be read is saved, and the parts behind the unreadable one stay in storage.
    expect(folder.files.get('guest_rec1.mp4')!.length).toBe(1000);
    expect(result.kept).toBe(true);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);
  });

  it('keeps the crash copy when the last part of the second guest file refuses getFile()', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 2, 'guest2_rec1.mp4': 2 });
    const fileDir = take.takeDir.entries.get('guest2_rec1.mp4') as FakeDirectoryHandle;
    const last = fileDir.entries.get([...fileDir.entries.keys()].sort()[1]!) as FakeFileHandle;
    const realGetFile = last.getFile.bind(last);
    last.getFile = async () => {
      throw Object.assign(new Error('refused'), { name: 'NotReadableError' });
    };
    const folder = new DiskFolder();

    const first = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(first.kept).toBe(true);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);

    last.getFile = realGetFile;
    const second = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(second.kept).toBeUndefined();
    const everyByte = [...Array(1000).fill(1), ...Array(1000).fill(2)];
    expect([...folder.files.get('guest_rec1.mp4')!]).toEqual(everyByte);
    expect([...folder.files.get('guest2_rec1.mp4')!]).toEqual(everyByte);
    expect(take.root.entries.has(TAKE_DIR)).toBe(false);
  });

  it('keeps the crash copy when a guest file directory refuses to be listed', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 2, 'guest2_rec1.mp4': 2 });
    const fileDir = take.takeDir.entries.get('guest2_rec1.mp4') as FakeDirectoryHandle;
    const realValues = fileDir.values.bind(fileDir);
    fileDir.values = () => {
      throw Object.assign(new Error('refused'), { name: 'NotReadableError' });
    };
    const folder = new DiskFolder();

    const first = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(first.kept).toBe(true);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);

    fileDir.values = realValues;
    const second = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(second.kept).toBeUndefined();
    const everyByte = [...Array(1000).fill(1), ...Array(1000).fill(2)];
    expect([...folder.files.get('guest_rec1.mp4')!]).toEqual(everyByte);
    expect([...folder.files.get('guest2_rec1.mp4')!]).toEqual(everyByte);
    expect(take.root.entries.has(TAKE_DIR)).toBe(false);
  });

  it('keeps the crash copy when take.json of an ended short take refuses getFile(), and fills the gap on retry', async () => {
    const take = await endedShortTake();
    const existing = new Uint8Array(500);
    existing.fill(1, 0, 100);
    existing.fill(0, 100, 200);
    existing.fill(9, 200, 500);
    const folder = new DiskFolder();
    folder.files.set(take.fileName, existing);
    const notes = take.takeDir.entries.get('take.json') as FakeFileHandle;
    const realGetFile = notes.getFile.bind(notes);
    notes.getFile = async () => {
      throw Object.assign(new Error('refused'), { name: 'NotReadableError' });
    };

    const first = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(first.kept).toBe(true);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);
    expect([...folder.files.get(take.fileName)!.slice(100, 200)]).toEqual(Array(100).fill(0));

    notes.getFile = realGetFile;
    const second = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(second.kept).toBeUndefined();
    expect(take.root.entries.has(TAKE_DIR)).toBe(false);
    const after = folder.files.get(take.fileName)!;
    expect([...after.slice(0, 100)]).toEqual(Array(100).fill(1));
    expect([...after.slice(100, 200)]).toEqual(Array(100).fill(2));
    expect([...after.slice(200, 500)]).toEqual(Array(300).fill(9));
  });

  it('keeps the crash copy when getFileHandle("take.json") refuses with NotReadableError, and fills the gap on retry', async () => {
    const take = await endedShortTake();
    const existing = new Uint8Array(500);
    existing.fill(1, 0, 100);
    existing.fill(0, 100, 200);
    existing.fill(9, 200, 500);
    const folder = new DiskFolder();
    folder.files.set(take.fileName, existing);
    const realGetHandle = take.takeDir.getFileHandle.bind(take.takeDir);
    take.takeDir.getFileHandle = async (name, opts) => {
      if (name === 'take.json') throw Object.assign(new Error('refused'), { name: 'NotReadableError' });
      return realGetHandle(name, opts);
    };

    const first = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(first.kept).toBe(true);
    expect(take.root.entries.has(TAKE_DIR)).toBe(true);
    expect([...folder.files.get(take.fileName)!.slice(100, 200)]).toEqual(Array(100).fill(0));

    take.takeDir.getFileHandle = realGetHandle;
    const second = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(second.kept).toBeUndefined();
    expect(take.root.entries.has(TAKE_DIR)).toBe(false);
    const after = folder.files.get(take.fileName)!;
    expect([...after.slice(0, 100)]).toEqual(Array(100).fill(1));
    expect([...after.slice(100, 200)]).toEqual(Array(100).fill(2));
    expect([...after.slice(200, 500)]).toEqual(Array(300).fill(9));
  });

  it('keeps the existing folder file when the second getFile() throws after replay stops early', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 3 });
    const existing = new Uint8Array(2500).fill(7);
    const folder = new DiskFolder();
    folder.files.set('guest_rec1.mp4', existing.slice());
    const realGetHandle = folder.getFileHandle.bind(folder);
    const calls = new Map<string, number>();
    folder.getFileHandle = async (name, opts) => {
      const handle = await realGetHandle(name, opts);
      const realGetFile = handle.getFile;
      handle.getFile = async () => {
        const nth = (calls.get(name) ?? 0) + 1;
        calls.set(name, nth);
        if (name === 'guest_rec1.mp4' && nth === 2) throw new Error('unreadable');
        return realGetFile();
      };
      return handle;
    };
    const journal = await take.listed();
    const realReplay = journal.replay.bind(journal);
    journal.replay = async (name, into) => {
      let n = 0;
      return realReplay(name, {
        write: async (pos, data) => {
          if (++n === 2) throw new Error('stopped');
          await into.write(pos, data);
        },
      });
    };

    const result = await saveRecoveredTake(journal, asFolder(folder));

    expect(result.kept).toBe(true);
    expect(result.unsaved).toEqual(['guest_rec1.mp4']);
    expect(result.files).toEqual([{ name: 'guest_rec1.mp4', bytes: 2500, source: 'failed', reason: 'rebuilt only in part' }]);
    expect(folder.aborted).toContain('guest_rec1.mp4');
    expect(folder.closed.filter((n) => n === 'guest_rec1.mp4')).toEqual([]);
    expect([...folder.files.get('guest_rec1.mp4')!]).toEqual([...existing]);
  });

  it('rebuilds a file whose note never reached storage', async () => {
    // The second guest's parts are committed; the record on disk was written before its note.
    const take = await crashedTake({ 'guest_rec1.mp4': 1, 'guest2_rec1.mp4': 2 }, ['guest_rec1.mp4']);
    const folder = new DiskFolder();

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.files).toEqual([
      { name: 'guest_rec1.mp4', bytes: 1000, source: 'journal' },
      { name: 'guest2_rec1.mp4', bytes: 2000, source: 'journal' },
    ]);
    expect(folder.files.get('guest2_rec1.mp4')!.length).toBe(2000);
    const report = reportIn(folder, 'sync_rec1.json');
    expect(report.guests.map((g: { slot: number; file: string }) => [g.slot, g.file])).toEqual([
      [0, 'guest_rec1.mp4'],
      [1, 'guest2_rec1.mp4'],
    ]);
    expect(result.kept).toBeUndefined();
    expect(take.root.entries.has(TAKE_DIR)).toBe(false);
  });

  it("reads each named guest file's slot from its name when no note names it", async () => {
    const take = await crashedTake(
      { 'guest-bob_rec1.mp4': 1, 'guest2-ana_rec1.mp4': 1, 'guest-12_rec1.wav': 1, 'guest14-ana_rec1.mp4': 1 },
      []
    );
    const folder = new DiskFolder();

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    const report = reportIn(folder, result.json!);
    expect(report.guests.map((g: { slot: number; file: string }) => [g.slot, g.file])).toEqual([
      [0, 'guest-bob_rec1.mp4'],
      [13, 'guest14-ana_rec1.mp4'],
      [1, 'guest2-ana_rec1.mp4'],
    ]);
    expect(report.guests[0].wavFile).toBe('guest-12_rec1.wav');
    expect(report.guests[1].wavFile).toBeNull();
    expect(report.guests[2].wavFile).toBeNull();
  });

  it('rebuilds every file when the record is missing or damaged, and names the sync file by the start time', async () => {
    for (const damage of ['missing', 'damaged'] as const) {
      const take = await crashedTake({ 'guest_rec1.mp4': 2, 'guest_rec1.wav': 1, 'guest_screen_rec1.mp4': 1 });
      if (damage === 'missing') take.takeDir.entries.delete('take.json');
      else (take.takeDir.entries.get('take.json') as FakeFileHandle).content = new TextEncoder().encode('{"room":"xyz-ab');
      const folder = new DiskFolder();

      const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

      expect(result.files.map((f) => [f.name, f.source, f.bytes])).toEqual([
        ['guest_rec1.mp4', 'journal', 2000],
        ['guest_rec1.wav', 'journal', 1000],
        ['guest_screen_rec1.mp4', 'journal', 1000],
      ]);
      expect(result.json).toBe(`sync_${START}.json`);
      const report = reportIn(folder, `sync_${START}.json`);
      expect(report.guests).toHaveLength(1);
      expect(report.guests[0]).toMatchObject({ slot: 0, file: 'guest_rec1.mp4', wavFile: 'guest_rec1.wav' });
      expect(report.timeline.screenSegments).toEqual([{ file: 'guest_screen_rec1.mp4', offsetMs: 0, endedEarly: true }]);
      expect(result.kept).toBeUndefined();
      expect(take.root.entries.has(TAKE_DIR)).toBe(false);
    }
  });
  it('reads a later take\'s screen file as a screen file when no note names it', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 1, 'guest_screen_rec1_2_take2.mp4': 1 }, []);
    const folder = new DiskFolder();

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    const report = reportIn(folder, result.json!);
    expect(report.guests).toHaveLength(1);
    expect(report.timeline.screenSegments).toEqual([
      { file: 'guest_screen_rec1_2_take2.mp4', offsetMs: 0, endedEarly: true },
    ]);
  });

  it('reads a named screen file as a screen file, and a guest named screen as a camera file, when no note names them', async () => {
    const take = await crashedTake({ 'guest-screen_rec1.mp4': 1, 'guest-bob_screen_rec1_2.mp4': 1 }, []);
    const folder = new DiskFolder();

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    const report = reportIn(folder, result.json!);
    expect(report.guests).toHaveLength(1);
    expect(report.guests[0]).toMatchObject({ slot: 0, file: 'guest-screen_rec1.mp4' });
    expect(report.timeline.screenSegments).toEqual([
      { file: 'guest-bob_screen_rec1_2.mp4', offsetMs: 0, endedEarly: true },
    ]);
  });

  it('rebuilds the directories no note names in name order', async () => {
    // Both are un-noted, and the crash copy made guest_rec1 first while its name sorts last.
    const take = await crashedTake({ 'guest_rec1.mp4': 1, 'guest2_rec1.mp4': 1 }, []);
    const folder = new DiskFolder();

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.files.map((f) => f.name)).toEqual(['guest2_rec1.mp4', 'guest_rec1.mp4']);
  });

  it('marks an un-noted directory as a guest file the crash copy rebuilt', async () => {
    // guest2 has parts and no note: the checks must not fall back to "recorded here".
    const take = await crashedTake({ 'guest_rec1.mp4': 1, 'guest2_rec1.mp4': 2 }, ['guest_rec1.mp4']);
    const folder = new DiskFolder();

    await saveRecoveredTake(await take.listed(), asFolder(folder));

    const report = reportIn(folder, 'sync_rec1.json');
    expect(report.verification).toContainEqual(
      expect.objectContaining({ file: 'guest2_rec1.mp4', bytes: 2000, status: 'unverified' })
    );
  });

  it('names the host file whose backup could not be copied', async () => {
    const take = await crashedTake({ 'guest_rec1.mp4': 1 });
    const journal = await take.listed();
    // The backup directory is not in storage, so the copy cannot be made.
    journal.notes.backups.push({
      dir: 'openmeet-backup-host-camera-1760000000000-xyz-abcd-pqr',
      file: 'host_rec1.mp4',
      kind: 'camera',
    });
    const folder = new DiskFolder();

    const result = await saveRecoveredTake(journal, asFolder(folder));

    expect(result.files).toContainEqual({
      name: 'host_rec1.mp4',
      bytes: 0,
      source: 'failed',
      reason: 'backup unavailable',
    });
    expect(result.unsaved).toEqual(['host_rec1.mp4']);
  });

  const FMT = { sampleRate: 48000, channels: 1, bitDepth: 24 };
  /** A WAV as it sits in the folder: `audio` bytes of sound behind a header that declares `declared` of them. */
  function wavBytes(audio: number, declared: number, fmt = FMT): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(WAV_HEADER_BYTES + audio);
    bytes.set(new Uint8Array(wavHeader(fmt, declared)));
    for (let i = 0; i < audio; i++) bytes[WAV_HEADER_BYTES + i] = (i * 7 + 3) & 0xff;
    return bytes;
  }

  it.each([
    [1, 301, 300],
    [2, 604, 600],
  ])('declares whole frames for a rebuilt WAV of %i channel(s) whose crash copy holds one part', async (channels, audio, declared) => {
    // The first part of every WAV starts at offset 0, so one part alone is not the recorder's final header.
    const fmt = { ...FMT, channels };
    const take = await crashedTake({}, []);
    const file = take.live.file('guest_rec1.wav');
    file.append(0, wavBytes(audio, 0, fmt).buffer);
    await file.commit(1);
    const folder = new DiskFolder();

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.files).toEqual([{ name: 'guest_rec1.wav', bytes: WAV_HEADER_BYTES + audio, source: 'journal' }]);
    expect(folder.files.get('guest_rec1.wav')).toEqual(wavBytes(audio, declared, fmt));
  });

  /** A WAV whose header holds 28 bytes of room after WAVE, 80 bytes in all, with `audio` bytes of mono 24-bit sound behind it. */
  function roomyBytes(audio: number, declared: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(80 + audio);
    const v = new DataView(bytes.buffer);
    const ascii = (at: number, text: string) => [...text].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    ascii(0, 'RIFF');
    v.setUint32(4, 72 + declared, true);
    ascii(8, 'WAVE');
    ascii(12, 'JUNK');
    v.setUint32(16, 28, true);
    ascii(48, 'fmt ');
    v.setUint32(52, 16, true);
    v.setUint16(56, 1, true);
    v.setUint16(58, FMT.channels, true);
    v.setUint32(60, FMT.sampleRate, true);
    v.setUint32(64, 144000, true);
    v.setUint16(68, 3, true);
    v.setUint16(70, 24, true);
    ascii(72, 'data');
    v.setUint32(76, declared, true);
    for (let i = 0; i < audio; i++) bytes[80 + i] = (i * 7 + 3) & 0xff;
    return bytes;
  }

  /** A WAV written before headers reserved room: 44 bytes, with `audio` bytes of mono 24-bit sound behind them. */
  function plainBytes(audio: number, declared: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(44 + audio);
    const v = new DataView(bytes.buffer);
    const ascii = (at: number, text: string) => [...text].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    ascii(0, 'RIFF');
    v.setUint32(4, 36 + declared, true);
    ascii(8, 'WAVE');
    ascii(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, FMT.channels, true);
    v.setUint32(24, FMT.sampleRate, true);
    v.setUint32(28, 144000, true);
    v.setUint16(32, 3, true);
    v.setUint16(34, 24, true);
    ascii(36, 'data');
    v.setUint32(40, declared, true);
    for (let i = 0; i < audio; i++) bytes[44 + i] = (i * 7 + 3) & 0xff;
    return bytes;
  }

  it('mends a 44-byte header, for a rebuilt and for a kept WAV', async () => {
    const take = await crashedTake({}, []);
    const file = take.live.file('guest_rec1.wav');
    file.append(0, plainBytes(301, 0).buffer);
    await file.commit(1);
    const rebuilt = new DiskFolder();

    await saveRecoveredTake(await take.listed(), asFolder(rebuilt));

    expect(rebuilt.files.get('guest_rec1.wav')).toEqual(plainBytes(301, 300));

    const kept = new DiskFolder();
    const keptTake = await crashedTake({ 'guest_rec1.wav': 2 });
    kept.files.set('guest_rec1.wav', plainBytes(2454, 0));

    await saveRecoveredTake(await keptTake.listed(), asFolder(kept));

    expect(kept.files.get('guest_rec1.wav')).toEqual(plainBytes(2454, 2454));
  });

  it('finds the size fields of a header with room reserved after WAVE, for a rebuilt and for a kept WAV', async () => {
    const take = await crashedTake({}, []);
    const file = take.live.file('guest_rec1.wav');
    file.append(0, roomyBytes(301, 0).buffer);
    await file.commit(1);
    const rebuilt = new DiskFolder();

    await saveRecoveredTake(await take.listed(), asFolder(rebuilt));

    expect(rebuilt.files.get('guest_rec1.wav')).toEqual(roomyBytes(301, 300));

    const kept = new DiskFolder();
    const keptTake = await crashedTake({ 'guest_rec1.wav': 2 });
    kept.files.set('guest_rec1.wav', roomyBytes(2454, 0));

    await saveRecoveredTake(await keptTake.listed(), asFolder(kept));

    expect(kept.files.get('guest_rec1.wav')).toEqual(roomyBytes(2454, 2454));
  });

  it.each([20, WAV_HEADER_BYTES])('leaves a rebuilt WAV alone when its crash copy is %i bytes, no more than a WAV header', async (size) => {
    const take = await crashedTake({}, []);
    const piece = new Uint8Array(size).map((_, i) => i + 1);
    const file = take.live.file('guest_rec1.wav');
    file.append(0, piece.buffer);
    await file.commit(1);
    const folder = new DiskFolder();

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.files).toEqual([{ name: 'guest_rec1.wav', bytes: size, source: 'journal' }]);
    expect(folder.files.get('guest_rec1.wav')).toEqual(piece);
  });

  it('leaves a rebuilt WAV whose crash copy ends with the final header at offset 0', async () => {
    const take = await crashedTake({}, []);
    const file = take.live.file('guest_rec1.wav');
    file.append(0, wavBytes(2454, 0).buffer);
    await file.commit(1);
    // The recorder's closing write: a header that declares what the sound holds.
    file.append(0, wavBytes(0, 2454).slice(0, WAV_HEADER_BYTES).buffer);
    await file.commit(2);
    const folder = new DiskFolder();

    await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(folder.files.get('guest_rec1.wav')).toEqual(wavBytes(2454, 2454));
  });

  describe('a host WAV named in the notes', () => {
    const backup = 'openmeet-backup-host-audio-1760000000000-xyz-abcd-pqr';

    /** A crash copy whose notes name host_rec1.wav, with its backup stored when `stored` is set. */
    async function takeWithHostWav(stored: boolean) {
      const take = await crashedTake({ 'guest_rec1.mp4': 1 });
      if (stored) {
        const dir = await take.root.getDirectoryHandle(backup, { create: true });
        const chunk = await (await dir.getFileHandle('000000.part', { create: true })).createWritable();
        await chunk.write(wavBytes(956, 956));
        await chunk.close();
      }
      const journal = await take.listed();
      journal.notes.backups.push({ dir: backup, file: 'host_rec1.wav', kind: 'wav' });
      journal.notes.backups.push({ dir: 'openmeet-backup-host-camera-1760000000000-xyz-abcd-pqr', file: 'host_rec1.mp4', kind: 'camera' });
      return journal;
    }

    it('is listed, with its commands, when the folder holds it', async () => {
      const folder = new DiskFolder();

      await saveRecoveredTake(await takeWithHostWav(true), asFolder(folder));

      const text = new TextDecoder().decode(folder.files.get('sync_rec1.json')!);
      expect(text).toContain('host_rec1.wav');
      expect(text).toContain('host_rec1.flac');
    });

    it.each([
      [0, false],
      [WAV_HEADER_BYTES, false],
      [WAV_HEADER_BYTES + 1, true],
    ])('is listed only when the folder holds more than a header: %i bytes', async (size, listed) => {
      const folder = new DiskFolder();
      folder.files.set('host_rec1.wav', new Uint8Array(size));

      await saveRecoveredTake(await takeWithHostWav(false), asFolder(folder));

      const text = new TextDecoder().decode(folder.files.get('sync_rec1.json')!);
      expect(text.includes('host_rec1.wav')).toBe(listed);
      expect(text.includes('host_rec1.flac')).toBe(listed);
    });

    it('is not listed, and has no command, when its backup could not be copied and the folder has no such file', async () => {
      const folder = new DiskFolder();
      const journal = await takeWithHostWav(false);

      const result = await saveRecoveredTake(journal, asFolder(folder));

      expect(result.files).toContainEqual({ name: 'host_rec1.wav', bytes: 0, source: 'failed', reason: 'backup unavailable' });
      expect(new TextDecoder().decode(folder.files.get('sync_rec1.json')!)).not.toContain('host_rec1.wav');
    });
  });

  it('gives a kept guest WAV whose header declares no audio the header its length calls for', async () => {
    // The closing page committed the folder's file whole, with the placeholder header.
    const take = await crashedTake({ 'guest_rec1.wav': 2 });
    const folder = new DiskFolder();
    folder.files.set('guest_rec1.wav', wavBytes(2454, 0));

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.files).toEqual([{ name: 'guest_rec1.wav', bytes: WAV_HEADER_BYTES + 2454, source: 'kept' }]);
    expect(folder.files.get('guest_rec1.wav')).toEqual(wavBytes(2454, 2454));
    expect(result.kept).toBeUndefined();
  });

  it('gives a kept host WAV the same repair, on the save path and when called for a resume', async () => {
    const backup = 'openmeet-backup-host-audio-1760000000000-xyz-abcd-pqr';
    const take = await crashedTake({ 'guest_rec1.mp4': 1 });
    const stored = await take.root.getDirectoryHandle(backup, { create: true });
    const chunk = await (await stored.getFileHandle('000000.part', { create: true })).createWritable();
    await chunk.write(wavBytes(956, 0));
    await chunk.close();
    const entry = { dir: backup, file: 'host_rec1.wav', kind: 'wav' as const };
    const journal = await take.listed();
    journal.notes.backups.push(entry);

    // The resume path copies the host's backups with this call alone.
    const resumed = new DiskFolder();
    resumed.files.set('host_rec1.wav', wavBytes(2454, 0));
    expect(await copyBackupInto(journal, asFolder(resumed), entry)).toEqual({
      name: 'host_rec1.wav',
      bytes: WAV_HEADER_BYTES + 2454,
      source: 'kept',
    });
    expect(resumed.files.get('host_rec1.wav')).toEqual(wavBytes(2454, 2454));

    const saved = new DiskFolder();
    saved.files.set('host_rec1.wav', wavBytes(2454, 0));
    const result = await saveRecoveredTake(journal, asFolder(saved));
    expect(result.files).toContainEqual({ name: 'host_rec1.wav', bytes: WAV_HEADER_BYTES + 2454, source: 'kept' });
    expect(saved.files.get('host_rec1.wav')).toEqual(wavBytes(2454, 2454));
    // Kept, as before the repair: the verdict of a file recorded on this computer.
    expect(reportIn(saved, 'sync_rec1.json').verification).toContainEqual(
      expect.objectContaining({ file: 'host_rec1.wav', bytes: WAV_HEADER_BYTES + 2454, status: 'complete' })
    );
  });

  it('declares only whole sample frames for a kept WAV that ends part-way through one', async () => {
    const take = await crashedTake({ 'guest_rec1.wav': 2 });
    const folder = new DiskFolder();
    folder.files.set('guest_rec1.wav', wavBytes(2456, 0));

    await saveRecoveredTake(await take.listed(), asFolder(folder));

    // 2456 bytes of mono 24-bit sound are 818 frames and two bytes of the next.
    expect(folder.files.get('guest_rec1.wav')).toEqual(wavBytes(2456, 2454));
  });

  it('leaves alone a kept WAV whose header is right, a kept .wav with no WAV header, and a kept .mp4', async () => {
    const take = await crashedTake({ 'guest_rec1.wav': 2, 'guest2_rec1.wav': 2, 'guest_rec1.mp4': 2 });
    const folder = new DiskFolder();
    const right = wavBytes(2454, 2454);
    // The header's bytes never landed: there is no format here to declare a length for.
    const headless = wavBytes(2454, 0).fill(0, 0, WAV_HEADER_BYTES);
    // An MP4 never starts like this; the name alone must keep the repair away from it.
    const video = wavBytes(2454, 0);
    folder.files.set('guest_rec1.wav', right);
    folder.files.set('guest2_rec1.wav', headless);
    folder.files.set('guest_rec1.mp4', video);

    const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

    expect(result.files.map((f) => [f.name, f.source])).toEqual([
      ['guest_rec1.wav', 'kept'],
      ['guest2_rec1.wav', 'kept'],
      ['guest_rec1.mp4', 'kept'],
    ]);
    // The sync file is the only thing the folder was opened to write.
    expect(folder.opened).toEqual(['sync_rec1.json']);
    expect(folder.files.get('guest_rec1.wav')).toBe(right);
    expect(folder.files.get('guest2_rec1.wav')).toBe(headless);
    expect(folder.files.get('guest_rec1.mp4')).toBe(video);
  });

  it('keeps a WAV as it is when the repair cannot be written', async () => {
    const cannotOpen = new DiskFolder();
    cannotOpen.locked.add('guest_rec1.wav');
    const cannotWrite = new DiskFolder();
    // No room for a single byte: the header write is refused.
    cannotWrite.room.set('guest_rec1.wav', 0);

    for (const folder of [cannotOpen, cannotWrite]) {
      const take = await crashedTake({ 'guest_rec1.wav': 2 });
      folder.files.set('guest_rec1.wav', wavBytes(2454, 0));

      const result = await saveRecoveredTake(await take.listed(), asFolder(folder));

      expect(result.files).toEqual([{ name: 'guest_rec1.wav', bytes: WAV_HEADER_BYTES + 2454, source: 'kept' }]);
      expect(folder.files.get('guest_rec1.wav')).toEqual(wavBytes(2454, 0));
    }
  });
});

describe('which host camera file reaches further, the one in the folder or the backup', () => {
  type Bytes = Uint8Array<ArrayBuffer>;
  const joined = (...parts: Bytes[]): Bytes => {
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    return all;
  };
  const u32 = (...values: number[]): Bytes => {
    const bytes = new Uint8Array(values.length * 4);
    values.forEach((v, i) => new DataView(bytes.buffer).setUint32(i * 4, v));
    return bytes;
  };
  const box = (type: string, ...content: Bytes[]): Bytes => {
    const body = joined(...content);
    return joined(u32(body.length + 8), new TextEncoder().encode(type) as Bytes, body);
  };

  /** `ftyp` and `moov`: each track's number and its units a second. Wide has 64-bit times, as Chrome writes them. */
  const header = (rates: [track: number, rate: number][], wide = true): Bytes => {
    const times = wide ? [0x01000000, 0, 0, 0, 0] : [0, 0, 0];
    return joined(
      box('ftyp', new Uint8Array(16)),
      box(
        'moov',
        ...rates.map(([track, rate]) =>
          box('trak', box('tkhd', u32(...times, track, 0, 0)), box('mdia', box('mdhd', u32(...times, rate, 0, 0))))
        )
      )
    );
  };
  const HEADER = header([[1, 1000]]);
  interface TrackRun {
    track?: number;
    start: number;
    samples?: number;
    sampleLength?: number;
    sampleSize?: number;
  }
  const moof = (runs: TrackRun[], { wide = true, lengths = true } = {}): Bytes =>
    box(
      'moof',
      box('mfhd', u32(0, 1)),
      ...runs.map(({ track = 1, start, samples = 2, sampleLength = 1000, sampleSize = 7 }) =>
        box(
          'traf',
          box('tfhd', u32(0, track)),
          box('tfdt', wide ? u32(0x01000000, 0, start) : u32(0, start)),
          // Data offset, first sample's flags, then each sample's length (when it has one) and size.
          box(
            'trun',
            u32(lengths ? 0x305 : 0x205, samples, 0, 0),
            ...Array.from({ length: samples }, () => (lengths ? u32(sampleLength, sampleSize) : u32(sampleSize)))
          )
        )
      )
    );
  const mdat = (size: number): Bytes => box('mdat', new Uint8Array(size));
  /** `n` fragments of 2000 units, each with `media` bytes of picture and sound. */
  const mp4 = (n: number, media: number, opts: { wide?: boolean; lengths?: boolean } = {}): Bytes =>
    joined(
      header([[1, 1000]], opts.wide),
      ...Array.from({ length: n }, (_, i) => joined(moof([{ start: i * 2000 }], opts), mdat(media)))
    );

  async function sourceAfterCopy(inFolder: Bytes, backup: Bytes, kind: 'camera' | 'wav' = 'camera') {
    const file = kind === 'wav' ? 'host_r.wav' : 'host_r.mp4';
    const root = new FakeDir('root');
    // In two pieces, the way a backup is stored.
    root.entries.set(BACKUP_DIR, backupDir(BACKUP_DIR, [backup.slice(0, 10), backup.slice(10)]));
    const { journal } = fakeJournal(notesWith(), {}, root);
    const folder = new DiskFolder();
    folder.files.set(file, inFolder);

    const result = await copyBackupInto(journal, folder as unknown as FsDirectoryHandle, { dir: BACKUP_DIR, file, kind });

    const stays = result.source === 'kept';
    expect(result).toEqual({ name: file, bytes: (stays ? inFolder : backup).length, source: stays ? 'kept' : 'backup' });
    expect(folder.opened).toEqual(stays ? [] : [file]);
    expect(folder.files.get(file)).toEqual(stays ? inFolder : backup);
    return result.source;
  }

  it('keeps the file in the folder when it holds more of the take, also when it is the smaller one', async () => {
    expect(await sourceAfterCopy(mp4(3, 100), mp4(2, 900))).toBe('kept');
  });

  it('copies the backup when it holds more of the take, also when it is the smaller one', async () => {
    expect(await sourceAfterCopy(mp4(2, 900), mp4(3, 100))).toBe('backup');
  });

  it('keeps the file in the folder when both reach equally far and the backup is larger', async () => {
    expect(await sourceAfterCopy(mp4(3, 100), mp4(3, 900))).toBe('kept');
  });

  it.each([
    ['its media', 1],
    ['its description', 900 + 8 + 1],
  ])('does not count a last fragment that is cut short in %s', async (_where, missing) => {
    const whole = mp4(3, 900);
    const cut = whole.slice(0, whole.length - missing);

    expect(await sourceAfterCopy(cut, mp4(3, 100))).toBe('backup');
    // What is left still counts: a backup of two fragments reaches no further.
    expect(await sourceAfterCopy(cut, mp4(2, 5000))).toBe('kept');
  });

  it('reads a file that is only a header as holding nothing', async () => {
    const onlyHeader = joined(HEADER, box('free', new Uint8Array(5000)));

    expect(await sourceAfterCopy(onlyHeader, mp4(1, 100))).toBe('backup');
    expect(await sourceAfterCopy(mp4(1, 100), onlyHeader)).toBe('kept');
  });

  it('counts how long the last fragment is, not only where it starts', async () => {
    const ending = (samples: number, media: number) => joined(mp4(1, 100), moof([{ start: 2000, samples }]), mdat(media));

    expect(await sourceAfterCopy(ending(3, 100), ending(2, 900))).toBe('kept');
    expect(await sourceAfterCopy(ending(2, 900), ending(3, 100))).toBe('backup');
  });

  describe('when one recorder wrote sound first and the other picture first', () => {
    // 499,200 units of sound at 48,000 a second are 10.4 s; 480,000 of picture at 30,000 are 16 s, after sound that stopped at 9 s.
    const soundFirst = joined(
      header([[1, 48000], [2, 30000]]),
      moof([{ track: 1, start: 384000, sampleLength: 57600 }, { track: 2, start: 240000, sampleLength: 36000 }]),
      mdat(900)
    );
    const pictureFirst = joined(
      header([[1, 30000], [2, 48000]]),
      moof([{ track: 1, start: 420000, sampleLength: 30000 }, { track: 2, start: 336000, sampleLength: 48000 }]),
      mdat(100)
    );

    it('copies the backup that reaches further in seconds', async () => {
      expect(await sourceAfterCopy(soundFirst, pictureFirst)).toBe('backup');
    });

    it('keeps the file in the folder that reaches further in seconds', async () => {
      expect(await sourceAfterCopy(pictureFirst, soundFirst)).toBe('kept');
    });
  });

  it('counts the picture of a last fragment whose sound has no samples', async () => {
    const tracks = header([[1, 48000], [2, 30000]]);
    const second = (n: number) =>
      moof([{ track: 1, start: n * 48000, sampleLength: 24000 }, { track: 2, start: n * 30000, sampleLength: 15000 }]);
    const noSound = { track: 1, start: 0, samples: 0 };
    const picture = { track: 2, start: 60000, sampleLength: 15000 };
    const endingWith = (...last: TrackRun[]) =>
      joined(tracks, second(0), mdat(100), second(1), mdat(100), moof(last), mdat(100));
    const two = joined(tracks, second(0), mdat(900), second(1), mdat(900));

    expect(await sourceAfterCopy(endingWith(noSound, picture), two)).toBe('kept');
    expect(await sourceAfterCopy(endingWith(picture, noSound), two)).toBe('kept');
  });

  it.each([
    ['is whole', joined(HEADER, mdat(5000))],
    ['is cut short in its media', joined(HEADER, mdat(5000)).slice(0, -1000)],
    ['has media of size 0, which means up to the end', joined(HEADER, u32(0), mdat(5000).slice(4))],
  ])('keeps an ordinary MP4 without fragments that is larger than the backup and %s', async (_what, ordinary) => {
    expect(await sourceAfterCopy(ordinary, mp4(2, 100))).toBe('kept');
  });

  it("does not read a sample's size as its length", async () => {
    const bigSamples = joined(HEADER, moof([{ start: 0, sampleSize: 900_000 }]), mdat(900));

    expect(await sourceAfterCopy(bigSamples, mp4(2, 100))).toBe('backup');
  });

  it('reads a 32-bit start time and a 64-bit one alike', async () => {
    const [narrow, wide] = [{ wide: false }, { wide: true }];

    expect(await sourceAfterCopy(mp4(3, 100, narrow), mp4(3, 900, wide))).toBe('kept');
    expect(await sourceAfterCopy(mp4(3, 100, wide), mp4(3, 900, narrow))).toBe('kept');
    expect(await sourceAfterCopy(mp4(2, 900, narrow), mp4(3, 100, wide))).toBe('backup');
    expect(await sourceAfterCopy(mp4(2, 900, wide), mp4(3, 100, narrow))).toBe('backup');
  });

  it.each([
    ['is no MP4', new Uint8Array(2000)],
    ['does not say how long its samples are', mp4(9, 100, { lengths: false })],
    ['has a fragment of a track its header does not name', joined(HEADER, moof([{ track: 2, start: 0 }]), mdat(1000))],
    ['has a last fragment without a track', joined(HEADER, moof([]), mdat(1000))],
    ['has a track with 0 units a second', joined(header([[1, 0]]), moof([{ start: 0 }]), mdat(1000))],
  ])('goes by size when one of the files %s', async (_what, unreadable) => {
    expect(await sourceAfterCopy(unreadable, mp4(1, 5000))).toBe('backup');
    expect(await sourceAfterCopy(unreadable, mp4(3, 10))).toBe('kept');
    expect(await sourceAfterCopy(mp4(1, 5000), unreadable)).toBe('kept');
    expect(await sourceAfterCopy(mp4(3, 10), unreadable)).toBe('backup');
  });

  it('goes by size when the folder gives a length and no bytes', async () => {
    const backup = mp4(3, 100);
    const root = new FakeDir('root');
    root.entries.set(BACKUP_DIR, backupDir(BACKUP_DIR, [backup]));
    const { journal } = fakeJournal(notesWith(), {}, root);
    const entry = { dir: BACKUP_DIR, file: 'host_r.mp4', kind: 'camera' as const };
    const sourceFor = async (size: number) =>
      (await copyBackupInto(journal, folderOf(fakeFolder({ 'host_r.mp4': { size } })), entry)).source;

    expect(await sourceFor(backup.length)).toBe('kept');
    expect(await sourceFor(backup.length - 1)).toBe('backup');
  });

  it('goes by size for the audio master, whatever its bytes look like', async () => {
    expect(await sourceAfterCopy(mp4(3, 100), mp4(2, 900), 'wav')).toBe('backup');
    expect(await sourceAfterCopy(mp4(2, 900), mp4(3, 100), 'wav')).toBe('kept');
  });

  describe('pictureless or missing pre-reload host camera', () => {
    const HOST_MISSING = 'The host’s recording from before the reload was not saved, or its file has no picture.';
    const onlyHeader = joined(HEADER, box('free', new Uint8Array(500)));

    async function saveHostCamera(
      backup: Bytes | null,
      inFolder?: Bytes,
      opts: { audioOnly?: true } = {}
    ) {
      const root = new FakeDir('root');
      if (backup) root.entries.set(BACKUP_DIR, backupDir(BACKUP_DIR, [backup]));
      const notes = notesWith({
        backups: [
          {
            dir: BACKUP_DIR,
            file: 'host_r.mp4',
            kind: 'camera',
            ...(opts.audioOnly ? { audioOnly: true } : {}),
          },
        ],
      });
      const { journal } = fakeJournal(notes, {}, root);
      const folder = new DiskFolder();
      if (inFolder) folder.files.set('host_r.mp4', inFolder);
      const result = await saveRecoveredTake(journal, folder as unknown as FsDirectoryHandle);
      const report = JSON.parse(new TextDecoder().decode(folder.files.get(result.json!)!)) as {
        integrity: string;
        warnings: string[];
        verification: { file: string; bytes: number; status: string; detail: string }[];
      };
      return { result, report };
    }

    it('marks a header-only host camera backup as noPicture and incomplete', async () => {
      const { result, report } = await saveHostCamera(onlyHeader);
      expect(result.files).toEqual([
        { name: 'host_r.mp4', bytes: onlyHeader.length, source: 'backup', noPicture: true },
      ]);
      expect(report.verification).toContainEqual(
        expect.objectContaining({ file: 'host_r.mp4', status: 'incomplete', detail: HOST_MISSING })
      );
      expect(report.integrity).not.toBe('Every file is complete.');
    });

    it('marks a header-only kept host camera file as noPicture', async () => {
      const { result, report } = await saveHostCamera(onlyHeader, onlyHeader);
      expect(result.files).toEqual([
        { name: 'host_r.mp4', bytes: onlyHeader.length, source: 'kept', noPicture: true },
      ]);
      expect(report.verification).toContainEqual(
        expect.objectContaining({ file: 'host_r.mp4', status: 'incomplete', detail: HOST_MISSING })
      );
    });

    it('does not mark a kept host camera with media as noPicture when the backup is header-only', async () => {
      const whole = mp4(1, 100);
      const { result, report } = await saveHostCamera(onlyHeader, whole);
      expect(result.files).toEqual([{ name: 'host_r.mp4', bytes: whole.length, source: 'kept' }]);
      expect(report.verification).toContainEqual(
        expect.objectContaining({ file: 'host_r.mp4', status: 'complete' })
      );
    });

    it('marks a failed host camera backup as noPicture and incomplete', async () => {
      const { result, report } = await saveHostCamera(null);
      expect(result.files).toEqual([
        { name: 'host_r.mp4', bytes: 0, source: 'failed', reason: 'backup unavailable' },
      ]);
      expect(report.verification).toContainEqual(
        expect.objectContaining({ file: 'host_r.mp4', status: 'incomplete', detail: HOST_MISSING })
      );
    });

    it('does not mark an audioOnly host camera as noPicture when header-only or failed', async () => {
      const headerOnly = await saveHostCamera(onlyHeader, undefined, { audioOnly: true });
      expect(headerOnly.result.files).toEqual([
        { name: 'host_r.mp4', bytes: onlyHeader.length, source: 'backup' },
      ]);
      expect(JSON.stringify(headerOnly.report)).not.toContain(HOST_MISSING);

      const failed = await saveHostCamera(null, undefined, { audioOnly: true });
      expect(failed.result.files).toEqual([
        { name: 'host_r.mp4', bytes: 0, source: 'failed', reason: 'backup unavailable' },
      ]);
      expect(JSON.stringify(failed.report)).not.toContain(HOST_MISSING);
    });

    it('does not mark a non-MP4 or unreadable host camera as noPicture', async () => {
      const unreadable = new TextEncoder().encode('not-an-mp4-bytes');
      const { result, report } = await saveHostCamera(unreadable);
      expect(result.files).toEqual([{ name: 'host_r.mp4', bytes: unreadable.length, source: 'backup' }]);
      expect(JSON.stringify(report)).not.toContain(HOST_MISSING);
    });
  });
});

describe('saveRecoveredTake: a take that had been resumed', () => {
  const LATER_CAM = 'openmeet-backup-host-1700000090000-abc-defg-hij';
  const LATER_WAV = 'openmeet-backup-host-audio-1700000090000-abc-defg-hij';
  /** The report of a take with two host parts; `gone` are the backups the browser no longer has. */
  async function saved(gone: string[] = []) {
    const notes = notesWith({
      backups: [
        { dir: HOST_CAM, file: 'host_r.mp4', kind: 'camera' },
        { dir: HOST_WAV, file: 'host_r.wav', kind: 'wav' },
        { dir: LATER_CAM, file: 'host_r_resumed.mp4', kind: 'camera', offsetMs: 90_000 },
        { dir: LATER_WAV, file: 'host_r_resumed.wav', kind: 'wav', offsetMs: 90_000 },
      ],
    });
    const root = new FakeDir('root');
    for (const { dir } of notes.backups) {
      if (!gone.includes(dir)) root.entries.set(dir, backupDir(dir, [new Uint8Array(100)]));
    }
    const { journal } = fakeJournal(notes, {}, root);
    const folder = new DiskFolder();
    const result = await saveRecoveredTake(journal, folder as unknown as FsDirectoryHandle);
    return JSON.parse(new TextDecoder().decode(folder.files.get(result.json!)!)) as {
      files: { host: string };
      audioMasters: { host: string | null };
      combine: { host?: string };
      hostParts: { file: string; offsetMs: number; kind: string }[];
      warnings: string[];
      verification: { file: string; status: string; detail: string }[];
    };
  }

  it('lists every part of the host with its own offset', async () => {
    const report = await saved();
    expect(report.files.host).toBe('host_r.mp4');
    expect(report.hostParts).toEqual([
      { file: 'host_r.mp4', offsetMs: 0, kind: 'camera' },
      { file: 'host_r.wav', offsetMs: 0, kind: 'wav' },
      { file: 'host_r_resumed.mp4', offsetMs: 90_000, kind: 'camera' },
      { file: 'host_r_resumed.wav', offsetMs: 90_000, kind: 'wav' },
    ]);
    expect(report.verification.map((v) => [v.file, v.status])).toEqual([
      ['host_r.mp4', 'complete'],
      ['host_r.wav', 'complete'],
      ['host_r_resumed.mp4', 'complete'],
      ['host_r_resumed.wav', 'complete'],
    ]);
    expect(report.warnings).toContain(
      "This recording continued after a browser reload, so the host's own track is in more than one file. " +
        "Each one's offset from the start is in hostParts."
    );
  });

  it('pairs the camera file with the audio of the same part', async () => {
    const report = await saved();
    expect(report.audioMasters.host).toBe('host_r.wav');
    expect(report.combine.host).toContain('-i "host_r.mp4" -i "host_r.wav"');
  });

  it('does not pair the camera file with the audio of a later part when its own is gone', async () => {
    const report = await saved([HOST_WAV]);
    expect(report.combine.host).toBeUndefined();
    expect(report.audioMasters.host).toBeNull();
    // That later audio is still listed, with its own start.
    expect(report.hostParts).toContainEqual({ file: 'host_r_resumed.wav', offsetMs: 90_000, kind: 'wav' });
    expect(report.verification.map((v) => v.file)).toContain('host_r_resumed.wav');
  });

  it('says that a later camera part is not there, and lists no audio file that is not', async () => {
    const report = await saved([LATER_CAM, LATER_WAV]);
    expect(report.verification.map((v) => [v.file, v.status])).toEqual([
      ['host_r.mp4', 'complete'],
      ['host_r.wav', 'complete'],
      ['host_r_resumed.mp4', 'incomplete'],
    ]);
  });
});

describe('the record of who was told, in a take saved from its crash copy', () => {
  it('lists each guest whose camera channel had been bound, and no times', async () => {
    const notes = notesWith({
      files: [
        // Opened at Record and never bound: no guest's channel reached it.
        { file: 'guest_r.mp4', kind: 'camera', slot: 0 },
        { file: 'guest2_r.mp4', kind: 'camera', slot: 1, key: 'K2', who: 'Bob' },
        { file: 'guest2_r.wav', kind: 'wav', slot: 1, key: 'K2', who: 'Bob' },
        { file: 'guest_screen_r.mp4', kind: 'screen', segment: 1, who: 'Cam' },
      ],
    });
    const { journal } = fakeJournal(notes, { 'guest2_r.mp4': { parts: [part(0, 3)] } });
    const folder = fakeFolder();

    const result = await saveRecoveredTake(journal, folderOf(folder));

    expect(result.json).toBe('sync_rec-1.json');
    const notice = JSON.parse(
      new TextDecoder().decode(folder.written.get('sync_rec-1.json')!.data)
    ).recordingNotice;
    expect(notice.fromCrashCopy).toEqual([{ name: 'Bob', file: 'guest2_r.mp4' }]);
    expect(notice.people).toEqual([]);
    expect('announcedAtMs' in notice).toBe(false);
    expect(notice.note).toContain('keeps no record of who was told');
  });
});

describe('FLAC commands in a take saved from its crash copy', () => {
  it("lists the host's audio master from the notes and the guest's rebuilt one", async () => {
    const notes = notesWith({
      files: [
        { file: 'guest_r.mp4', kind: 'camera', slot: 0 },
        { file: 'guest_r.wav', kind: 'wav', slot: 0 },
      ],
      backups: [{ dir: HOST_WAV, file: 'host_r.wav', kind: 'wav' }],
    });
    const { journal } = fakeJournal(notes, {
      'guest_r.mp4': { parts: [part(0, 3)] },
      'guest_r.wav': { parts: [part(0, 44)] },
    });
    const folder = fakeFolder({ 'host_r.wav': { size: 1000 } });

    await saveRecoveredTake(journal, folderOf(folder));

    const json = JSON.parse(new TextDecoder().decode(folder.written.get('sync_rec-1.json')!.data)) as {
      flac: { files: { file: string; encode: string }[] };
    };
    expect(json.flac.files.map((f) => f.file)).toEqual(['host_r.wav', 'guest_r.wav']);
    expect(json.flac.files[1]?.encode).toBe('ffmpeg -i "guest_r.wav" -c:a flac "guest_r.flac"');
  });
});

describe('saveRecoveredTake: the clock section of a take saved from its crash copy', () => {
  it('says when the estimate was taken, and nothing about movement', async () => {
    const start = 1_700_000_000_000;
    const notes = notesWith({
      hostStartMs: start,
      files: [
        {
          file: 'guest_r.mp4',
          kind: 'camera',
          slot: 0,
          who: 'Bob',
          guestStartHostMs: start + 1500,
          rttMs: 42,
          clockAtMs: start + 1700,
        },
      ],
    });
    const { journal } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } });
    const folder = fakeFolder();

    await saveRecoveredTake(journal, folderOf(folder));

    const json = JSON.parse(new TextDecoder().decode(folder.written.get('sync_rec-1.json')!.data));
    expect(json.clock.guests).toEqual([
      { slot: 0, name: 'Bob', file: 'guest_r.mp4', start: { offsetMs: 1500, rttMs: 42, measuredAtMs: 1700 } },
    ]);
  });
});

describe('The program file command in a take saved from its crash copy', () => {
  it('names the host camera backup and the guest camera file in one command', async () => {
    const start = 1_700_000_000_000;
    const notes = notesWith({
      hostStartMs: start,
      files: [{ file: 'guest_r.mp4', kind: 'camera', slot: 0, guestStartHostMs: start + 1500 }],
      backups: [{ dir: HOST_CAM, file: 'host_r.mp4', kind: 'camera' }],
    });
    const root = new FakeDir('root');
    root.entries.set(HOST_CAM, backupDir(HOST_CAM, [new Uint8Array(10)]));
    const { journal } = fakeJournal(notes, { 'guest_r.mp4': { parts: [part(0, 3)] } }, root);
    const folder = fakeFolder();

    await saveRecoveredTake(journal, folderOf(folder));

    const json = JSON.parse(new TextDecoder().decode(folder.written.get('sync_rec-1.json')!.data)) as {
      program: { cmd: string; video: string[] };
    };
    expect(json.program.video).toEqual(['host_r.mp4', 'guest_r.mp4']);
    expect(json.program.cmd).toContain('-i "host_r.mp4" -i "guest_r.mp4"');
    expect(json.program.cmd).toContain('tpad=start_duration=1.500[v1]');
  });
});
