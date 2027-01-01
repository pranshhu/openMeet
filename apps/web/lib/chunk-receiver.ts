import {
  ACK_EVERY_N_CHUNKS,
  ACK_EVERY_N_MS,
  CHUNK_TIMESLICE_MS,
  decodeChunkHeader,
  type ChunkAck,
  type ChunkHeader,
  type ChunkResumeOffset,
  type ClockPing,
  type ClockPong,
  type ChunkRecordingFinalized,
  type RecordingMeta,
} from '@openmeet/protocol';
import type { FileWriter } from './fs-writer';
import { StreamingSha256, type Sha256State } from './sha256';
import type { OnWarn } from './problem';
import { cleanFps } from './quality';
import { afterRunningTime } from './running-time';
import type { JournalFile } from './take-journal';
import type { ClockReading } from './clock-drift';
import { WAV_HEAD_MAX_BYTES } from './wav';

export interface ChunkReceiverOpts {
  recordingId: string;
  writer: FileWriter;
  sendControl: (json: string) => void;
  // Reports a fatal write failure (e.g. DiskFullError). Without this the
  // rejection would be swallowed by the `void receiver.handleMessage(...)`
  // call site and never reach the UI.
  onError?: (err: unknown) => void;
  /** Largest end offset this file may reach, for a sender that declared its size up front. */
  maxBytes?: number;
  /** The take's crash copy for this file. Without it acks behave exactly as before. */
  journalFile?: JournalFile;
  /** One message when the journal dies or a commit does not answer in time, and the receiver falls back to acking the folder write. */
  onWarn?: OnWarn;
  /**
   * The guest's start on the host clock and the clock-sync round trip, as this
   * receiver holds them after a `recording_meta` it took a value from; null for
   * one it has not accepted. The last call wins. A later report of a start
   * already held is not handed over: it is `clockEnd`.
   */
  onMeta?: (meta: { guestStartHostMs: number | null; rttMs: number | null }) => void;
  /** Where the journal's parts already put this file, for a take reopened after a crash. */
  resumeFrom?: { nextIdx: number; end: number; sha256State?: unknown };
  /** The first bytes of a WAV reopened after a crash, whose first piece this receiver never sees. */
  wavHead?: ArrayBuffer;
  /**
   * The clock-sync numbers the crash copy holds for this file, for a take
   * reopened after a crash: that estimate stays the first, and a report that
   * arrives from here on is a later one.
   */
  clockFrom?: {
    guestStartHostMs?: number | null | undefined;
    rttMs?: number | null | undefined;
    atMs?: number | undefined;
  };
}

export const RESUME_ASK_INTERVAL_MS = 2000;

/** How far past the end of what arrived a fragment may start. */
export const MAX_OFFSET_JUMP_BYTES = 64 * 1024 * 1024;

/** Gap answers in a row that left the expected index where it was. */
const GAP_ASKS_BEFORE_GIVING_UP = 5;

/** How long one commit to the crash copy may take before this file goes on without one. */
const COMMIT_TIMEOUT_MS = 15_000;

/** Runs `run` at once, then at most once per timeslice, the last time for all calls that came meanwhile. */
export function oncePerTimeslice(run: () => void): () => void {
  let resting = false;
  let again = false;
  return function call() {
    again = resting;
    if (resting) return;
    resting = true;
    // A timer, not a comparison of times: a clock that is set back must not hold the call back.
    setTimeout(() => {
      resting = false;
      if (again) call();
    }, CHUNK_TIMESLICE_MS);
    run();
  };
}

