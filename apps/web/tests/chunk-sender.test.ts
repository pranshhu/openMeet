import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChunkSender, RESUME_ANSWER_TIMEOUT_MS } from '@/lib/chunk-sender';
import { DRAIN_NO_PROGRESS_TIMEOUT_MS, encodeChunkHeader, decodeChunkHeader, type ChunkHeader } from '@openmeet/protocol';

class FakeChannel {
  readyState = 'open';
  bufferedAmount = 0;
  sent: (string | ArrayBuffer)[] = [];
  send(d: string | ArrayBuffer) { this.sent.push(d); }
}

function chunk(idx: number, offset: number, size: number) {
  return { header: { idx, offset, size, ts: 1 } as ChunkHeader, payload: new ArrayBuffer(size) };
}

describe('ChunkSender', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends header string then binary payload per chunk', () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    s.sendChunk(chunk(0, 0, 8));
    expect(ch.sent.length).toBe(2);
    expect(ch.sent[0]).toBe(encodeChunkHeader({ idx: 0, offset: 0, size: 8, ts: 1 }));
    expect(ch.sent[1]).toBeInstanceOf(ArrayBuffer);
    expect((ch.sent[1] as ArrayBuffer).byteLength).toBe(8);
  });

  it('queues when bufferedAmount exceeds the high watermark, flushes on drainQueue', () => {
    const ch = new FakeChannel();
    ch.bufferedAmount = 17 * 1024 * 1024;
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    s.sendChunk(chunk(0, 0, 8));
    expect(ch.sent.length).toBe(0);
    ch.bufferedAmount = 0;
    s.drainQueue();
    expect(ch.sent.length).toBe(2);
  });

  it('tracks lastAckedIdx from ack control messages', () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    for (let i = 0; i < 6; i++) s.sendChunk(chunk(i, i * 8, 8));
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 5, uptoOffset: 4000 });
    expect(s.lastAckedIdx).toBe(5);
  });

  it('counts ackedBytes as the host acknowledges', () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    for (let i = 0; i < 3; i++) s.sendChunk(chunk(i, i * 8, 8));

    expect(s.ackedBytes).toBe(0);
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 0, uptoOffset: 8 });
    expect(s.ackedBytes).toBe(8);
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 2, uptoOffset: 24 });
    expect(s.ackedBytes).toBe(24);

    // An ack that goes backwards confirms nothing new.
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 1, uptoOffset: 16 });
    expect(s.ackedBytes).toBe(24);
  });

  it('ignores an ack for an index never sent, and later real acks still count', () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    s.sendChunk(chunk(0, 0, 8));
    s.sendChunk(chunk(1, 8, 8));

    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 1e15, uptoOffset: 0 });
    expect(s.lastAckedIdx).toBe(-1);
    expect(s.ackedBytes).toBe(0);

    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 1, uptoOffset: 16 });
    expect(s.ackedBytes).toBe(16);
  });

  it('pins that an ack immediately beyond lastSentIdx is ignored and does not advance lastAckedIdx', () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    s.sendChunk(chunk(0, 0, 8));
    s.sendChunk(chunk(1, 8, 8));

    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 2, uptoOffset: 0 });
    expect(s.lastAckedIdx).toBe(-1);
    expect(s.ackedBytes).toBe(0);
  });

  it('pins that an earlier ack cannot move lastAckedIdx backwards', () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    for (let i = 0; i < 3; i++) s.sendChunk(chunk(i, i * 8, 8));

    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 2, uptoOffset: 24 });
    expect(s.lastAckedIdx).toBe(2);

    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 1, uptoOffset: 16 });
    expect(s.lastAckedIdx).toBe(2);
  });

  it('ignores an ack whose uptoIdx is not a safe integer, without throwing', () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    for (let i = 0; i < 3; i++) s.sendChunk(chunk(i, i * 8, 8));

    for (const uptoIdx of [1.5, '1', null, NaN, Infinity, undefined]) {
      expect(() =>
        s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: uptoIdx as never, uptoOffset: 0 })
      ).not.toThrow();
      expect(s.lastAckedIdx).toBe(-1);
      expect(s.ackedBytes).toBe(0);
    }
  });

  it('drain() keeps waiting when a true ack arrives past the no-progress timeout', async () => {
    const ch = new FakeChannel();
    ch.bufferedAmount = 1000;
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    s.sendChunk(chunk(0, 0, 8));
    const p = s.drain();

    await vi.advanceTimersByTimeAsync(25_000);
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 0, uptoOffset: 8 });

    await vi.advanceTimersByTimeAsync(25_000);
    ch.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(200);

    await expect(p).resolves.toBe(true);
  });

  it('drain() resolves true when buffer empties before the cap', async () => {
    const ch = new FakeChannel();
    ch.bufferedAmount = 1000;
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    const p = s.drain();
    ch.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(200);
    await expect(p).resolves.toBe(true);
  });

  it('drain() does not wait for the host to confirm the last chunk', async () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    s.sendChunk(chunk(0, 0, 8));
    s.sendChunk(chunk(1, 8, 8));
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 0, uptoOffset: 16 });
    await expect(s.drain()).resolves.toBe(true);
    expect(s.lastAckedIdx).toBe(0);
  });

  it('drain() resolves false when the hard cap elapses with buffer remaining', async () => {
    const ch = new FakeChannel();
    ch.bufferedAmount = 1000;
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    const p = s.drain();
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe(false);
  });

  it('giveUp() keeps nothing more for the host, answers drain() at once and reports no error', async () => {
    const ch = new FakeChannel();
    ch.readyState = 'closed';
    const onError = vi.fn();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel, onError });
    s.sendChunk(chunk(0, 0, 8));
    expect(s.hasQueuedChunks).toBe(true);

    s.giveUp();
    expect(s.hasQueuedChunks).toBe(false);
    s.sendChunk(chunk(1, 8, 8));
    expect(s.hasQueuedChunks).toBe(false);
    expect(s.isAbandoned).toBe(true);
    await expect(s.drain()).resolves.toBe(false);
    expect(ch.sent).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });

  it('giveUp() ends a drain that is already waiting', async () => {
    const ch = new FakeChannel();
    ch.bufferedAmount = 1000;
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    let answer: boolean | undefined;
    void s.drain().then((drained) => (answer = drained));

    s.giveUp();
    await vi.advanceTimersByTimeAsync(200);
    expect(answer).toBe(false);
  });

  it('truncates the retransmit buffer on ack and replays since lastIdx on resume', () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    s.sendChunk(chunk(0, 0, 8));
    s.sendChunk(chunk(1, 8, 8));
    s.sendChunk(chunk(2, 16, 8));
    ch.sent.length = 0;
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 0, uptoOffset: 8 });
    s.resume(0);
    expect(ch.sent.length).toBe(4);
  });

  it('fires onBackpressure(true) above high watermark and (false) below low watermark', () => {
    const ch = new FakeChannel();
    const events: boolean[] = [];
    const s = new ChunkSender({
      recordingId: 'r1',
      channel: ch as unknown as RTCDataChannel,
      onBackpressure: (p) => events.push(p),
    });
    ch.bufferedAmount = 17 * 1024 * 1024;
    s.sendChunk(chunk(0, 0, 8));
    ch.bufferedAmount = 4 * 1024 * 1024;
    s.drainQueue();
    expect(events).toEqual([true, false]);
  });

  it('computes a digest over sent payloads', async () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    s.sendChunk(chunk(0, 0, 4));
    const hex = await s.digestHex();
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps what was acknowledged across a rebind to a new channel', () => {
    const chA = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: chA as unknown as RTCDataChannel });
    s.sendChunk(chunk(0, 0, 8));
    s.sendChunk(chunk(1, 8, 8));
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 0, uptoOffset: 8 });
    s.rebind(new FakeChannel() as unknown as RTCDataChannel);
    expect(s.ackedBytes).toBe(8);
    s.resume(0);
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 1, uptoOffset: 16 });
    expect(s.ackedBytes).toBe(16);
  });

  it('rebinds to a new channel, replaying unacked chunks and un-pausing when bufferedAmount is low', () => {
    const chA = new FakeChannel();
    const chB = new FakeChannel();
    const backpressure: boolean[] = [];
    const s = new ChunkSender({
      recordingId: 'r1',
      channel: chA as unknown as RTCDataChannel,
      onBackpressure: (p) => backpressure.push(p),
    });

    for (let i = 0; i < 5; i++) {
      s.sendChunk(chunk(i, i * 8, 8));
    }
    expect(chA.sent).toHaveLength(10); // 5 chunks * (header + payload)

    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 2, uptoOffset: 24 });
    expect(s.lastAckedIdx).toBe(2);

    chA.readyState = 'closed';

    s.rebind(chB as unknown as RTCDataChannel);

    // Channel B starts with high bufferedAmount so resume queues chunks and pauses
    chB.bufferedAmount = 17 * 1024 * 1024;
    s.resume(2);

    expect(backpressure).toEqual([true]);
    expect(chB.sent).toHaveLength(0);

    // New chunk sent after resume must be queued behind chunks 3 and 4
    s.sendChunk(chunk(5, 40, 8));
    expect(chB.sent).toHaveLength(0);

    // Once B's bufferedAmount drops, drainQueue flushes chunks 3, 4, 5 in strict order and unpauses
    chB.bufferedAmount = 0;
    s.drainQueue();

    expect(backpressure).toEqual([true, false]);
    expect(chB.sent).toHaveLength(6);
    expect(chB.sent[0]).toBe(encodeChunkHeader({ idx: 3, offset: 24, size: 8, ts: 1 }));
    expect(chB.sent[2]).toBe(encodeChunkHeader({ idx: 4, offset: 32, size: 8, ts: 1 }));
    expect(chB.sent[4]).toBe(encodeChunkHeader({ idx: 5, offset: 40, size: 8, ts: 1 }));
  });

  // A chunk sent while the channel is dead (queued) must not overtake
  // the resume replay that arrives behind it. sendChunk always buffers before
  // queuing, so by the time resume(2) runs, chunk 5 is BOTH already queued
  // (from the dead-channel send) AND present in buffer.since(2) — the old
  // resume() appended the replay after the existing queue, producing wire
  // order 5,3,4,5 and letting the receiver's idx<=lastIdx dedupe discard the
  // real 3 and 4 forever.
  it('resume() merges the pending queue with the replay so wire order stays strictly increasing', () => {
    const chA = new FakeChannel();
    const chB = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: chA as unknown as RTCDataChannel });

    for (let i = 0; i < 5; i++) s.sendChunk(chunk(i, i * 8, 8)); // idx 0..4, sent on A
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 2, uptoOffset: 24 });

    chA.readyState = 'closed';
    s.sendChunk(chunk(5, 40, 8)); // idx 5, channel dead -> queued, not sent

    s.rebind(chB as unknown as RTCDataChannel);
    s.resume(2);

    const headers = chB.sent
      .filter((f): f is string => typeof f === 'string')
      .map((f) => decodeChunkHeader(f)!.idx);
    expect(headers).toEqual([3, 4, 5]);
  });

  // Reproduces: a chunk queues (and pauses the recorder) while the channel is
  // dead; rebind to a fresh open channel; resume() replays the queue but never
  // un-pauses, because onbufferedamountlow only fires on a threshold CROSSING
  // and a small replay never crosses it. The recorder stays paused forever.
  it('resume() un-pauses once the replay lands under the low watermark', () => {
    const chA = new FakeChannel();
    chA.readyState = 'closed';
    const backpressure: boolean[] = [];
    const s = new ChunkSender({
      recordingId: 'r1',
      channel: chA as unknown as RTCDataChannel,
      onBackpressure: (p) => backpressure.push(p),
    });

    s.sendChunk(chunk(0, 0, 8)); // channel dead -> queued, pauses
    expect(backpressure).toEqual([true]);

    const chB = new FakeChannel();
    s.rebind(chB as unknown as RTCDataChannel);
    s.resume(-1);

    expect(backpressure).toEqual([true, false]);
    expect(chB.sent).toHaveLength(2);
    expect(chB.sent[0]).toBe(encodeChunkHeader({ idx: 0, offset: 0, size: 8, ts: 1 }));
  });

  it('resume() with nothing queued just replays buffer.since(lastIdx) in order', () => {
    const ch = new FakeChannel();
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });

    for (let i = 0; i < 3; i++) s.sendChunk(chunk(i, i * 8, 8)); // idx 0..2, all sent, queue stays empty
    ch.sent.length = 0;

    s.resume(0);

    const headers = ch.sent
      .filter((f): f is string => typeof f === 'string')
      .map((f) => decodeChunkHeader(f)!.idx);
    expect(headers).toEqual([1, 2]);
  });

  it('abandons stream when a chunk would exceed backlog cap, notifies host and guest', () => {
    const ch = new FakeChannel();
    let errorReported: unknown = null;
    const s = new ChunkSender({
      recordingId: 'r1',
      channel: ch as unknown as RTCDataChannel,
      backlogCapBytes: 100,
      onError: (err) => { errorReported = err; },
    });
    s.sendChunk(chunk(0, 0, 80));
    expect((s as any).isAbandoned).toBe(false);
    ch.sent.length = 0;

    s.sendChunk(chunk(1, 80, 30));
    expect((s as any).isAbandoned).toBe(true);

    const controlMsg = ch.sent.find((msg) => typeof msg === 'string' && msg.includes('stream-abandoned'));
    expect(controlMsg).toBeDefined();
    const parsed = JSON.parse(controlMsg as string);
    expect(parsed.type).toBe('stream-abandoned');
    expect(parsed.recordingId).toBe('r1');

    expect(errorReported).toBeDefined();
    expect((errorReported as Error).message).toMatch(/backup/i);
  });

  it('drain() continues past 30s while progress is being made', async () => {
    const ch = new FakeChannel();
    ch.bufferedAmount = 1000;
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    s.sendChunk(chunk(0, 0, 8));
    const p = s.drain();

    // At 15s: progress happens (bufferedAmount decreases)
    await vi.advanceTimersByTimeAsync(15_000);
    ch.bufferedAmount = 500;

    // At 25s: progress happens again (ack received)
    await vi.advanceTimersByTimeAsync(10_000);
    s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 0, uptoOffset: 10 });

    // At 35s (>30s from start): drain must still be alive!
    await vi.advanceTimersByTimeAsync(10_000);
    ch.bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(200);

    await expect(p).resolves.toBe(true);
  });

  // A rebound sender must not put its backlog on a channel the host has not
  // bound a receiver to yet: those bytes land before the host knows where its
  // file stands, and the replay that follows sends them a second time.
  describe('while held for the host position', () => {
    it('queues a chunk without sending and without pausing the recorder', () => {
      const ch = new FakeChannel();
      const backpressure: boolean[] = [];
      const s = new ChunkSender({
        recordingId: 'r1',
        channel: ch as unknown as RTCDataChannel,
        onBackpressure: (p) => backpressure.push(p),
      });

      s.hold();
      s.sendChunk(chunk(0, 0, 8));

      expect(ch.sent).toHaveLength(0);
      expect(s.hasQueuedChunks).toBe(true);
      // A wait of a few seconds is not back pressure: a full or closed pipe
      // pauses the recorder, a hold does not.
      expect(backpressure).toEqual([]);
    });

    it('release() sends the held queue in idx order and does nothing when never held', () => {
      const ch = new FakeChannel();
      const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
      s.hold();
      s.sendChunk(chunk(0, 0, 8));
      s.sendChunk(chunk(1, 8, 8));
      expect(ch.sent).toHaveLength(0);

      s.release();
      const headers = ch.sent
        .filter((f): f is string => typeof f === 'string')
        .map((f) => decodeChunkHeader(f)!.idx);
      expect(headers).toEqual([0, 1]);

      // Never held: a queue that formed behind a full pipe is the pipe's to
      // drain, so release() leaves it alone.
      const full = new FakeChannel();
      full.bufferedAmount = 17 * 1024 * 1024;
      const s2 = new ChunkSender({ recordingId: 'r1', channel: full as unknown as RTCDataChannel });
      s2.sendChunk(chunk(0, 0, 8));
      full.bufferedAmount = 0;
      s2.release();
      expect(full.sent).toHaveLength(0);
      s2.drainQueue();
      expect(full.sent).toHaveLength(2);
    });

    it('drain() resolves false at once while held', async () => {
      const ch = new FakeChannel();
      const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
      s.hold();
      s.sendChunk(chunk(0, 0, 8));

      let result: boolean | undefined;
      void s.drain().then((v) => { result = v; });
      await vi.advanceTimersByTimeAsync(0);
      expect(result).toBe(false);
    });

    it('resume() keeps the replay queued while held, and release() sends it', () => {
      const ch = new FakeChannel();
      const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
      for (let i = 0; i < 3; i++) s.sendChunk(chunk(i, i * 8, 8));
      s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 0, uptoOffset: 8 });
      ch.sent.length = 0;

      s.hold();
      s.resume(0);
      expect(ch.sent).toHaveLength(0);
      expect(s.hasQueuedChunks).toBe(true);

      s.release();
      const headers = ch.sent
        .filter((f): f is string => typeof f === 'string')
        .map((f) => decodeChunkHeader(f)!.idx);
      expect(headers).toEqual([1, 2]);
    });

    it('a second hold() restarts the five second wait', async () => {
      const ch = new FakeChannel();
      const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
      s.hold();
      s.sendChunk(chunk(0, 0, 8));

      await vi.advanceTimersByTimeAsync(3000);
      s.hold();
      await vi.advanceTimersByTimeAsync(3000);
      expect(ch.sent).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(RESUME_ANSWER_TIMEOUT_MS);
      expect(ch.sent).toHaveLength(2);
    });

    it('release() cancels the hold timer so a subsequent hold does not expire early', async () => {
      const ch = new FakeChannel();
      const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
      s.hold();
      await vi.advanceTimersByTimeAsync(2000);
      s.release();

      s.hold();
      s.sendChunk(chunk(0, 0, 8));

      // 3000 ms more reaches the first hold's 5 s mark, but only 3 s of the second hold.
      await vi.advanceTimersByTimeAsync(3000);
      expect(ch.sent).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(2000);
      expect(ch.sent).toHaveLength(2);
    });

    /** Two chunks went out into a channel that nobody has answered on, and the hold ran out. */
    async function heldWithoutAnswer() {
      const ch = new FakeChannel();
      const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
      s.hold();
      s.sendChunk(chunk(0, 0, 8));
      s.sendChunk(chunk(1, 8, 8));
      await vi.advanceTimersByTimeAsync(RESUME_ANSWER_TIMEOUT_MS);
      expect(ch.sent).toHaveLength(4);
      return s;
    }
    const drained = (s: ChunkSender) => {
      const seen: { answer?: boolean } = {};
      void s.drain().then((v) => (seen.answer = v));
      return seen;
    };

    it('drain() says false when the hold ran out and nobody acknowledged what went out', async () => {
      const seen = drained(await heldWithoutAnswer());
      await vi.advanceTimersByTimeAsync(DRAIN_NO_PROGRESS_TIMEOUT_MS - 1000);
      expect(seen.answer).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1100);
      expect(seen.answer).toBe(false);
    });

    it.each([
      { word: 'acknowledges every chunk', says: (s: ChunkSender) => s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 1, uptoOffset: 16 }) },
      { word: 'acknowledges a chunk', says: (s: ChunkSender) => s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 0, uptoOffset: 8 }) },
      { word: 'says where its file stands', says: (s: ChunkSender) => s.resume(1) },
      { word: 'answers with nothing to replay', says: (s: ChunkSender) => s.release() },
    ])('drain() says true when the hold ran out and the host then $word', async ({ says }) => {
      const s = await heldWithoutAnswer();
      const seen = drained(s);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(seen.answer).toBeUndefined();
      says(s);
      await vi.advanceTimersByTimeAsync(100);
      expect(seen.answer).toBe(true);
    });

    it('drain() says true at once when the host answered in time, and when nothing was outstanding', async () => {
      const ch = new FakeChannel();
      const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
      s.hold();
      s.sendChunk(chunk(0, 0, 8));
      s.resume(-1);
      s.release();
      await expect(s.drain()).resolves.toBe(true);

      s.handleControl({ type: 'ack', recordingId: 'r1', uptoIdx: 0, uptoOffset: 8 });
      s.hold();
      await vi.advanceTimersByTimeAsync(RESUME_ANSWER_TIMEOUT_MS);
      await expect(s.drain()).resolves.toBe(true);
    });
  });
});

