import {
  DC_BUFFERED_HIGH_WATERMARK,
  DC_BUFFERED_LOW_WATERMARK,
  DC_MAX_MESSAGE_BYTES,
  recordingChannelKind,
  type ChunkAck,
} from '@openmeet/protocol';
import { flacCheckCmd, flacCmd, integrityVerdict, sanitizeText } from '@/lib/sync-report';
import { findBackups, markDelivered, parseBackupName, type BackupName } from '@/lib/backup-recorder';
import { MAX_SHARED_FILE_BYTES, SHARED_FILE_ID, sharedFileName } from '@/lib/shared-file';
import { ChunkReceiver } from '@/lib/chunk-receiver';
import { ChunkSender } from '@/lib/chunk-sender';
import { DiskFullError, FileWriter, type FsDirectoryHandle } from '@/lib/fs-writer';
import { writeTakeSidecars } from './recording-controller';

/** One backup on its way from a guest to the host, as either side shows it. */
export interface BackupTransfer {
  /** A backup's file name on the sender's device, or the id a picked file's sender made for it: unique per transfer. */
  id: string;
  kind: BackupName['kind'] | 'file';
  size: number;
  /** offered: waiting for the host. stalled: the connection dropped part-way. */
  status: 'offered' | 'active' | 'stalled' | 'saved' | 'failed';
  /** A whole number, so progress is at most a hundred renders per file. */
  percent: number;
  /** Host only: who is sending it. */
  from?: string;
  /** Host only: it failed because the disk filled up. */
  diskFull?: boolean;
  /** Sender only: the host pressed Not now. The status is `failed`, as the copy is not with the host. */
  declined?: true;
  /**
   * A file a participant picked to send (`kind: 'file'`) only. On the host:
   * the name it gets in the recording folder. On its sender: its own name.
   */
  name?: string;
  /** Host only: the folder a saved transfer was written to. */
  folderName?: string;
}

/** Where the latest send of each backup stands, by its id. A picked file is no backup. */
export function latestBackupStatuses(transfers: readonly BackupTransfer[]): Map<string, BackupTransfer['status']> {
  return new Map(transfers.filter((t) => t.kind !== 'file').map((t) => [t.id, t.status]));
}