export class ChunkReceiver {
  private readonly recordingId: string;
  private readonly writer: FileWriter;
  private readonly sendControl: (json: string) => void;
  private readonly onError: ((err: unknown) => void) | undefined;
  private readonly maxBytes: number | undefined;
  private readonly journalFile: JournalFile | undefined;
  private readonly onWarn: OnWarn | undefined;
  private readonly onMeta: ChunkReceiverOpts['onMeta'];
  /** The wire index the next accepted fragment must carry. Claimed before the write, since the next frame can arrive while it is pending. */
  private nextIdx = 0;
  /** When a gap was last answered with resume_offset, so one lost fragment cannot become a message per frame. */
  private lastResumeAskAt = 0;
  /** Gap answers in a row with the expected index still missing; a sender that cannot fill it is asked no further. */
  private gapAsks = 0;
  /** A fragment far past the end was reported; one report per receiver is enough. */
  private jumpReported = false;
  /** A gap was reported as uncontinuable; one report per receiver is enough. */
  private gapReported = false;
  /** Bounded mode: where the next chunk must start. Claimed before the write, since the next chunk can arrive while it is pending. */
  private nextOffset = 0;
  /** Bounded mode: a chunk was refused, so no more data is taken. */
  private refused = false;
  /** Live file: the folder refused a piece, so this file has a hole. */
  private _writeFailed = false;
  private pendingHeader: ChunkHeader | null = null;
  private lastIdx = -1;
  /** The last piece the finish message named; -1 while none did. */
  private finalIdx = -1;
  private lastOffset = 0;
  private chunksSinceAck = 0;
  private lastAckAt = Date.now();
  private journalDead = false;
  /** Zero until the first fragment arrives; stamped when a commit is queued, so a file commits at most once per timeslice. */
  private lastCommitAt = 0;
  /**
   * Commits of this file run one after another: the next starts once the one
   * before it has answered or run out of time, so each ack leaves in order
   * and names only the bytes its own commit closed.
   */
  private commitChain: Promise<void> = Promise.resolve();
  private _bytesWritten = 0;
  private _guestStartHostMs: number | null = null;
  private _syncRttMs: number | null = null;
  private _clockAtMs: number | null = null;
  private _clockEnd: ClockReading | null = null;
  private _senderSha256: string | null = null;
  private _senderFrameRate: number | null = null;
  private _senderAudioOnly = false;
  private _abandoned = false;
  private _timedOut = false;
  /** `resolveEarly()` released the wait. It counts only while something is missing. */
  private _resolvedEarly = false;
  private _receivedFinalHeader = false;
  private _wavHead: ArrayBuffer | null = null;
  private _receivedFinalized = false;
  private _resumed = false;
  /** Where the file stood when this receiver took over: the far-offset rule moves with it. */
  private resumeBase = 0;
  private idleResets = new Set<() => void>();
  /** Final headers handed to the writer and not written yet: a header patched in now would land on top of them. */
  private finalHeaderInFlight = 0;
  private readonly hash = new StreamingSha256();
  // Resolved when the sender says it has flushed everything. The host waits on
  // this before closing the file: a host-driven stop reaches the guest a round
  // trip late, so closing immediately would truncate whatever is still in
  // flight — the last few seconds of every recording.
  private finalizeResolve: (() => void) | null = null;
  private readonly finalized = new Promise<void>((res) => {
    this.finalizeResolve = res;
  });

  constructor(opts: ChunkReceiverOpts) {
    this.recordingId = opts.recordingId;
    this.writer = opts.writer;
    this.sendControl = opts.sendControl;
    this.onError = opts.onError;
    this.maxBytes = opts.maxBytes;
    this.journalFile = opts.journalFile;
    this.onWarn = opts.onWarn;
    this.onMeta = opts.onMeta;
    this._wavHead = opts.wavHead ?? null;
    // Read from storage, so each number is checked again. Without a start
    // nothing is seeded: a round trip or a time alone describes no estimate.
    const clock = opts.clockFrom;
    if (clock && typeof clock.guestStartHostMs === 'number' && Number.isFinite(clock.guestStartHostMs)) {
      this._guestStartHostMs = clock.guestStartHostMs;
      if (typeof clock.rttMs === 'number' && Number.isFinite(clock.rttMs)) this._syncRttMs = clock.rttMs;
      if (typeof clock.atMs === 'number' && Number.isFinite(clock.atMs)) this._clockAtMs = clock.atMs;
    }
    const from = opts.resumeFrom;
    // A position the journal could not have produced is no position: the take
    // then starts this file where it would have without one.
    if (from && Number.isFinite(from.nextIdx) && Number.isFinite(from.end) && from.nextIdx >= 0) {
      this.nextIdx = from.nextIdx;
      this.lastIdx = from.nextIdx - 1;
      this.lastOffset = Math.max(0, from.end);
      this.resumeBase = this.lastOffset;
      // The journal committed this state at exactly this position, so the digest
      // can cover the whole file. Anything else — a state from another commit, a
      // corrupt one — is not proof of these bytes, and the digest stays partial.
      const state = from.sha256State;
      this._resumed = !(
        typeof state === 'object' &&
        state !== null &&
        (state as { nextIdx?: unknown }).nextIdx === from.nextIdx &&
        this.hash.restore(state)
      );
    }
  }

  get bytesWritten(): number {
    return this._bytesWritten;
  }

  get isAbandoned(): boolean {
    return this._abandoned;
  }