describe('ChunkSender — a failing send must not escape', () => {
  function chunk(idx: number, size = 8) {
    return { header: { idx, offset: idx * size, size, ts: 0 }, payload: new Uint8Array(size).buffer };
  }

  // send() can throw even after readyState says 'open' — the channel can close
  // in between. The throw used to escape through onbufferedamountlow, and from
  // drain()'s setTimeout loop it left that promise permanently unsettled, so
  // finalizing hung forever instead of failing.
  it('requeues instead of throwing when send() fails', () => {
    let fail = true;
    const sent: unknown[] = [];
    const channel = {
      readyState: 'open',
      bufferedAmount: 0,
      send: (d: unknown) => {
        if (fail) throw new DOMException('closed', 'InvalidStateError');
        sent.push(d);
      },
    } as unknown as RTCDataChannel;

    const s = new ChunkSender({ recordingId: 'r', channel });
    expect(() => s.sendChunk(chunk(0))).not.toThrow();
    expect(sent).toHaveLength(0);

    // Recovered channel: the chunk is still queued and goes out in order.
    fail = false;
    expect(() => s.drainQueue()).not.toThrow();
    expect(sent).toHaveLength(2); // header + payload
  });

  it('drain() settles rather than hanging when the channel is broken', async () => {
    vi.useFakeTimers();
    try {
      const channel = {
        readyState: 'open',
        bufferedAmount: 1,
        send: () => { throw new Error('gone'); },
      } as unknown as RTCDataChannel;
      const s = new ChunkSender({ recordingId: 'r', channel });
      s.sendChunk(chunk(0));
      const settled = s.drain();
      await vi.advanceTimersByTimeAsync(31_000);
      await expect(settled).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ChunkSender: the finish message, when the host asks where to go on', () => {
  const FINISH = '{"type":"recording-finalized"}';
  /** What went over the channel: the pieces by number, and the finish message. */
  const order = (ch: FakeChannel) =>
    ch.sent.filter((m): m is string => typeof m === 'string').map((m) => (m === FINISH ? 'finish' : decodeChunkHeader(m)!.idx));
  const finished = (ch: FakeChannel) => {
    const s = new ChunkSender({ recordingId: 'r1', channel: ch as unknown as RTCDataChannel });
    for (let i = 0; i < 3; i++) s.sendChunk(chunk(i, i * 8, 8));
    s.finishMessage = FINISH;
    ch.sent.length = 0;
    return s;
  };

  it('is sent again behind the last piece that is sent again, once for each question', () => {
    const ch = new FakeChannel();
    const s = finished(ch);
    s.drainQueue();
    expect(order(ch)).toEqual([]);
    s.resume(-1);
    expect(order(ch)).toEqual([0, 1, 2, 'finish']);
    s.resume(1);
    s.drainQueue();
    expect(order(ch)).toEqual([0, 1, 2, 'finish', 2, 'finish']);
    s.resume(2);
    expect(order(ch).slice(6)).toEqual(['finish']);
  });

  it('waits for the pieces that a full channel or a hold keeps back', () => {
    vi.useFakeTimers();
    try {
      const ch = new FakeChannel();
      const s = finished(ch);
      ch.bufferedAmount = 17 * 1024 * 1024;
      s.resume(-1);
      expect(order(ch)).toEqual([]);
      ch.bufferedAmount = 0;
      s.drainQueue();
      expect(order(ch)).toEqual([0, 1, 2, 'finish']);

      ch.sent.length = 0;
      s.hold();
      s.resume(1);
      expect(order(ch)).toEqual([]);
      s.release();
      expect(order(ch)).toEqual([2, 'finish']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes over the channel that replaced a closed one, behind the pieces, and only once', () => {
    const dead = new FakeChannel();
    const s = finished(dead);
    dead.readyState = 'closed';
    s.resume(-1);
    const next = new FakeChannel();
    s.rebind(next as unknown as RTCDataChannel);
    s.resume(-1);
    expect(order(dead)).toEqual([]);
    expect(order(next)).toEqual([0, 1, 2, 'finish']);
  });

  it.each(['giveUp', 'defer'] as const)('is not sent for a stream that ended with %s()', (how) => {
    const ch = new FakeChannel();
    const s = finished(ch);
    s[how]();
    s.resume(-1);
    expect(ch.sent).not.toContain(FINISH);
  });
});