/** The name a returned backup gets in the host's recording folder. */
export function returnedBackupName(backup: BackupName, from: string | null): string {
  let who = (from ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  who = [...who].slice(0, 40).join('');
  if (!who) who = 'guest';
  const stamp = new Date(backup.startedMs).toISOString().replace(/[-:.]/g, '');
  return `${backup.solo ? 'solo' : 'backup'}_${who}_${backup.kind}_${stamp}.${backup.ext}`;
}

const FLAC_BACKUP_NOTE =
  'Optional. encode writes a FLAC beside this WAV: the same samples in a file that is usually smaller. check decodes both ' +
  'and prints two MD5 lines. When the two lines are the same the FLAC holds every sample of the WAV, and ' +
  'only then is it safe to delete the WAV; when they differ, or ffmpeg prints an error, keep the WAV and ' +
  'encode again.';

/** The JSON note written beside a verified returned backup. */
export function buildBackupNote(note: {
  file: string; // its name in the host's folder
  backupOf: string; // its name on the sender's device
  backup: BackupName;
  from: string;
  sizeBytes: number;
  sha256Sent: string;
  sha256Written: string;
}): string {
  const fromClean = [...sanitizeText(note.from).trim()].slice(0, 64).join('');
  const alone = note.backup.solo === true;
  const alignment = alone
    ? 'Recorded by the participant on their own, with nobody else in the room. It belongs to no take and has no sync file: line it up with other recordings by audio waveform.'
    : note.backup.kind === 'screen'
      ? "This is the sharer's backup of one screen segment. It holds the same recording as the live segment, so that segment's offset in the take's sync file applies when the segment is listed there."
      : "This is the participant's own backup copy, from a separate recorder that started at its own instant. The offsets in the take's sync file do not apply to it: align it by audio waveform.";

  const obj = {
    file: note.file,
    backupOf: note.backupOf,
    kind: note.backup.kind,
    room: note.backup.room,
    ...(alone ? { recordedAlone: true } : {}),
    from: fromClean,
    sizeBytes: note.sizeBytes,
    sha256: note.sha256Written,
    integrity: integrityVerdict(note.sha256Sent, note.sha256Written).text,
    startedUnixMs: note.backup.startedMs,
    startedUnixMsNote: alone
      ? "Read from the sender's device clock when their recording started."
      : "Read from the sender's device clock, not measured against the host's. Compare it with timeline.hostStartUnixMs in a take's sync file to tell which take this belongs to.",
    alignment,
    // Only a WAV has a lossless copy to make: a camera or a screen backup is an MP4.
    ...(note.backup.kind === 'audio'
      ? { flac: { note: FLAC_BACKUP_NOTE, encode: flacCmd(note.file), check: flacCheckCmd(note.file) } }
      : {}),
    generatedBy: 'openMeet',
  };

  return JSON.stringify(obj, null, 2);
}

/** Offers one participant may have waiting for the host's answer at a time. */
export const MAX_BACKUP_OFFERS_PER_PEER = 8;

function say(channel: RTCDataChannel, json: string): void {
  if (channel.readyState !== 'open') return;
  try {
    channel.send(json);
  } catch {
    // Channel closed or broke between ready check and send.
  }
}

// "This tab holds none of it" — the answer to an offer this tab will not take
// and to a resume query for a transfer it does not have.
const NO_COPY = JSON.stringify({
  type: 'recording-finalized',
  recordingId: '',
  totalBytes: 0,
  sha256: '',
});

// Said before NO_COPY when the host puts an offer off. A page that does not know it reads only NO_COPY.
const LATER = JSON.stringify({ type: 'backup-declined' });

function turnAway(channel: RTCDataChannel): void {
  say(channel, NO_COPY);
  try {
    channel.close();
  } catch {
    // Channel already closed.
  }
}

// Returns the parsed control message when data is a string containing "type".
// A chunk header never contains a "type" key, so this runs for every 64 KiB
// fragment but parses only control frames.
function control(data: unknown): Record<string, unknown> | null {
  if (typeof data !== 'string' || !data.includes('"type"')) return null;
  try {
    const parsed = JSON.parse(data) as unknown;
    if (typeof parsed === 'object' && parsed !== null) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Plain text or corrupted frame.
  }
  return null;
}

/** Tell a sender this tab will not take its backup, so it stops waiting. */
export function refuseBackup(channel: RTCDataChannel): void {
  channel.onmessage = () => turnAway(channel);
}

interface BackupRecord {
  item: BackupTransfer;
  /** null for a file a participant picked to send: it belongs to no take. */
  backup: BackupName | null;
  peerId: string;
  channel: RTCDataChannel;
  key: string;
  dir?: FsDirectoryHandle | undefined;
  file?: string | undefined;
  writer?: FileWriter | undefined;
  receiver?: ChunkReceiver | undefined;
  /** A finalize is running: the file is being closed and checked. */
  closing: boolean;
  /** The verdict already sent, so a sender that asks again gets it again. */
  verdict?: string | undefined;
  /** Every write routed so far: a resume answer must not name an offset short of the file. */
  pending: Promise<void>;
}

// A guest's backup is never deleted automatically, so it comes back, and
// opening a name that exists would replace a file the host already has.
async function freeName(dir: FsDirectoryHandle, name: string): Promise<string> {
  const dot = name.lastIndexOf('.');
  const stem = dot === -1 ? name : name.slice(0, dot);
  const ext = dot === -1 ? '' : name.slice(dot);
  for (let i = 1; i <= 99; i++) {
    const candidate = i === 1 ? name : `${stem}_${i}${ext}`;
    try {
      await dir.getFileHandle(candidate);
    } catch (e) {
      if ((e as { name?: string }).name === 'NotFoundError') return candidate;
      throw e;
    }
  }
  throw new Error('Too many copies of this backup in the folder.');
}

/**
 * Whether `error`, from opening a file in `dir`, means that the folder is gone
 * or may not be written to any more. Not TypeMismatchError: a subfolder with
 * the file's name says nothing about the folder.
 */
async function folderGone(dir: FsDirectoryHandle, error: unknown): Promise<boolean> {
  const name = (error as { name?: string }).name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return true;
  if (name !== 'NotFoundError' && name !== 'InvalidStateError') return false;
  // A file name too long for the disk gives these two as well, and that name
  // comes from another participant, so the folder itself is asked.
  if (!dir.values) return true;
  try {
    await dir.values()[Symbol.asyncIterator]().next();
    return false;
  } catch {
    return true;
  }
}

/** Offers the host said yes to that wait again, because `error` says the folder cannot take them. */
export interface PutBack {
  error: unknown;
  offers: BackupTransfer[];
}

/** Host side: every backup offered to this tab, from the offer to the verdict. */
export class BackupIntake {
  private readonly room: string;
  private readonly onChange: (items: BackupTransfer[]) => void;
  private readonly records = new Map<string, BackupRecord>();
  // The tail of the file-opening work of every Save so far: one Save's probes
  // must finish before the next one chooses names.
  private opening: Promise<unknown> = Promise.resolve();

  constructor(opts: { room: string; onChange: (items: BackupTransfer[]) => void }) {
    this.room = opts.room;
    this.onChange = opts.onChange;
  }

  private emit(): void {
    this.onChange(Array.from(this.records.values(), (r) => r.item));
  }

  /** A `backup#<name>` channel arrived from a participant. */
  offer(channel: RTCDataChannel, from: { peerId: string; name: string | null }): void {
    const id = recordingChannelKind(channel.label).key ?? '';
    const backup = parseBackupName(id);
    // A key that is not a backup's name has to be the id of a picked file.
    if (backup ? backup.room !== this.room : !SHARED_FILE_ID.test(id)) {
      refuseBackup(channel);
      return;
    }

    channel.binaryType = 'arraybuffer';
    channel.onmessage = (ev: { data: unknown }) => {
      void this.onMessage(id, backup, channel, from, ev.data).catch(() => {});
    };
    channel.onclose = () => this.onClose(id, channel);
  }

  private async onMessage(
    id: string,
    backup: BackupName | null,
    channel: RTCDataChannel,
    from: { peerId: string; name: string | null },
    data: unknown
  ): Promise<void> {
    const msg = control(data);
    if (msg?.type === 'backup_offer') {
      await this.handleOffer(id, backup, channel, from, msg.size, msg.key, msg.name);
      return;
    }
    if (msg?.type === 'resume_query') {
      const record = this.records.get(id);
      if (!record?.receiver) {
        // This tab holds none of this backup: frames on this channel are gone.
        say(channel, NO_COPY);
        return;
      }
      // Only the sender that created the record may move it: a channel that
      // merely guesses the label would otherwise take over the transfer.
      if (msg.key !== record.key) {
        turnAway(channel);
        return;
      }
      if (record.channel !== channel) {
        // The same backup on a rebuilt connection. Move it before the old
        // channel closes, so its close event is not read as this record's.
        const previous = record.channel;
        record.channel = channel;
        turnAway(previous);
      }
      // The receiver hashes and counts a chunk only after its write resolves,
      // so with writes queued it would report an offset short of the bytes on
      // disk and refuse the sender's honest next chunk as out of order.
      await record.pending;
      // Fall through: the receiver answers with where it actually stands.
    }

    const record = this.records.get(id);
    const receiver = record?.receiver;
    if (!record || !receiver || record.channel !== channel) return;
    const handled = receiver.handleMessage(data as string | ArrayBuffer);
    // Not just this message's write: one that returned without writing must
    // not make a later resume answer look settled while an earlier write runs.
    record.pending = Promise.all([record.pending, handled]).then(
      () => undefined,
      () => undefined
    );
    await handled;
    if (record.receiver !== receiver) return;

    if (record.verdict) {
      // Saved: a sender that asked again because the first answer died with
      // its connection gets the verdict, not a resume offset.
      say(record.channel, record.verdict);
      return;
    }
    if (receiver.isAbandoned) {
      await this.failRecord(record);
      return;
    }
    if (receiver.receivedFinalized) {
      await this.finish(record, receiver);
      return;
    }
    const percent = Math.min(99, Math.floor((receiver.bytesWritten * 100) / record.item.size));
    // A write that was queued before the connection dropped settles after
    // `stalled` was shown: it may move the percent, never the status.
    const status = record.channel.readyState === 'open' ? 'active' : record.item.status;
    if (percent !== record.item.percent || status !== record.item.status) {
      record.item = { ...record.item, status, percent };
      this.emit();
    }
  }

  /** The sender says everything it sent has arrived: close, verify, and say what was saved. */
  private async finish(record: BackupRecord, receiver: ChunkReceiver): Promise<void> {
    if (record.closing) return;
    record.closing = true;
    try {
      await record.writer?.close();
    } catch (e) {
      record.closing = false;
      await this.failRecord(record, e);
      return;
    }
    // Both are final only once every queued write has finished: the receiver
    // hashes and counts a chunk after its write resolves, never before.
    const written = await receiver.digestHex();
    // The sender may have given up while the file was closing: the record was
    // failed and its receiver dropped, and its verdict is no longer this one's.
    if (record.receiver !== receiver) return;
    if (receiver.bytesWritten !== record.item.size || receiver.senderSha256 !== written) {
      await this.failRecord(record);
      return;
    }

    const id = record.item.id;
    const file = record.file ?? receiver.fileName;
    const backup = record.backup;
    // The note says how to line a backup up with its take; a picked file has no take.
    if (backup) {
      let content = '';
      try {
        content = buildBackupNote({
          file,
          backupOf: id,
          backup,
          from: record.item.from ?? 'Guest',
          sizeBytes: receiver.bytesWritten,
          sha256Sent: receiver.senderSha256 ?? '',
          sha256Written: written,
        });
      } catch {
        // A note that cannot be built must not fail a verified backup.
      }
      if (record.dir) {
        await writeTakeSidecars(record.dir, [{ name: file.replace(/\.[^.]+$/, '.json'), content }]);
      }
    }

    // The file is closed; the receiver stays so a later resume_query is answered.
    record.writer = undefined;
    const verdict = JSON.stringify({
      type: 'recording-finalized',
      recordingId: id,
      totalBytes: receiver.bytesWritten,
      sha256: written,
    });
    record.verdict = verdict;
    say(record.channel, verdict);
    record.item = {
      ...record.item,
      status: 'saved',
      percent: 100,
      folderName: record.dir?.name || 'your folder',
    };
    this.emit();
  }

  private async handleOffer(
    id: string,
    backup: BackupName | null,
    channel: RTCDataChannel,
    from: { peerId: string; name: string | null },
    size: unknown,
    key: unknown,
    name: unknown
  ): Promise<void> {
    if (!Number.isSafeInteger(size) || (size as number) <= 0) {
      turnAway(channel);
      return;
    }
    if (typeof key !== 'string' || key.length < 1 || key.length > 64) {
      turnAway(channel);
      return;
    }
    // A picked file is named by its sender and will be opened on the host's
    // computer: its type has to be one this app passes on, and its size
    // within the limit, before the host is asked anything.
    const target = backup ? undefined : sharedFileName(name, from.name);
    if (target === null || (!backup && (size as number) > MAX_SHARED_FILE_BYTES)) {
      turnAway(channel);
      return;
    }

    const old = this.records.get(id);
    // Another key may only take a name that holds nothing: a waiting offer whose channel is
    // gone, or a record that already failed. An accepted backup has a file on the host's
    // disk, and only the key that created it may restart it; a failed one protects nothing
    // (its file was ended), so the same name may be offered again by a sender that reloaded.
    if (
      old &&
      old.key !== key &&
      old.item.status !== 'failed' &&
      (old.item.status !== 'offered' || old.channel.readyState === 'open')
    ) {
      turnAway(channel);
      return;
    }

    const clean = sanitizeText(from.name ?? '').trim();
    const hasVisible = /[^\p{Cf}\p{Z}\p{Cc}]/u.test(clean);
    const who = hasVisible ? [...clean].slice(0, 64).join('') : 'Guest';

    let waitingCount = 0;
    for (const r of this.records.values()) {
      if (r !== old && r.peerId === from.peerId && r.item.status === 'offered') {
        waitingCount++;
      }
    }
    if (waitingCount >= MAX_BACKUP_OFFERS_PER_PEER) {
      turnAway(channel);
      return;
    }

    if (old && old.item.status === 'offered') {
      const previous = old.channel;
      // The sender repeats an offer on the connection that already holds it:
      // the host has read that size and name, so neither may change under it.
      if (previous === channel) return;
      old.channel = channel;
      old.peerId = from.peerId;
      old.key = key;
      old.item = { ...old.item, size: size as number, from: who };
      this.emit();
      turnAway(previous);
      return;
    }

    const item: BackupTransfer = {
      id,
      kind: backup ? backup.kind : 'file',
      size: size as number,
      status: 'offered',
      percent: 0,
      from: who,
      ...(target ? { name: target } : {}),
    };
    const newRecord: BackupRecord = {
      item,
      backup,
      peerId: from.peerId,
      channel,
      key,
      closing: false,
      pending: Promise.resolve(),
    };
    this.records.set(id, newRecord);
    this.emit();

    if (old) {
      if (old.channel !== channel) {
        turnAway(old.channel);
      }
      await this.endRecordFile(old);
    }
  }

  /**
   * The host said yes to the offers it was shown: open a file for each. Never
   * throws. Answers only when the folder is gone, with the offers that wait for another one.
   */
  async accept(dir: FsDirectoryHandle, shown: readonly BackupTransfer[]): Promise<PutBack | undefined> {
    const waiting: BackupRecord[] = [];
    for (const record of this.records.values()) {
      if (record.item.status === 'offered' && shown.includes(record.item)) {
        record.item = { ...record.item, status: 'active' };
        waiting.push(record);
      }
    }
    if (waiting.length === 0) return;
    this.emit();

    // One Save's files open one after another. A second Save that lands while
    // this one is still probing names would pick the same free name, and the
    // record it replaces would remove the file the other just opened.
    const opened = this.opening.then(() => this.open(waiting, dir));
    this.opening = opened;
    return opened;
  }

  private async open(waiting: BackupRecord[], dir: FsDirectoryHandle): Promise<PutBack | undefined> {
    let putBack: PutBack | undefined;
    for (const record of waiting) {
      // A new offer for the same backup replaces its record in the map. The
      // replaced record must not get a file or a "go" for the host's yes.
      if (this.records.get(record.item.id) !== record) continue;
      try {
        const candidate = record.backup
          ? returnedBackupName(record.backup, record.item.from ?? null)
          : (record.item.name ?? '');
        const name = await freeName(dir, candidate);
        const writer = new FileWriter();
        try {
          await writer.openIn(dir, name);
        } catch (e) {
          // openIn creates the file before it opens a writable, so a folder
          // that refuses the writable would keep an empty file the host never
          // asked for.
          await dir.removeEntry?.(name).catch(() => {});
          throw e;
        }
        record.dir = dir;
        record.file = writer.fileName;
        record.writer = writer;
        // The folder may have numbered the name; the host is shown the one that exists.
        if (!record.backup) record.item = { ...record.item, name: writer.fileName };
        if (this.records.get(record.item.id) !== record) {
          await this.endRecordFile(record);
          continue;
        }
        const receiver = new ChunkReceiver({
          recordingId: record.item.id,
          writer,
          maxBytes: record.item.size,
          // Reads the record each time, so replies follow a replaced channel.
          sendControl: (json) => say(record.channel, json),
          onError: (e) => {
            if (record.receiver === receiver) void this.failRecord(record, e);
          },
        });
        record.receiver = receiver;
        say(
          record.channel,
          JSON.stringify({
            type: 'resume_offset',
            recordingId: record.item.id,
            lastByte: 0,
            lastIdx: -1,
          })
        );
      } catch (e) {
        const gone = await folderGone(dir, e);
        // The failure is not this accept's to answer when a new offer replaced
        // the record: its channel now says the sender started over.
        if (this.records.get(record.item.id) !== record) {
          await this.endRecordFile(record);
          continue;
        }
        if (gone) {
          putBack ??= { error: e, offers: [] };
          if (record.channel.readyState === 'open') {
            record.item = { ...record.item, status: 'offered' };
            putBack.offers.push(record.item);
          } else {
            // Its sender left meanwhile, and a waiting offer goes with its sender.
            this.records.delete(record.item.id);
          }
          this.emit();
          continue;
        }
        await this.failRecord(record);
      }
    }
    return putBack;
  }

  private async failRecord(record: BackupRecord, error?: unknown): Promise<void> {
    if (record.item.status === 'saved' || record.item.status === 'failed') return;
    record.item =
      error instanceof DiskFullError
        ? { ...record.item, status: 'failed', diskFull: true }
        : { ...record.item, status: 'failed' };
    this.emit();
    turnAway(record.channel);
    await this.endRecordFile(record);
  }

  private async endRecordFile(record: BackupRecord): Promise<void> {
    const writer = record.writer;
    const dir = record.dir;
    const file = record.file;
    record.writer = undefined;
    record.dir = undefined;
    record.file = undefined;
    record.receiver = undefined;
    await writer?.close().catch(() => {});
    // The bytes that reached the file decide, not the receiver's count: a
    // receiver that refuses stops counting writes that were already queued.
    const arrived = writer?.size ?? 0;
    // A transfer that wrote nothing leaves an empty file nobody asked for; a
    // partial one is kept, and only a verified one gets a note. A picked file
    // is all or nothing: part of a document is of no use, and one that failed
    // its check must not stay in the folder under its name.
    if (writer && file && dir?.removeEntry && (arrived === 0 || !record.backup)) {
      await dir.removeEntry(file).catch(() => {});
    }
  }

  private onClose(id: string, channel: RTCDataChannel): void {
    const record = this.records.get(id);
    if (!record || record.channel !== channel) return;
    if (record.item.status === 'offered') {
      this.records.delete(id);
      this.emit();
      return;
    }
    if (record.item.status === 'active' && !record.closing) {
      record.item = { ...record.item, status: 'stalled' };
      this.emit();
    }
  }

  /**
   * The host put waiting offers off, every one of them or only the ones
   * in `only`: answer and drop each.
   */
  decline(only?: readonly BackupTransfer[]): void {
    for (const [id, record] of this.records) {
      if (record.item.status === 'offered' && (!only || only.includes(record.item))) {
        this.records.delete(id);
        say(record.channel, LATER);
        turnAway(record.channel);
      }
    }
    this.emit();
  }

  /**
   * The host ended a transfer that is still running: answer its sender, close
   * its channel and keep what arrived of a backup; a picked file is removed
   * whole. Any other record is left alone.
   */
  stop(id: string): void {
    const record = this.records.get(id);
    if (!record || record.item.status !== 'active') return;
    void this.failRecord(record);
  }

  /**
   * The host gave up on a transfer that is dead: drop the record so its name
   * can be offered again, and take back a file that holds nothing. A transfer
   * that is still moving keeps its record.
   */
  async dismiss(id: string): Promise<void> {
    const record = this.records.get(id);
    if (!record) return;
    if (record.item.status !== 'stalled' && record.item.status !== 'failed') return;
    this.records.delete(id);
    this.emit();
    await this.endRecordFile(record);
  }

  /** Leaving the room: close every open file. */
  async close(): Promise<void> {
    await Promise.allSettled(
      Array.from(this.records.values(), (r) =>
        // A record mid-finalize owns its file: finish() closes and checks it.
        r.closing ? r.writer?.close() : this.endRecordFile(r)
      )
    );
  }
}

/** How much of the file is read and handed to the sender at a time. */
export const BACKUP_READ_BYTES = 1024 * 1024;

// How often a waiting send looks again.
const POLL_MS = 200;

/** Guest side: one leftover backup on its way to the host. */
export class BackupSend {
  private readonly opts: {
    file: File;
    shared?: boolean | undefined;
    onChange?: (() => void) | undefined;
    after?: Promise<unknown> | undefined;
    hold?: (() => boolean) | undefined;
  };
  // One key per item, kept for as long as the item lives: it is what lets the
  // host read a repeated offer on a rebuilt connection as the same sender, and
  // what turns another participant's offer for the same name away.
  private readonly key = crypto.randomUUID();
  private readonly id: string;
  private current: BackupTransfer;
  private sender: ChunkSender | null = null;
  private channel: RTCDataChannel | null = null;
  // The host has answered on the current channel. A replacement channel is dead
  // air until it does: its queue holds fragments the old one never carried.
  private ready = false;
  private paused = false;
  private started = false;
  // Every slice of the file has been handed to the sender. Until then a
  // verdict cannot be about a file this side never sent.
  private sentAll = false;
  private finished = false;
  private settleDone: (result: 'saved' | 'failed') => void = () => {};
  readonly done: Promise<'saved' | 'failed'>;

  constructor(opts: {
    file: File;
    /**
     * A file the person picked to send the host, not a backup: it gets an
     * id made here and names itself in its offer.
     */
    shared?: boolean;
    onChange?: () => void;
    /** Sends go one at a time: this one starts reading once `after` settles. */
    after?: Promise<unknown>;
    /** True while a take is recording here: the transfer waits for it to end. */
    hold?: () => boolean;
  }) {
    this.opts = opts;
    this.id = opts.shared ? `file-${crypto.randomUUID()}` : opts.file.name;
    this.current = {
      id: this.id,
      kind: opts.shared ? 'file' : (parseBackupName(opts.file.name)?.kind ?? 'camera'),
      size: opts.file.size,
      status: 'offered',
      percent: 0,
      ...(opts.shared ? { name: opts.file.name } : {}),
    };
    this.done = new Promise((resolve) => {
      this.settleDone = resolve;
    });
  }

  /** What to show for this send. A new object whenever it changes. */
  get item(): BackupTransfer {
    return this.current;
  }

  get settled(): boolean {
    return this.finished;
  }

  /** The channel to the host for this file. A replacement may be attached after a reconnect. */
  attach(channel: RTCDataChannel): void {
    if (this.finished) {
      try {
        channel.close();
      } catch {
        // Already closed.
      }
      return;
    }
    this.channel = channel;
    // Later calls only move the same sender: its digest, buffered fragments and
    // acknowledged position are what the host's answer is about.
    if (this.sender) this.sender.rebind(channel);
    else
      this.sender = new ChunkSender({
        recordingId: this.id,
        channel,
        onBackpressure: (p) => {
          this.paused = p;
        },
        onAbandon: () => this.settle('failed'),
      });
    this.ready = false;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = DC_BUFFERED_LOW_WATERMARK;
    channel.onbufferedamountlow = () => {
      // A channel that was replaced must not push its queue onto the one that
      // took over, and neither may drain before the host has answered there.
      if (this.channel === channel && this.ready) this.sender?.drainQueue();
    };
    channel.onmessage = (ev: { data: unknown }) => this.onControl(channel, ev.data);
    channel.onclose = () => {
      // A dropped connection is not an ending: the host keeps the bytes it wrote.
      if (this.channel === channel && this.current.status === 'active') {
        this.set({ status: 'stalled' });
      }
    };

    const hello = this.started
      ? { type: 'resume_query', recordingId: this.id, key: this.key }
      : {
          type: 'backup_offer',
          size: this.opts.file.size,
          key: this.key,
          ...(this.opts.shared ? { name: this.opts.file.name } : {}),
        };
    if (channel.readyState === 'open') this.say(hello);
    else channel.onopen = () => this.say(hello);
  }

  private say(msg: Record<string, unknown>): void {
    const channel = this.channel;
    if (channel) say(channel, JSON.stringify(msg));
  }

  private set(patch: Partial<Pick<BackupTransfer, 'status' | 'percent' | 'declined'>>): void {
    const next = { ...this.current, ...patch };
    const { status, percent, declined } = this.current;
    if (next.status === status && next.percent === percent && next.declined === declined) return;
    this.current = next;
    this.opts.onChange?.();
  }

  private async wait(ready: () => boolean): Promise<void> {
    while (!this.finished && !ready()) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      // `bufferedamountlow` fires only on a crossing; this catches a queue it missed.
      // Gated on the host's answer: a queue left from a dead channel must not go
      // out on its replacement ahead of the replay that fills the gap.
      if (this.ready) this.sender?.drainQueue();
    }
  }

  // The host acks a chunk only once it is written, so this is what stops a slow
  // disk on the host from becoming unwritten buffers in its tab and, past
  // 256 MiB unacked, a stream this side abandons.
  private clear(): boolean {
    const sender = this.sender!;
    return (
      this.ready &&
      !this.paused &&
      !this.opts.hold?.() &&
      (sender.lastSentIdx - sender.lastAckedIdx) * DC_MAX_MESSAGE_BYTES <= DC_BUFFERED_HIGH_WATERMARK
    );
  }

  /** Marks the Backup only while it is as long as what was sent: a take still running in another tab adds to it. */
  private async noteSaved(): Promise<void> {
    const kept = (await findBackups()).find((f) => f.name === this.id);
    if (kept?.size === this.opts.file.size) await markDelivered(this.id);
  }

  private settle(result: 'saved' | 'failed'): void {
    if (this.finished) return;
    this.finished = true;
    this.set(result === 'saved' ? { status: 'saved', percent: 100 } : { status: 'failed' });
    if (result === 'saved' && !this.opts.shared) void this.noteSaved();
    if (result === 'failed') {
      this.say({
        type: 'stream-abandoned',
        recordingId: this.id,
        lastIdx: this.sender?.lastSentIdx ?? -1,
      });
    }
    try {
      this.channel?.close();
    } catch {
      // Already closed.
    }
    this.settleDone(result);
  }

  private onControl(channel: RTCDataChannel, data: unknown): void {
    // A replacement took over: what the dead one says about this send is stale.
    if (channel !== this.channel || this.finished) return;
    const msg = control(data);
    if (!msg) return;

    if (msg.type === 'ack') {
      if (Number.isSafeInteger(msg.uptoIdx)) this.sender?.handleControl(msg as unknown as ChunkAck);
      return;
    }
    if (msg.type === 'resume_offset') {
      // The host's go-ahead on this channel, and with it where this side stands:
      // every answer replays what the host is missing, so a replacement channel
      // continues the file instead of starting it again.
      if (!Number.isSafeInteger(msg.lastIdx)) return;
      this.ready = true;
      this.sender?.resume(msg.lastIdx as number);
      // Taken after all: what goes wrong from here on is no "not now".
      const { declined, ...taken } = this.current;
      this.current = taken;
      this.set({ status: 'active' });
      if (this.started) return;
      this.started = true;
      void this.run().catch(() => this.settle('failed'));
      return;
    }
    if (msg.type === 'backup-declined') {
      this.set({ declined: true });
      return;
    }
    if (msg.type === 'recording-finalized') {
      void (async () => {
        const mine = await this.sender!.digestHex();
        this.settle(
          // The verdict is about a whole file: one that arrives before the last
          // slice was handed over is about nothing this side sent.
          this.sentAll && msg.sha256 === mine && msg.totalBytes === this.opts.file.size
            ? 'saved'
            : 'failed'
        );
      })().catch(() => this.settle('failed'));
    }
  }

  private async run(): Promise<void> {
    const { file } = this.opts;
    // One transfer at a time: the send ahead of this one owns the uplink, and
    // its failure is not this one's.
    await Promise.resolve(this.opts.after).catch(() => {});
    for (let at = 0; at < file.size; at += BACKUP_READ_BYTES) {
      const payload = await file.slice(at, at + BACKUP_READ_BYTES).arrayBuffer();
      await this.wait(() => this.clear());
      if (this.finished) return;
      this.sender!.sendChunk({ header: { idx: 0, offset: at, size: payload.byteLength, ts: 0 }, payload });
      this.set({ percent: Math.min(99, Math.floor(((at + payload.byteLength) * 100) / file.size)) });
    }
    this.sentAll = true;
    const sha256 = await this.sender!.digestHex();
    // Ordered and reliable: sent after the last fragment, it arrives after it.
    // Said again on every replacement channel until the verdict arrives: a
    // channel that died with the last megabytes in flight took the first one with it.
    let told: RTCDataChannel | null = null;
    while (!this.finished) {
      await this.wait(() => this.ready && !this.sender!.hasQueuedChunks && this.channel !== told);
      if (this.finished) return;
      told = this.channel;
      this.say({ type: 'recording-finalized', recordingId: this.id, totalBytes: file.size, sha256 });
    }
  }

  cancel(): void {
    this.settle('failed');
  }
}