  /** The folder refused a piece of this live file: it has stopped, whatever still arrives. */
  get writeFailed(): boolean {
    return this._writeFailed;
  }

  get isTimedOut(): boolean {
    return this._timedOut;
  }

  /** No finish signal arrived for this file, or a piece before it did not. */
  get endedEarly(): boolean {
    return this._abandoned || this._timedOut || (this._resolvedEarly && !this.allArrived);
  }

  get receivedFinalHeader(): boolean {
    return this._receivedFinalHeader || this.finalHeaderInFlight > 0;
  }

  /** The first bytes of what was last written at offset 0, which for a WAV is its header; null when none arrived. */
  get wavHead(): ArrayBuffer | null {
    return this._wavHead;
  }

  get receivedFinalized(): boolean {
    return this._receivedFinalized;
  }

  /** The finish message is in, and no piece before it is still on its way. */
  get allArrived(): boolean {
    return (
      this._receivedFinalized &&
      (this.nextIdx > this.finalIdx || this.gapAsks >= GAP_ASKS_BEFORE_GIVING_UP || this.jumpReported)
    );
  }

  /** Every piece up to the one that the finish message named is in this file. What is not there is not in the crash copy either. */
  get isWhole(): boolean {
    return this._receivedFinalized && !this._abandoned && !this._writeFailed && this.nextIdx > this.finalIdx;
  }

  /** A gap was given up on: five answers left it unfilled, so this file takes nothing past it. */
  get gaveUpOnGap(): boolean {
    return this.gapReported;
  }

  get lastOffsetValue(): number {
    return this.lastOffset;
  }

  /**
   * This file began mid-stream without a hash state that matches its position,
   * so its digest covers only the part this tab received. False when the state
   * was restored, because the digest then covers the whole file.
   */
  get resumed(): boolean {
    return this._resumed;
  }

  // Guest recorder start, expressed on the host clock (from clock-sync), or null
  // if no report of it was accepted. The first one accepted stands.
  get guestStartHostMs(): number | null {
    return this._guestStartHostMs;
  }

  get syncRttMs(): number | null {
    return this._syncRttMs;
  }

  /** When the start above was accepted, on the host clock. */
  get clockAtMs(): number | null {
    return this._clockAtMs;
  }

  /** A later report of the same start, by a newer estimate of the clock difference; null when none came. */
  get clockEnd(): ClockReading | null {
    return this._clockEnd;
  }

  /** Digest the sender reported for what it sent, once it finalizes. */
  get senderSha256(): string | null {
    return this._senderSha256;
  }

  /** Frame rate the sender's camera reported, once it finalizes; null if it never said or said nonsense. */
  get senderFrameRate(): number | null {
    return this._senderFrameRate;
  }

  /** The sender said this file holds sound and no picture, once it finalizes. */
  get senderAudioOnly(): boolean {
    return this._senderAudioOnly;
  }

  /** The file this receiver writes into. */
  get fileName(): string {
    return this.writer.fileName;
  }

  /**
   * Wait for the sender's `recording-finalized` and every piece before it, or give up after `timeoutMs` of no progress.
   *
   * `hardCapMs` bounds the whole wait whatever the progress: a sender that
   * keeps delivering can otherwise hold the file open for as long as it likes.
   * Both give-ups set the same timed-out flag, so the file reads the same.
   *
   * Both limits are measured in running time (`afterRunningTime`): while "Leave
   * site?" freezes the page, what the sender sent waits to be read.
   *
   * Never rejects: a guest that crashed mid-recording must not stop the host
   * from closing and keeping the bytes it already has on disk.
   */
  whenFinalized(timeoutMs: number, hardCapMs = Infinity): Promise<void> {
    if (this.allArrived || this._abandoned || this._resolvedEarly) return Promise.resolve();
    if (timeoutMs <= 0 || hardCapMs <= 0) {
      this._timedOut = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let cancelIdle: (() => void) | undefined;
      let cancelCap: (() => void) | undefined;
      const settle = (timedOut: boolean) => {
        cancelIdle?.();
        cancelCap?.();
        this.idleResets.delete(resetIdle);
        if (timedOut) this._timedOut = true;
        resolve();
      };
      const resetIdle = () => {
        cancelIdle?.();
        cancelIdle = afterRunningTime(timeoutMs, () => settle(true));
      };
      this.idleResets.add(resetIdle);
      resetIdle();
      // An interval of Infinity would fire at once.
      if (Number.isFinite(hardCapMs)) cancelCap = afterRunningTime(hardCapMs, () => settle(true));
      this.finalized.then(() => settle(false));
    });
  }

  /**
   * Stop waiting for the rest. The file ended early for as long as the finish
   * signal, or a piece before it, has not arrived.
   */
  resolveEarly(): void {
    this._resolvedEarly = true;
    this.finalizeResolve?.();
  }

  digestHex(): Promise<string> {
    return this.hash.digestHex();
  }

  async handleMessage(data: string | ArrayBuffer): Promise<void> {
    await this.take(data);
    // Pieces that are sent again come after the finish message.
    if (this.allArrived) {
      this._timedOut = false;
      this.finalizeResolve?.();
    }
  }

  private async take(data: string | ArrayBuffer): Promise<void> {
    if (typeof data === 'string') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      if (parsed && typeof parsed === 'object' && 'type' in parsed) {
        const t = (parsed as { type: string }).type;
        if (t === 'resume_query') this.answerResume();
        else if (t === 'clock_ping') this.answerClockPing(parsed as ClockPing);
        else if (t === 'recording_meta') this.captureMeta(parsed as RecordingMeta);
        else if (t === 'recording-finalized') {
          // Bytes sent after the file closed were dropped, so this proves nothing about it.
          if (this.writer.isClosed) return;
          this._receivedFinalized = true;
          const last = (parsed as ChunkRecordingFinalized).lastIdx;
          // A bounded receiver keeps its place in `lastIdx`, not in `nextIdx`.
          if (this.maxBytes === undefined && typeof last === 'number' && Number.isSafeInteger(last)) {
            this.finalIdx = last;
          }
          const sha = (parsed as ChunkRecordingFinalized).sha256;
          if (typeof sha === 'string' && sha.length <= 64) {
            this._senderSha256 = sha;
          }
          const fps = cleanFps((parsed as ChunkRecordingFinalized).frameRate);
          if (fps !== null) this._senderFrameRate = fps;
          // The sender's word, kept as a label for the report: nothing but `true` counts.
          if ((parsed as ChunkRecordingFinalized).audioOnly === true) this._senderAudioOnly = true;
        } else if (t === 'stream-abandoned') {
          this._abandoned = true;
          this.finalizeResolve?.();
        }
        return;
      }
      this.pendingHeader = decodeChunkHeader(data);
      return;
    }
    const header = this.pendingHeader;
    this.pendingHeader = null;
    if (!header) return;
    // The take was saved and this file closed. A guest that was not told to
    // stop (the Room was down when the host pressed End & save) still sends:
    // there is nowhere to put it, and that is not a recording failure.
    if (this.writer.isClosed) return;
    if (this.maxBytes !== undefined) {
      if (header.idx <= this.lastIdx) return;
    } else {
      // A live file is written front to back. A fragment below the expected
      // index is a replay; one above it means a fragment was lost, and the
      // sender still holds everything unacknowledged, so ask for it again
      // rather than writing around the hole. `nextIdx` is claimed BEFORE the
      // write is awaited: a second fragment can arrive while it is pending,
      // and it must not be read as a duplicate.
      if (header.idx < this.nextIdx) return;
      if (header.idx > this.nextIdx) {
        // A sender that cannot fill the gap would be asked for it forever, and
        // every ask makes it replay its whole backlog. Five answers that left
        // the expected index where it was mean this file cannot be continued
        // here, and the sender's own backup is the only copy of the hole.
        if (this.gapAsks >= GAP_ASKS_BEFORE_GIVING_UP) return;
        const now = Date.now();
        if (now - this.lastResumeAskAt >= RESUME_ASK_INTERVAL_MS) {
          this.answerResume();
          this.gapAsks += 1;
          if (this.gapAsks >= GAP_ASKS_BEFORE_GIVING_UP && !this.gapReported) {
            this.gapReported = true;
            this.onError?.(
              new Error("A guest's recording could not be continued here. Their own backup has it.")
            );
          }
        }
        return;
      }
      // A guest names its own offsets. One far past the bytes that arrived
      // would make the folder writer create a sparse file, so it is refused.
      // Measured from where this receiver took the file over plus the bytes
      // that arrived since, not the file's end: one byte cannot buy another
      // 64 MiB of file, and a resumed file's own end is not a jump. The bound
      // is loose on purpose: a reconnect or a WAV header rewritten at offset 0
      // both move by more than a fragment.
      if (header.offset > this.resumeBase + this._bytesWritten + MAX_OFFSET_JUMP_BYTES) {
        if (!this.jumpReported) {
          this.jumpReported = true;
          this.onError?.(new Error('A fragment arrived far past the end of the file.'));
        }
        return;
      }
      this.gapAsks = 0;
      this.nextIdx = header.idx + 1;
    }
    // The recorder never sends an empty blob, and an empty frame would count
    // for acks and the finalize wait without moving the transfer forward.
    // Dropped for every receiver once its index is accounted for: a sender's
    // empty frame must not move a file's size off zero, or the sync report
    // reads it as written.
    if (data.byteLength === 0) return;
    if (this.maxBytes !== undefined) {
      if (this.refused) return;
      // A returned file is read front to back. Holding the sender to that
      // keeps the digest of what arrived equal to the digest of the file,
      // and what is taken within the size it declared. A size that is not a
      // finite number refuses instead of allowing.
      const end = header.offset + data.byteLength;
      const why = !(Number.isFinite(this.maxBytes) && end <= this.maxBytes)
        ? 'Received more data than the sender declared.'
        : header.size !== data.byteLength
          ? 'Received data that does not match its header.'
          : header.offset !== this.nextOffset
            ? 'Received data out of order.'
            : null;
      if (why) {
        this.refused = true;
        this.onError?.(new Error(why));
        return;
      }
      this.nextOffset = end;
    }
    // Piece 0 is the placeholder header.
    const isFinalHeader = header.offset === 0 && header.idx > 0;
    if (isFinalHeader) this.finalHeaderInFlight += 1;
    try {
      await this.writer.write(header.offset, data);
      if (isFinalHeader) this._receivedFinalHeader = true;
    } catch (err) {
      // Disk full or other write failure — report once and stop processing
      // this chunk. Caller transitions the room to an error state. A bounded
      // receiver stops at this first error like a refusal.
      if (this.maxBytes !== undefined) this.refused = true;
      else this._writeFailed = true;
      this.onError?.(err);
      return;
    } finally {
      if (isFinalHeader) this.finalHeaderInFlight -= 1;
    }
    // A write that was already queued when the receiver stopped must not be
    // hashed, counted or acked once it resolves.
    if (this.maxBytes !== undefined && this.refused) return;
    for (const reset of this.idleResets) reset();
    // A WAV stream opens with its header, which says where its size fields are and how long a sample frame is.
    if (header.offset === 0) this._wavHead = data.slice(0, WAV_HEAD_MAX_BYTES);
    this.hash.update(data);
    this._bytesWritten += data.byteLength;
    this.lastIdx = header.idx;
    this.lastOffset = header.offset + data.byteLength;
    if (this.journalFile && !this.journalDead) {
      // The folder write is a temporary file until close(); the guest must keep
      // every byte the journal has not committed, so the ack waits for the commit.
      this.journalFile.append(header.offset, data);
      const now = Date.now();
      if (this.lastCommitAt === 0) this.lastCommitAt = now;
      if (now < this.lastCommitAt || now - this.lastCommitAt >= CHUNK_TIMESLICE_MS) {
        this.lastCommitAt = now;
        this.queueCommit(header.idx + 1, header.offset + data.byteLength);
      }
      return;
    }
    this.chunksSinceAck += 1;
    this.maybeAck();
  }

  flushAck(): void {
    if (this.lastIdx < 0) return;
    if (this.journalFile && !this.journalDead) {
      this.queueCommit(this.lastIdx + 1, this.lastOffset);
      return;
    }
    this.emitAck();
  }

  /** The word on a last piece that can come after the finish message. One limit for the file, so a new channel buys no more commits. */
  readonly confirm = oncePerTimeslice(() => this.flushAck());

  // Echo the guest's clock ping with the host receive time so the guest can
  // estimate the host<->guest clock offset (see ClockSync).
  private answerClockPing(ping: ClockPing): void {
    const pong: ClockPong = {
      type: 'clock_pong',
      recordingId: ping.recordingId,
      seq: ping.seq,
      t0: ping.t0,
      t1: Date.now(),
    };
    this.sendControl(JSON.stringify(pong));
  }

  private captureMeta(m: RecordingMeta): void {
    // The guest reports its start on this clock, and started before it could
    // report: a later time is not a start. Left unset, the report says to align
    // by waveform rather than pad a file by an amount the sender made up.
    const now = Date.now();
    const start = Number.isFinite(m.guestStartHostMs) && m.guestStartHostMs <= now;
    const rtt = Number.isFinite(m.rttMs);
    // The first start stands: it was measured nearest the moment it describes,
    // and every offset in the report comes from it. A later report is the same
    // start by a newer estimate of the clock difference, kept beside the first
    // so the report can say how far the two clocks moved in between. One with
    // no round trip has no error to state, so it is not kept.
    if (start && this._guestStartHostMs !== null) {
      if (rtt && m.rttMs >= 0) {
        this._clockEnd = { startHostMs: m.guestStartHostMs, rttMs: m.rttMs, atMs: now };
      }
      return;
    }
    // A round trip is the error of the estimate it was measured with: it is
    // taken with the start it came with, or while none is held. A held one is
    // not replaced by a message whose start is refused, or the sync file would
    // give this start the round trip of another exchange.
    const takesRtt = rtt && (start || this._syncRttMs === null);
    if (start) {
      this._guestStartHostMs = m.guestStartHostMs;
      this._clockAtMs = now;
    }
    if (takesRtt) this._syncRttMs = m.rttMs;
    if (!start && !takesRtt) return;
    // The numbers are stored before anyone is told, and a listener that throws
    // must not reject handleMessage: nothing awaits it.
    try {
      this.onMeta?.({ guestStartHostMs: this._guestStartHostMs, rttMs: this._syncRttMs });
    } catch {
      // The live report still reads the getters.
    }
  }

  /** Tell the other side where this file ends, so it can replay exactly what is missing. */
  answerResume(): void {
    this.lastResumeAskAt = Date.now();
    const ro: ChunkResumeOffset = {
      type: 'resume_offset',
      recordingId: this.recordingId,
      lastByte: this.lastOffset,
      lastIdx: this.lastIdx,
    };
    this.sendControl(JSON.stringify(ro));
  }

  /** Queue one commit behind any earlier one, so its ack covers exactly its own bytes. */
  private queueCommit(nextIdx: number, uptoOffset: number): void {
    // Read with the index, not when the commit runs: a commit queued behind a
    // slow one runs after later fragments were hashed, and the state filed
    // under `nextIdx` must digest exactly the fragments below it.
    const state = this.hash.toJSON();
    // commit() never rejects. A control send that does must not stop the next
    // commit, and must not surface from the finalize path's flushAck either.
    this.commitChain = this.commitChain
      .then(() => this.commitAndAck(nextIdx, uptoOffset, state))
      .catch(() => {});
  }

  /**
   * Close the bytes gathered so far and acknowledge exactly them, not the
   * bytes that arrived while the commit was in flight.
   */
  private async commitAndAck(nextIdx: number, uptoOffset: number, state: Sha256State): Promise<void> {
    if (this.journalDead) return;
    // Storage that stops answering would hold back every later ack, and a guest
    // that is never acknowledged gives its stream up. The wait is bounded, and
    // running out of time ends the crash copy for this file like a dead journal.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = await Promise.race([
      this.journalFile!.commit(nextIdx, state).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), COMMIT_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (!answered || this.journalFile!.dead) {
      // The latch comes first: a warning callback that throws must not leave
      // the guest without the folder-write ack or the next commit unlatched.
      this.journalDead = true;
      try {
        this.onWarn?.('Crash protection stopped for this take — browser storage would not take it.', 'no-crash-copy');
      } finally {
        if (this.lastIdx >= 0) this.emitAckAt(this.lastIdx, this.lastOffset);
      }
      return;
    }
    if (this.lastIdx >= 0) this.emitAckAt(nextIdx - 1, uptoOffset);
  }

  private maybeAck(): void {
    const due =
      this.chunksSinceAck >= ACK_EVERY_N_CHUNKS || Date.now() - this.lastAckAt >= ACK_EVERY_N_MS;
    if (!due) return;
    this.emitAck();
  }

  private emitAck(): void {
    this.emitAckAt(this.lastIdx, this.lastOffset);
  }

  private emitAckAt(uptoIdx: number, uptoOffset: number): void {
    // After a refused piece the sender must go on emptying its buffer, and must never see its last piece confirmed.
    const upto = this._writeFailed ? uptoIdx - 1 : uptoIdx;
    if (upto < 0) return;
    const ack: ChunkAck = {
      type: 'ack',
      recordingId: this.recordingId,
      uptoIdx: upto,
      uptoOffset,
    };
    this.sendControl(JSON.stringify(ack));
    this.chunksSinceAck = 0;
    this.lastAckAt = Date.now();
  }
}