/** Point every unfinished send at `peer`, once it is connected. */
export async function attachBackupSends(
  peer: {
    whenConnected(timeoutMs?: number): Promise<void>;
    createBackupChannel(name: string): RTCDataChannel;
  },
  sends: BackupSend[]
): Promise<void> {
  // Chrome never negotiates a DataChannel created before a connection's first negotiation finishes.
  await peer.whenConnected(Infinity);
  for (const send of sends) {
    if (!send.settled) send.attach(peer.createBackupChannel(send.item.id));
  }
}

/**
 * The backups of the take that just ended on this device, as the files a
 * guest can return to the host: the camera's, the WAV master's, then each
 * screen stretch's. Only a backup that has a backup's name can travel: one
 * whose directory opened in browser storage. One that got no directory has
 * no name. Bounded by what
 * one sender may have waiting. `onUnsent` is called when one of these files is
 * left out. Never rejects: a screen backup that fails to stop is left out too,
 * without that call, and stays listed in the lobby. The caller passes only
 * backups that have already stopped.
 */
export async function takeBackupFiles(
  camera: Blob | null | undefined,
  wav: Blob | null | undefined,
  screens: readonly { stop(): Promise<Blob | null> }[] = [],
  onUnsent?: () => void
): Promise<File[]> {
  const stopped = await Promise.all(screens.map((s) => s.stop().catch(() => null)));
  const made = [camera, wav, ...stopped].filter((b) => b && b.size > 0);
  const offered = made
    .filter((b): b is File => b instanceof File && parseBackupName(b.name) !== null)
    .slice(0, MAX_BACKUP_OFFERS_PER_PEER);
  if (offered.length < made.length) onUnsent?.();
  return offered;
}
