import { afterEach, beforeEach, describe, it, expect, vi, type MockInstance } from 'vitest';
import { endsCaptureOnFatalClose, phaseOnFatalClose } from '@/hooks/useRoom';
import { allWriters, bindGuestChannel, bindHostChannel, endHostRecording, endGuestRecording, type RecordingHandles } from '@/hooks/recording-controller';
import { ChunkReceiver } from '@/lib/chunk-receiver';
import { ChunkSender } from '@/lib/chunk-sender';
import { fileVerdict } from '@/lib/sync-report';
import { ChunkRecorder, RECORDER_STOP_TIMEOUT_MS } from '@/lib/recorder';
import { PcmRecorder } from '@/lib/pcm-recorder';
import { wavHeader } from '@/lib/wav';
import { SignalClient } from '@/lib/signal';
import * as backupRecorder from '@/lib/backup-recorder';
import {
  decodeChunkHeader,
  encodeChunkHeader,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_HEARTBEAT_TIMEOUT_MS,
} from '@openmeet/protocol';

/**
 * Regression guards for data-loss bugs. Each of these
 * FAILS on the code as it was: every one of them lost recordings silently,
 * with the UI still reading "Recording".
 */

describe('phaseOnFatalClose — a terminal close must not unmount a live recording', () => {
  // Switching phase unmounts CallStage, which removes "End & save", which is
  // the only thing that closes the file handles.
  it('holds the phase while recording or finalizing', () => {
    expect(phaseOnFatalClose('recording', 4001)).toBeNull();
    expect(phaseOnFatalClose('recording', 4002)).toBeNull();
    expect(phaseOnFatalClose('finalizing', 4003)).toBeNull();
  });

  it('still ends the room when nothing is being recorded', () => {
    expect(phaseOnFatalClose('in-call', 4001)).toMatchObject({ phase: 'full' });
    expect(phaseOnFatalClose('lobby', 4002)).toMatchObject({ phase: 'not-found' });
    expect(phaseOnFatalClose('connecting', 4003)).toMatchObject({ phase: 'not-found' });
  });

  it('handles replaced host close code 4006', () => {
    expect(phaseOnFatalClose('in-call', 4006)).toEqual({ phase: 'replaced' });
    expect(phaseOnFatalClose('recording', 4006)).toBeNull();
  });
});

describe('endsCaptureOnFatalClose: a terminal close ends only a guest capture that is still starting', () => {
  it('ends a guest capture that has not reached recording', () => {
    expect(endsCaptureOnFatalClose('guest', true, 'connecting')).toBe(true);
    expect(endsCaptureOnFatalClose('guest', true, 'in-call')).toBe(true);
  });

  it('leaves a capture that is recording or saving to the held call screen', () => {
    expect(endsCaptureOnFatalClose('guest', true, 'recording')).toBe(false);
    expect(endsCaptureOnFatalClose('guest', true, 'finalizing')).toBe(false);
  });

  it('never ends a host take, and has nothing to end without a capture', () => {
    expect(endsCaptureOnFatalClose('host', true, 'in-call')).toBe(false);
    expect(endsCaptureOnFatalClose('guest', false, 'connecting')).toBe(false);
  });
});

describe('allWriters — the last-resort commit must close every open file', () => {
  // pagehide and unmount closed hostWriter and guestWriter only, leaving both
  // WAV masters, every screen segment and every guest-2+ file at 0 bytes.
  it('returns all eight writer slots, not just the first two', () => {
    const w = (fileName: string) => ({ fileName, close: vi.fn() }) as never;
    const h: RecordingHandles = {
      recordingId: 'r',
      hostWriter: w('host.mp4'),
      guestWriter: w('guest.mp4'),
      hostWavWriter: w('host.wav'),
      guestWavWriter: w('guest.wav'),
      screenWriters: [w('screen1.mp4'), w('screen2.mp4')],
      extraWriters: [w('guest2.mp4'), w('guest2.wav')],
    };
    expect(allWriters(h).map((x) => x.fileName)).toEqual([
      'host.mp4', 'guest.mp4', 'host.wav', 'guest.wav',
      'screen1.mp4', 'screen2.mp4', 'guest2.mp4', 'guest2.wav',
    ]);
  });

  it('skips slots that were never opened', () => {
    expect(allWriters({ recordingId: 'r' })).toEqual([]);
  });
});

describe('endHostRecording — waits per FILE, not just the camera', () => {
  const writer = () => ({
    write: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    fileName: 'f',
  });

  function receiver() {
    return new ChunkReceiver({ recordingId: 'r', writer: writer() as never, sendControl: () => {} });
  }

  // The WAV's real data size is the LAST chunk on the audio channel. The host
  // used to wait only on the camera channel — a different SCTP stream with no
  // ordering guarantee — so it could close a WAV still declaring size 0.
  it('does not close the WAV writer until the audio channel has finalized', async () => {
    const wavRecv = receiver();
    const camRecv = receiver();
    const guestWav = writer();
    const h: RecordingHandles = {
      recordingId: 'r',
      receiver: camRecv,
      channelRef: { current: { readyState: 'open' } as RTCDataChannel },
      guestReceivers: new Map([
        ['p:wav', { receiver: wavRecv, ref: { current: { readyState: 'open' } as RTCDataChannel } }],
      ]),
      guestWavWriter: guestWav as never,
      wavReceiver: wavRecv,
    };

    // Camera finalizes immediately; the WAV has not.
    await camRecv.handleMessage(
      JSON.stringify({ type: 'recording-finalized', recordingId: 'r', totalBytes: 1, sha256: 'a' })
    );

    let closed = false;
    const done = endHostRecording(h).then(() => { closed = true; });
    await new Promise((r) => setTimeout(r, 50));
    expect(closed, 'closed the WAV while its channel was still finalizing').toBe(false);

    await wavRecv.handleMessage(
      JSON.stringify({ type: 'recording-finalized', recordingId: 'r', totalBytes: 1, sha256: 'b' })
    );
    await done;
    expect(closed).toBe(true);
    expect(guestWav.close).toHaveBeenCalled();
  }, 20_000);

  // A guest whose first chunk had not landed had bytesWritten === 0, so the old
  // gate skipped the wait entirely — the take that most needed grace got none.
  it('waits even when no bytes have arrived yet', async () => {
    const recv = receiver();
    const h: RecordingHandles = {
      recordingId: 'r',
      receiver: recv,
      channelRef: { current: { readyState: 'open' } as RTCDataChannel },
    };
    let closed = false;
    const done = endHostRecording(h).then(() => { closed = true; });
    await new Promise((r) => setTimeout(r, 50));
    expect(closed, 'skipped the wait for a guest with zero bytes written').toBe(false);
    await recv.handleMessage(
      JSON.stringify({ type: 'recording-finalized', recordingId: 'r', totalBytes: 0, sha256: '' })
    );
    await done;
  }, 20_000);

  it('does not wait when no guest channel was ever bound', async () => {
    const h: RecordingHandles = { recordingId: 'r', receiver: receiver(), channelRef: { current: null } };
    await expect(endHostRecording(h)).resolves.toBeDefined();
  });

  it('stops host recorders before a never-finalizing guest wait resolves', async () => {
    vi.useFakeTimers();
    try {
      const recv = receiver();
      const hostRecorder = {
        stopAndFlush: vi.fn().mockResolvedValue(undefined),
      };
      const hostPcm = {
        stopAndFlush: vi.fn().mockResolvedValue(undefined),
      };
      const h: RecordingHandles = {
        recordingId: 'r',
        receiver: recv,
        channelRef: { current: { readyState: 'open' } as RTCDataChannel },
        hostRecorder: hostRecorder as never,
        hostPcm: hostPcm as never,
      };

      let done = false;
      const endPromise = endHostRecording(h).then(() => { done = true; });

      await vi.advanceTimersByTimeAsync(10);
      expect(hostRecorder.stopAndFlush).toHaveBeenCalled();
      expect(hostPcm.stopAndFlush).toHaveBeenCalled();
      expect(done).toBe(false);

      await vi.advanceTimersByTimeAsync(45_000);
      await endPromise;
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // Fragments are progress by the per-file rule, so a guest that keeps sending
  // decides when the host may close its file. The take's hard cap ends that.
  it('caps the guest wait when fragments keep arriving', async () => {
    vi.useFakeTimers();
    try {
      const recv = receiver();
      const h: RecordingHandles = {
        recordingId: 'r',
        receiver: recv,
        channelRef: { current: { readyState: 'open' } as RTCDataChannel },
      };
      let done = false;
      const endPromise = endHostRecording(h).then(() => { done = true; });

      // One fragment every 10 s: the 45 s no-progress rule never fires, so only
      // the overall cap can end the wait.
      for (let i = 0; i < 12; i++) {
        await vi.advanceTimersByTimeAsync(10_000);
        await recv.handleMessage(encodeChunkHeader({ idx: i, offset: i * 4, size: 4, ts: 1 }));
        await recv.handleMessage(new Uint8Array(4).buffer);
        // 40 s in: an honest guest still draining its tail keeps its grace.
        if (i === 3) expect(done, 'gave up on a guest that was still sending').toBe(false);
        // 60 s in: still making progress, so only the two-minute cap may end
        // this wait.
        if (i === 5) expect(done, 'gave up before the hard cap').toBe(false);
      }

      expect(done).toBe(true);
      expect(recv.isTimedOut).toBe(true);
      await endPromise;
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes no header of its own over a guest WAV header that is still being written', async () => {
    const wav = writer();
    let finishWrite!: () => void;
    const held = new Promise<void>((r) => { finishWrite = r; });
    const recv = new ChunkReceiver({ recordingId: 'r', writer: wav as never, sendControl: () => {} });
    const h: RecordingHandles = {
      recordingId: 'r',
      guestReceivers: new Map([
        ['p:wav', { receiver: recv, ref: { current: { readyState: 'open' } as RTCDataChannel } }],
      ]),
      guestWavWriter: wav as never,
      wavReceiver: recv,
    };
    const fmt = { sampleRate: 48000, channels: 1, bitDepth: 24 };
    const send = (idx: number, offset: number, data: ArrayBuffer) => {
      void recv.handleMessage(encodeChunkHeader({ idx, offset, size: data.byteLength, ts: 1 }));
      return recv.handleMessage(data);
    };
    await send(0, 0, wavHeader(fmt, 0));
    await send(1, 80, new ArrayBuffer(300));

    const done = endHostRecording(h);
    const finalHeader = wavHeader(fmt, 300);
    wav.write.mockReturnValueOnce(held);
    wav.close.mockImplementation(async () => finishWrite());
    const last = send(2, 0, finalHeader);
    await recv.handleMessage(
      JSON.stringify({ type: 'recording-finalized', recordingId: 'r', totalBytes: 380, sha256: 'a' })
    );
    await Promise.all([done, last]);

    const headers = wav.write.mock.calls.filter(([offset]) => offset === 0);
    expect(headers).toHaveLength(2);
    expect(headers[1]![1]).toBe(finalHeader);
  });

  it('resolves receiver wait early when its channel has closed', async () => {
    const recv = receiver();
    const h: RecordingHandles = {
      recordingId: 'r',
      receiver: recv,
      channelRef: { current: { readyState: 'closed' } as RTCDataChannel },
    };
    let done = false;
    const endPromise = endHostRecording(h).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 10));
    await endPromise;
    expect(done).toBe(true);
  });

  it('keeps receiver pending on rebind after an earlier channel closed until finalized on new channel', async () => {
    const recv = receiver();
    function makeChannel() {
      const ch = {
        binaryType: '',
        readyState: 'open',
        onmessage: null as ((ev: MessageEvent) => void) | null,
        onclose: null as ((ev: Event) => void) | null,
        close() {
          ch.readyState = 'closed';
          ch.onclose?.(new Event('close'));
        },
      };
      return ch as unknown as RTCDataChannel & { close(): void };
    }

    const channelA = makeChannel();
    const channelB = makeChannel();

    bindHostChannel(channelA, recv);
    channelA.close();

    bindHostChannel(channelB, recv);

    let finalized = false;
    const finalizePromise = recv.whenFinalized(30_000).then(() => {
      finalized = true;
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(finalized).toBe(false);

    channelB.onmessage?.({
      data: JSON.stringify({
        type: 'recording-finalized',
        recordingId: 'r',
        totalBytes: 1234,
        sha256: 'abc',
      }),
    } as MessageEvent);

    await finalizePromise;
    expect(finalized).toBe(true);
  });
});

describe('ChunkSender — head-of-line ordering', () => {
  /**
   * A channel that reports a buffer between the two watermarks. That window is
   * where the bug lived: not congested enough to queue, so every new chunk was
   * sent directly — overtaking whatever was already waiting.
   */
  function channel(state = 'open') {
    const sent: number[] = [];
    return {
      ch: {
        readyState: state,
        bufferedAmount: 0,
        send(d: unknown) {
          if (typeof d === 'string') sent.push(JSON.parse(d).idx);
        },
      } as unknown as RTCDataChannel,
      sent,
    };
  }
  const chunk = (idx: number) => ({
    header: { idx, offset: idx * 8, size: 8, ts: 0 },
    payload: new Uint8Array(8).buffer,
  });

  // Wire order must equal produced order. Out of order, the receiver's
  // `idx <= lastIdx` dedupe discards the overtaken chunks PERMANENTLY, and
  // positional writes leave a zero-filled hole with nothing thrown.
  it('never lets a new chunk overtake a queued one', async () => {
    const { ch, sent } = channel();
    const s = new ChunkSender({ recordingId: 'r', channel: ch });

    // Congested: this one queues.
    (ch as { bufferedAmount: number }).bufferedAmount = 32 * 1024 * 1024;
    s.sendChunk(chunk(0));
    expect(sent).toEqual([]);

    // Buffer drops between the watermarks — the old code sent this immediately,
    // ahead of chunk 0.
    (ch as { bufferedAmount: number }).bufferedAmount = 12 * 1024 * 1024;
    s.sendChunk(chunk(1));

    (ch as { bufferedAmount: number }).bufferedAmount = 0;
    s.drainQueue();
    expect(sent, 'chunk 1 overtook chunk 0 and the receiver would drop 0').toEqual([0, 1]);
  });

  it('pauses the recorder while the channel is closed, so the queue cannot run away', () => {
    const { ch } = channel('closed');
    const paused: boolean[] = [];
    const s = new ChunkSender({ recordingId: 'r', channel: ch, onBackpressure: (p) => paused.push(p) });
    s.sendChunk(chunk(0));
    expect(paused, 'a closed channel queued without pausing: ~3.4 GB/hr until OOM').toContain(true);
  });
});

describe('ChunkRecorder.stopAndFlush — cannot hang finalize', () => {
  // onstop never arrives from a recorder whose encoder errored or whose track
  // was pulled. Finalize awaits this BEFORE any writer.close(), so a hang means
  // no file is ever closed and the whole take is lost.
  it('resolves via the timeout when onstop never fires', async () => {
    vi.useFakeTimers();
    try {
      const errors: unknown[] = [];
      const dead = {
        state: 'recording',
        start() {},
        stop() {/* deliberately never fires onstop */},
        ondataavailable: null,
        onstop: null,
        onerror: null,
      };
      const rec = new ChunkRecorder({
        stream: {} as MediaStream,
        mimeType: 'video/mp4',
        mrFactory: () => dead as unknown as MediaRecorder,
        onChunk: () => {},
        onError: (e) => errors.push(e),
      });
      rec.start();
      let settled = false;
      const p = rec.stopAndFlush().then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(RECORDER_STOP_TIMEOUT_MS + 100);
      await p;
      expect(settled, 'finalize hung, so no writer was ever closed').toBe(true);
      expect(errors).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('wavHeader — RF64 past 4 GiB', () => {
  const u32 = (b: ArrayBuffer, off: number) => new DataView(b).getUint32(off, true);
  const tag = (b: ArrayBuffer, off: number) => new TextDecoder().decode(new Uint8Array(b, off, 4));

  // setUint32 takes the value mod 2^32, so a >4 GiB session would declare a wrong
  // SMALL number and every decoder would stop there. RF64 carries the real size
  // in 64 bits instead.
  it('writes the real 64-bit data size instead of wrapping a data size past 2^32', () => {
    const fmt = { sampleRate: 48000, channels: 2, bitDepth: 24 };
    const over = 5_184_000_000; // ~5 hours of 24-bit/48k stereo
    const h = wavHeader(fmt, over);
    const v = new DataView(h);
    expect(tag(h, 0)).toBe('RF64');
    expect(tag(h, 12)).toBe('ds64');
    expect(v.getBigUint64(28, true), 'wrapped to a wrong small number').toBe(5_184_000_000n);
    expect(v.getBigUint64(36, true)).toBe(864_000_000n);
    expect(u32(h, 4)).toBe(0xffff_ffff);
    expect(u32(h, 76)).toBe(0xffff_ffff);
  });

  it('leaves ordinary sizes exactly as they are', () => {
    const h = wavHeader({ sampleRate: 44100, channels: 2, bitDepth: 24 }, 2_669_814);
    expect(tag(h, 0)).toBe('RIFF');
    expect(u32(h, 76)).toBe(2_669_814);
    expect(u32(h, 4)).toBe(2_669_814 + 72);
  });
});

describe('decodeChunkHeader — rejects indices that are not safe integers', () => {
  /**
   * Infinity and NaN cannot reach here: JSON.stringify turns them into `null`,
   * which a `typeof !== 'number'` check rejects.
   *
   * The CONSEQUENCE is reachable though, via a value JSON carries perfectly
   * well. 1e300 is a finite number, passes `typeof === 'number'` and `>= 0`, and
   * would set the receiver's lastIdx to 1e300 — after which its
   * `idx <= lastIdx` dedupe silently discards every remaining chunk for that
   * file, with nothing thrown on either side.
   */
  it('rejects a huge non-safe integer, which JSON does carry', () => {
    for (const field of ['idx', 'offset', 'size'] as const) {
      const h = { idx: 1, offset: 0, size: 8, ts: 0, [field]: 1e300 };
      expect(decodeChunkHeader(JSON.stringify(h)), `${field}=1e300 was accepted`).toBeNull();
    }
  });

  it('rejects a fractional index', () => {
    expect(decodeChunkHeader(JSON.stringify({ idx: 1.5, offset: 0, size: 8, ts: 0 }))).toBeNull();
  });

  // Belt and braces: these serialize to null, so they were already rejected.
  it('rejects Infinity and NaN (which JSON flattens to null anyway)', () => {
    for (const bad of [Infinity, -Infinity, NaN]) {
      expect(decodeChunkHeader(JSON.stringify({ idx: bad, offset: 0, size: 8, ts: 0 }))).toBeNull();
    }
  });

  it('still accepts an ordinary header', () => {
    expect(decodeChunkHeader(JSON.stringify({ idx: 3, offset: 24, size: 8, ts: 5 })))
      .toEqual({ idx: 3, offset: 24, size: 8, ts: 5 });
  });
});

describe('SignalClient — the heartbeat enforces a reply deadline', () => {
  class FakeWs {
    static last: FakeWs | null = null;
    readyState = 1;
    closed = false;
    sent: string[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onclose: ((e?: { code?: number }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() { FakeWs.last = this; }
    send(d: string) { this.sent.push(d); }
    close() { this.closed = true; this.readyState = 3; this.onclose?.({ code: 1006 }); }
  }

  // Pings went out but nothing read a reply, and WS_HEARTBEAT_TIMEOUT_MS had
  // zero references. On a half-open socket readyState stayed 1, onclose never
  // fired and reconnect never ran — so recording-stop was never delivered.
  it('closes a socket that stops replying, so reconnect can run', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    try {
      const c = new SignalClient({
        wsBase: 'wss://x', slug: 'aaa-bbbb-ccc', displayName: 'n', userAgent: 'u',
        wsFactory: () => new FakeWs() as never,
      });
      c.connect();
      // Hold THIS socket. Once it closes, reconnect makes a new one and
      // FakeWs.last points at the fresh, healthy replacement.
      const ws = FakeWs.last!;
      ws.onopen!();
      vi.advanceTimersByTime(WS_HEARTBEAT_INTERVAL_MS + 10);
      expect(ws.closed, 'closed a healthy socket').toBe(false);

      // Silence past the deadline.
      vi.advanceTimersByTime(WS_HEARTBEAT_TIMEOUT_MS + WS_HEARTBEAT_INTERVAL_MS);
      expect(ws.closed, 'a half-open socket was never detected').toBe(true);
      // And the close must lead somewhere: reconnect opened a replacement.
      expect(FakeWs.last, 'closed without reconnecting').not.toBe(ws);
    } finally {
      vi.useRealTimers();
    }
  });

  it('any inbound frame counts as liveness, not just pong', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    try {
      const c = new SignalClient({
        wsBase: 'wss://x', slug: 'aaa-bbbb-ccc', displayName: 'n', userAgent: 'u',
        wsFactory: () => new FakeWs() as never,
      });
      c.connect();
      const ws = FakeWs.last!;
      ws.onopen!();
      for (let t = 0; t < WS_HEARTBEAT_TIMEOUT_MS * 2; t += WS_HEARTBEAT_INTERVAL_MS) {
        vi.advanceTimersByTime(WS_HEARTBEAT_INTERVAL_MS);
        ws.onmessage!({ data: JSON.stringify({ type: 'presence', micOn: true, camOn: true, screenSharing: false, from: 'host' }) });
      }
      expect(ws.closed, 'tore down a connection that was actively relaying').toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('endGuestRecording — never sends finalized while chunks are still queued', () => {
  it('does not send recording-finalized when chunks remain queued', async () => {
    vi.useFakeTimers();
    try {
      const ch = {
        readyState: 'open',
        bufferedAmount: 17 * 1024 * 1024,
        send: vi.fn(),
        addEventListener: vi.fn(),
      } as unknown as RTCDataChannel;

      const sender = new ChunkSender({ recordingId: 'r', channel: ch });
      sender.sendChunk({
        header: { idx: 0, offset: 0, size: 8, ts: 1 },
        payload: new ArrayBuffer(8),
      });

      const h = {
        recordingId: 'r',
        channel: ch,
        sender,
      } as unknown as RecordingHandles;

      const endPromise = endGuestRecording(h);
      await vi.advanceTimersByTimeAsync(35_000);
      await endPromise;

      const sentFinalized = vi.mocked(ch.send).mock.calls.some((call) => {
        const arg = call[0];
        return typeof arg === 'string' && (arg as string).includes('recording-finalized');
      });
      expect(sentFinalized).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('endGuestRecording — the backups stop with the recorders, not after the drain', () => {
  it('stops both backups while a stream that cannot drain is still waiting', async () => {
    let releaseDrain!: (drained: boolean) => void;
    const order: string[] = [];
    const sender = {
      drain: () =>
        new Promise<boolean>((resolve) => {
          releaseDrain = resolve;
        }),
      digestHex: async () => 'abc',
      isAbandoned: false,
      hasQueuedChunks: true,
      lastAckedIdx: 0,
    };
    const backupBlob = new Blob(['b']);
    const wavBlob = new Blob(['w']);
    const handles = {
      recordingId: 'r',
      channel: { readyState: 'open', send: vi.fn() },
      sender,
      guestRecorder: {
        stopAndFlush: async () => {
          order.push('recorder');
        },
      },
      backup: {
        stop: async () => {
          order.push('backup');
          return backupBlob;
        },
      },
      wavBackup: {
        stop: async () => {
          order.push('wavBackup');
          return wavBlob;
        },
      },
    } as never;

    const ended = endGuestRecording(handles);
    // Everything that does not wait on the drain has run by the next task.
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The stream is still undrained, and the backups are no longer recording.
    expect(order).toEqual(['recorder', 'backup', 'wavBackup']);

    releaseDrain(false);
    const result = await ended;
    expect(result.drained).toBe(false);
    expect(result.backup).toBe(backupBlob);
    expect(result.wavBackup).toBe(wavBlob);
  });

  it('tells the host the file is final before a failed backup stop is reported', async () => {
    const channel = { readyState: 'open', send: vi.fn() };
    const sender = {
      drain: async () => true,
      digestHex: async () => 'abc',
      isAbandoned: false,
      hasQueuedChunks: false,
      lastAckedIdx: 1,
    };
    const handles = {
      recordingId: 'r',
      channel,
      sender,
      backup: {
        stop: async () => {
          throw new Error('backup stop failed');
        },
      },
    } as never;

    await expect(endGuestRecording(handles)).rejects.toThrow('backup stop failed');
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(channel.send.mock.calls[0]![0]).type).toBe('recording-finalized');
  });

  /** A guest who shares a screen that cannot be sent yet. `stopped` lists what has ended, in order. */
  function sharingGuest() {
    const stopped: string[] = [];
    const sent: string[] = [];
    let release!: () => void;
    const screenSent = new Promise<boolean>((resolve) => (release = () => resolve(true)));
    const recorder = (name: string) => ({
      stopAndFlush: async () => {
        await Promise.resolve();
        stopped.push(name);
      },
    });
    const backup = (name: string) => ({
      stop: async (): Promise<Blob | null> => {
        stopped.push(`${name} Backup`);
        return null;
      },
      whenFlushed: vi.fn().mockResolvedValue(undefined),
      whenOpen: async () => {},
      dirName: null,
    });
    const channel = (name: string) => ({
      readyState: 'open',
      send: (json: string) => sent.push(`${name} ${JSON.parse(json).type}`),
      close: () => sent.push(`${name} closed`),
    });
    const sender = (drain: () => Promise<boolean>) => ({
      drain,
      digestHex: async () => 'abc',
      isAbandoned: false,
      hasQueuedChunks: false,
      lastSentIdx: 1,
      lastAckedIdx: 1,
    });
    const screenBackup = backup('screen');
    const handles = {
      recordingId: 'r',
      guestRecorder: recorder('camera'),
      guestPcm: recorder('WAV'),
      screenRecorder: recorder('screen'),
      backup: backup('camera'),
      wavBackup: backup('WAV'),
      screenBackup,
      channel: channel('camera'),
      sender: sender(async () => true),
      wavChannel: channel('WAV'),
      wavSender: sender(async () => true),
      screenChannel: channel('screen'),
      screenSender: sender(() => screenSent),
    };
    return { h: handles as unknown as RecordingHandles, handles, screenBackup, stopped, sent, release };
  }
  const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('stops every recorder and Backup at once, while the shared screen is still being sent', async () => {
    const { h, screenBackup, stopped, sent, release } = sharingGuest();
    const ended = endGuestRecording(h);
    await nextTask();

    expect([...stopped].sort()).toEqual(['WAV', 'WAV Backup', 'camera', 'camera Backup', 'screen', 'screen Backup']);
    // The screen's Backup is fed by the screen's recorder, so it closes after the last piece.
    expect(stopped.indexOf('screen Backup')).toBeGreaterThan(stopped.indexOf('screen'));
    // The host gives a silent file up after 45 s, so the whole files do not wait for the screen.
    expect([...sent].sort()).toEqual(['WAV recording-finalized', 'camera recording-finalized']);

    release();
    await ended;
    expect(sent.slice(2)).toEqual(['screen recording-finalized', 'screen closed']);
    expect(h.screenBackups).toEqual([screenBackup]);
  });

  it('drains the WAV only once its recorder has handed over the final header', async () => {
    const { h, handles, release } = sharingGuest();
    let header!: () => void;
    const drained: string[] = [];
    handles.guestPcm.stopAndFlush = () => new Promise<void>((resolve) => (header = resolve));
    handles.wavSender.drain = async () => {
      drained.push('WAV');
      return true;
    };
    release();
    const ended = endGuestRecording(h);
    await nextTask();
    expect(drained).toEqual([]);
    header();
    await ended;
    expect(drained).toEqual(['WAV']);
  });

  it('stops the others when the camera recorder never reports its stop', async () => {
    const { h, handles, stopped } = sharingGuest();
    handles.guestRecorder.stopAndFlush = () => {
      stopped.push('camera');
      return new Promise<void>(() => {});
    };
    void endGuestRecording(h);
    await nextTask();
    expect([...stopped].sort()).toEqual(['WAV', 'WAV Backup', 'camera', 'camera Backup', 'screen', 'screen Backup']);
  });

  it('tells the host every file is final before a failed stop of the screen’s Backup is reported', async () => {
    const { h, screenBackup, sent, release } = sharingGuest();
    screenBackup.stop = async () => {
      throw new Error('screen Backup stop failed');
    };
    release();
    await expect(endGuestRecording(h)).rejects.toThrow('screen Backup stop failed');
    expect([...sent].sort()).toEqual([
      'WAV recording-finalized',
      'camera recording-finalized',
      'screen closed',
      'screen recording-finalized',
    ]);
    expect(sent.indexOf('screen closed')).toBeGreaterThan(sent.indexOf('screen recording-finalized'));
  });

  it('calls onCaptured once after all flushes settle while drains and screen backup stop are still pending', async () => {
    const { h, handles, sent } = sharingGuest();
    let releaseCamDrain!: (v: boolean) => void;
    let releaseWavDrain!: (v: boolean) => void;
    handles.sender.drain = () => new Promise<boolean>((r) => (releaseCamDrain = r));
    handles.wavSender.drain = () => new Promise<boolean>((r) => (releaseWavDrain = r));
    handles.screenBackup.stop = () => new Promise<Blob | null>(() => {});
    const onCaptured = vi.fn();

    void endGuestRecording(h, onCaptured);
    await nextTask();

    expect(onCaptured).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
    expect(handles.channel.readyState).toBe('open');
    expect(handles.wavChannel.readyState).toBe('open');
    expect(handles.screenChannel.readyState).toBe('open');

    releaseCamDrain(true);
    releaseWavDrain(true);
    await nextTask();
    expect(onCaptured).toHaveBeenCalledTimes(1);
  });

  type Handles = ReturnType<typeof sharingGuest>['handles'];
  it.each<[string, (h: Handles, flush: Promise<void>) => void]>([
    ['the camera recorder', (h, flush) => { h.guestRecorder.stopAndFlush = () => flush; }],
    ['the WAV recorder', (h, flush) => { h.guestPcm.stopAndFlush = () => flush; }],
    ['the shared screen', (h, flush) => { h.screenRecorder.stopAndFlush = () => flush; }],
    ['backup', (h, flush) => { h.backup.whenFlushed.mockReturnValue(flush); }],
    ['wavBackup', (h, flush) => { h.wavBackup.whenFlushed.mockReturnValue(flush); }],
  ])('does not call onCaptured while %s is still pending', async (_source, hold) => {
    const { h, handles, release } = sharingGuest();
    let finishFlush!: () => void;
    hold(handles, new Promise<void>((r) => (finishFlush = r)));
    const onCaptured = vi.fn();

    const ended = endGuestRecording(h, onCaptured);
    await nextTask();
    expect(onCaptured).not.toHaveBeenCalled();

    finishFlush();
    await nextTask();
    expect(onCaptured).toHaveBeenCalledTimes(1);

    release();
    await ended;
  });

  it('calls onCaptured when backup.whenFlushed resolves even while backup.stop is stuck in assembly', async () => {
    const { h, handles } = sharingGuest();
    handles.backup.stop = () => new Promise<Blob | null>(() => {});
    const onCaptured = vi.fn();

    void endGuestRecording(h, onCaptured);
    await nextTask();
    expect(onCaptured).toHaveBeenCalledTimes(1);
  });

  it('still drains, finalizes, and rethrows Backup errors when onCaptured throws', async () => {
    const { h, handles, sent, release } = sharingGuest();
    const onCaptured = vi.fn(() => {
      throw new Error('teardown boom');
    });
    release();
    await expect(endGuestRecording(h, onCaptured)).resolves.toMatchObject({ drained: true });
    expect(onCaptured).toHaveBeenCalledTimes(1);
    expect([...sent].sort()).toEqual([
      'WAV recording-finalized',
      'camera recording-finalized',
      'screen closed',
      'screen recording-finalized',
    ]);

    const second = sharingGuest();
    second.handles.backup.stop = async () => {
      throw new Error('backup boom');
    };
    second.release();
    await expect(endGuestRecording(second.h, onCaptured)).rejects.toThrow('backup boom');
  });
});

describe('endGuestRecording — each file is called final as soon as it has drained', () => {
  it.each(['camera', 'WAV'] as const)('while the %s still needs a minute, the other file is final and the host does not time out', async (slow) => {
    vi.useFakeTimers();
    try {
      const file = (name: 'camera' | 'WAV') => {
        const receiver = new ChunkReceiver({
          recordingId: 'r',
          writer: { write: vi.fn().mockResolvedValue(undefined) } as never,
          sendControl: () => {},
        });
        const sent: string[] = [];
        const channel = {
          readyState: 'open',
          send: (json: string) => {
            sent.push(JSON.parse(json).type);
            void receiver.handleMessage(json);
          },
        };
        const sender = {
          drain: () => new Promise<boolean>((r) => setTimeout(() => r(true), name === slow ? 60_000 : 0)),
          digestHex: async () => 'abc',
          isAbandoned: false,
          hasQueuedChunks: false,
          lastAckedIdx: 0,
        };
        void receiver.whenFinalized(45_000, 120_000);
        return { receiver, sent, channel, sender };
      };
      const files = { camera: file('camera'), WAV: file('WAV') };
      const fast = files[slow === 'camera' ? 'WAV' : 'camera'];
      const ended = endGuestRecording({
        recordingId: 'r',
        channel: files.camera.channel,
        sender: files.camera.sender,
        wavChannel: files.WAV.channel,
        wavSender: files.WAV.sender,
      } as never);

      await vi.advanceTimersByTimeAsync(1000);
      expect(fast.sent).toEqual(['recording-finalized']);
      expect(files[slow].sent).toEqual([]);
      await vi.advanceTimersByTimeAsync(59_000);
      expect(files[slow].sent).toEqual(['recording-finalized']);
      expect(fast.receiver.isTimedOut).toBe(false);
      await expect(ended).resolves.toMatchObject({ drained: true });
    } finally {
      vi.useRealTimers();
    }
  });
});

// A wrong mark can cost the only whole copy of somebody's recording: every case that is not proven stays unmarked.
describe('endGuestRecording — a Backup is marked delivered only when the host confirmed the last piece', () => {
  let mark: MockInstance<typeof backupRecorder.markDelivered>;
  beforeEach(() => {
    vi.useFakeTimers();
    mark = vi.spyOn(backupRecorder, 'markDelivered').mockResolvedValue(undefined);
  });
  afterEach(() => {
    mark.mockRestore();
    vi.useRealTimers();
  });

  /** A take of two files that have both left this device: the host has said its word on neither. */
  function take() {
    const file = (dirName: string) => ({
      channel: { readyState: 'open', send: vi.fn() },
      sender: {
        drain: async () => true,
        digestHex: async () => 'abc',
        isAbandoned: false,
        hasQueuedChunks: false,
        lastSentIdx: 9 as number | undefined,
        lastAckedIdx: 3,
      },
      backup: { stop: async () => null, whenFlushed: async () => {}, whenOpen: async () => {}, dirName: dirName as string | null },
    });
    const camera = file('openmeet-backup-1');
    const wav = file('openmeet-backup-audio-1');
    const h = {
      recordingId: 'r',
      channel: camera.channel,
      sender: camera.sender,
      backup: camera.backup,
      wavChannel: wav.channel,
      wavSender: wav.sender,
      wavBackup: wav.backup,
    } as unknown as RecordingHandles;
    return { h, camera, wav };
  }
  const marked = () => mark.mock.calls.map(([name]) => name);

  it('marks each file by its own last piece, and never holds up the end of the take', async () => {
    const { h, camera, wav } = take();
    await endGuestRecording(h);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(marked()).toEqual([]);

    camera.sender.lastAckedIdx = 9;
    await vi.advanceTimersByTimeAsync(250);
    expect(marked()).toEqual(['openmeet-backup-1']);
    // The WAV is one piece short until the host's own limit is over.
    wav.sender.lastAckedIdx = 8;
    await vi.advanceTimersByTimeAsync(121_000);
    wav.sender.lastAckedIdx = 9;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(marked()).toEqual(['openmeet-backup-1']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('marks a file of one piece', async () => {
    const { h, camera } = take();
    Object.assign(camera.sender, { lastSentIdx: 0, lastAckedIdx: 0 });
    await endGuestRecording(h);
    await vi.advanceTimersByTimeAsync(0);
    expect(marked()).toEqual(['openmeet-backup-1']);
  });

  it('marks a copy whose storage opened only after a short take had ended', async () => {
    const { h, camera } = take();
    camera.sender.lastAckedIdx = 9;
    camera.backup.dirName = null;
    let open!: () => void;
    camera.backup.whenOpen = () => new Promise<void>((resolve) => (open = resolve));
    await endGuestRecording(h);
    await vi.advanceTimersByTimeAsync(0);
    expect(marked()).toEqual([]);
    camera.backup.dirName = 'openmeet-backup-1';
    open();
    await vi.advanceTimersByTimeAsync(0);
    expect(marked()).toEqual(['openmeet-backup-1']);
  });

  type File = ReturnType<typeof take>['camera'];
  it.each<[string, (h: RecordingHandles, file: File) => void]>([
    ['nothing was ever sent, for want of a channel', (h) => { delete h.sender; delete h.wavSender; }],
    ['it did not all leave this device', (_h, c) => { c.sender.drain = async () => false; }],
    ['the send was given up or put off', (_h, c) => { c.sender.isAbandoned = true; }],
    ['no piece was sent', (_h, c) => { c.sender.lastSentIdx = -1; }],
    ['it is not known what was sent', (_h, c) => { c.sender.lastSentIdx = undefined; }],
    ['the host’s file begins later than the Backup', (h) => { h.hostMissesStart = true; }],
    ['the channel had closed by the end of the take', (_h, c) => { c.channel.readyState = 'closed'; }],
    ['the Backup is on no disk', (_h, c) => { c.backup.dirName = null; }],
  ])('leaves both copies unmarked when %s', async (_why, change) => {
    const { h, camera, wav } = take();
    for (const file of [camera, wav]) {
      file.sender.lastAckedIdx = 9;
      change(h, file);
    }
    await endGuestRecording(h);
    await vi.advanceTimersByTimeAsync(121_000);
    expect(marked()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves the copy unmarked when the send is given up during the wait', async () => {
    const { h, camera } = take();
    await endGuestRecording(h);
    await vi.advanceTimersByTimeAsync(1_000);
    camera.sender.isAbandoned = true;
    await vi.advanceTimersByTimeAsync(1_000);
    camera.sender.lastAckedIdx = 9;
    await vi.advanceTimersByTimeAsync(121_000);
    expect(marked()).toEqual([]);
  });

  it('leaves the copy unmarked when the host’s disk refused a piece, though the host goes on answering', async () => {
    const { h } = take();
    const guestEnd: { readyState: string; bufferedAmount: number; onmessage?: (ev: MessageEvent) => void; send: (d: never) => void } = {
      readyState: 'open',
      bufferedAmount: 0,
      send: (d) => void receiver.handleMessage(d),
    };
    let writes = 0;
    const receiver = new ChunkReceiver({
      recordingId: 'r',
      writer: {
        write: async () => {
          if (++writes === 2) throw new Error('disk full');
        },
      } as never,
      sendControl: (json) => guestEnd.onmessage?.({ data: json } as MessageEvent),
    });
    const sender = new ChunkSender({ recordingId: 'r', channel: guestEnd as never });
    bindGuestChannel(guestEnd as never, sender);
    for (const idx of [0, 1, 2])
      sender.sendChunk({ header: { idx, offset: idx * 8, size: 8, ts: idx }, payload: new ArrayBuffer(8) });
    Object.assign(h, { sender, channel: guestEnd });
    await endGuestRecording(h);
    receiver.flushAck();
    await vi.advanceTimersByTimeAsync(121_000);
    // The host did answer, up to the piece before the last.
    expect([sender.lastAckedIdx, sender.lastSentIdx]).toEqual([1, 2]);
    expect(marked()).toEqual([]);
  });

  describe('and only when the recorder that feeds the host gave it everything', () => {
    /** Ends a take whose every sent piece is confirmed, and tells which copies are marked. */
    const markedAfter = async (recorders: Pick<RecordingHandles, 'guestRecorder' | 'guestPcm'>) => {
      const { h, camera, wav } = take();
      camera.sender.lastAckedIdx = wav.sender.lastAckedIdx = 9;
      const ended = endGuestRecording(Object.assign(h, recorders));
      await vi.advanceTimersByTimeAsync(10_000);
      await ended;
      return marked().sort();
    };
    const CAMERA = 'openmeet-backup-1';
    const WAV = 'openmeet-backup-audio-1';

    it.each<[string, { fails?: true; unreadable?: true; stopsAfter?: number }, string[]]>([
      ['works', {}, [CAMERA, WAV]],
      ['needs 4 seconds to stop', { stopsAfter: 4_000 }, [CAMERA, WAV]],
      ['reports an error', { fails: true }, [WAV]],
      ['hands over a piece that cannot be read', { unreadable: true }, [WAV]],
      ['needs more than 5 seconds to stop', { stopsAfter: 6_000 }, [WAV]],
    ])('the camera’s, which %s', async (_what, { fails, unreadable, stopsAfter = 0 }, expected) => {
      const mr = {
        state: 'recording',
        start() {},
        stop: () => void setTimeout(() => mr.onstop?.(), stopsAfter),
        onstop: undefined as (() => void) | undefined,
        onerror: undefined as ((ev: unknown) => void) | undefined,
        ondataavailable: undefined as ((ev: unknown) => void) | undefined,
      };
      const guestRecorder = new ChunkRecorder({ stream: {} as MediaStream, mimeType: 'video/mp4', mrFactory: () => mr as never, onChunk: () => {} });
      guestRecorder.start();
      mr.ondataavailable!({
        data: { size: 4, arrayBuffer: async () => { if (unreadable) throw new Error('NotReadableError'); return new ArrayBuffer(4); } },
      });
      if (fails) mr.onerror!({ error: new Error('encoder') });
      expect(await markedAfter({ guestRecorder })).toEqual(expected);
    });

    it.each<[string, { fails?: true; refuses?: true }, string[]]>([
      ['works', {}, [CAMERA, WAV]],
      ['cannot read the microphone any more', { fails: true }, [CAMERA]],
      ['has a piece refused by the sender', { refuses: true }, [CAMERA]],
    ])('the WAV’s, which %s', async (_what, { fails, refuses }, expected) => {
      const frame = { sampleRate: 48000, numberOfChannels: 1, numberOfFrames: 4, allocationSize: () => 16, copyTo: () => {}, close: () => {} };
      let read = 0;
      const guestPcm = new PcmRecorder({
        stream: { getAudioTracks: () => [{}] } as never,
        frameSource: () =>
          new ReadableStream({
            pull(c) {
              if (read++ === 0) c.enqueue(frame);
              else if (fails) c.error(new Error('microphone'));
              else c.close();
            },
          }),
        onChunk: () => { if (refuses) throw new Error('send'); },
      });
      guestPcm.start();
      // It fails while the take runs, not after the stop.
      await vi.advanceTimersByTimeAsync(100);
      expect(await markedAfter({ guestPcm })).toEqual(expected);
    });
  });
});

describe('a guest’s file that the host opens only after the guest finished', () => {
  it('comes whole, with its finish message, and is not waited for any longer', async () => {
    vi.useFakeTimers();
    try {
      /** Both ends; what is sent to an end nobody listens on is lost. */
      const guestEnd = { readyState: 'open', bufferedAmount: 0, onmessage: null as ((ev: { data: unknown }) => void) | null, send: (data: unknown) => void setTimeout(() => hostEnd.onmessage?.({ data }), 5) };
      const hostEnd = { readyState: 'open', bufferedAmount: 0, onmessage: null as ((ev: { data: unknown }) => void) | null, send: (data: unknown) => void setTimeout(() => guestEnd.onmessage?.({ data }), 5) };
      const sender = new ChunkSender({ recordingId: 'g', channel: guestEnd as never });
      bindGuestChannel(guestEnd as never, sender);
      for (let i = 0; i < 3; i += 1) {
        sender.sendChunk({ header: { idx: i, offset: i * 4, size: 4, ts: 1 }, payload: new Uint8Array(4).fill(i).buffer });
      }
      const ended = endGuestRecording({ recordingId: 'g', channel: guestEnd, sender } as never);
      await vi.advanceTimersByTimeAsync(4700);
      await expect(ended).resolves.toMatchObject({ drained: true });

      const written: number[] = [];
      const receiver = new ChunkReceiver({
        recordingId: 'take',
        writer: { write: async (offset: number) => void written.push(offset) } as never,
        sendControl: (json) => hostEnd.send(json),
      });
      bindHostChannel(hostEnd as never, receiver);
      let settled = false;
      void receiver.whenFinalized(45_000, 120_000).then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(100);
      expect(settled).toBe(true);
      expect(receiver.isTimedOut).toBe(false);
      expect(written).toEqual([0, 4, 8]);
      expect(
        fileVerdict(
          { bytes: 12, received: { finalized: receiver.receivedFinalized, abandoned: false, sha256Sent: receiver.senderSha256, sha256Written: await receiver.digestHex() } } as never,
          'Gita'
        )
      ).toEqual({ status: 'complete', text: 'Complete. Matches what Gita sent (SHA-256).' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a guest’s take that ends while a reconnect still holds its files', () => {
  /** A file of three pieces, held as after a reconnect: one is on its way already, two wait. The take is ended. */
  const heldAtTheEnd = async (kind: 'camera' | 'WAV') => {
    const guestEnd = { readyState: 'open', bufferedAmount: 0, onmessage: null as ((ev: { data: unknown }) => void) | null, send: (data: unknown) => void setTimeout(() => hostEnd.onmessage?.({ data }), 5) };
    const hostEnd = { readyState: 'open', bufferedAmount: 0, onmessage: null as ((ev: { data: unknown }) => void) | null, send: (data: unknown) => void setTimeout(() => guestEnd.onmessage?.({ data }), 5) };
    const sender = new ChunkSender({ recordingId: 'g', channel: guestEnd as never });
    bindGuestChannel(guestEnd as never, sender);
    const piece = (i: number) =>
      sender.sendChunk({ header: { idx: i, offset: i * 4, size: 4, ts: 1 }, payload: new Uint8Array(4).fill(i).buffer });
    piece(0);
    sender.hold();
    piece(1);
    piece(2);
    const written: number[] = [];
    const finishes: { lastIdx?: number; after: number }[] = [];
    const receiver = new ChunkReceiver({
      recordingId: 'take',
      writer: { write: async (offset: number) => void written.push(offset) } as never,
      sendControl: (json) => hostEnd.send(json),
    });
    /** The host has the file open and takes what comes, without a word of its own. */
    const listens = () => {
      hostEnd.onmessage = ({ data }) => {
        if (typeof data === 'string' && data.includes('recording-finalized')) {
          finishes.push({ lastIdx: JSON.parse(data).lastIdx, after: written.length });
        }
        void receiver.handleMessage(data as string | ArrayBuffer);
      };
    };
    const ended = endGuestRecording(
      (kind === 'camera' ? { recordingId: 'g', channel: guestEnd, sender } : { recordingId: 'g', wavChannel: guestEnd, wavSender: sender }) as never
    );
    let result: Awaited<typeof ended> | undefined;
    void ended.then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(0);
    return { sender, hostEnd, receiver, written, finishes, listens, result: () => result };
  };
  const verdict = async (receiver: ChunkReceiver) =>
    fileVerdict(
      { bytes: receiver.bytesWritten, received: { finalized: receiver.allArrived, abandoned: false, sha256Sent: receiver.senderSha256, sha256Written: await receiver.digestHex() } } as never,
      'Gita'
    );

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each(['camera', 'WAV'] as const)('comes whole, with its finish message, once the host has the %s file open', async (kind) => {
    const { hostEnd, receiver, written, result } = await heldAtTheEnd(kind);
    // At once, as before: the next take does not wait, and the backup is offered.
    expect(result()).toMatchObject({ drained: false });
    await vi.advanceTimersByTimeAsync(3000);

    bindHostChannel(hostEnd as never, receiver);
    let settled = false;
    void receiver.whenFinalized(45_000, 120_000).then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(true);
    expect(receiver.isTimedOut).toBe(false);
    expect(written).toEqual([0, 4, 8]);
    expect(await verdict(receiver)).toEqual({ status: 'complete', text: 'Complete. Matches what Gita sent (SHA-256).' });
  });

  it('says so behind the last piece, once, when the hold ends without the host’s answer', async () => {
    const { listens, receiver, finishes } = await heldAtTheEnd('camera');
    listens();
    await vi.advanceTimersByTimeAsync(4900);
    expect(finishes).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(finishes).toEqual([{ lastIdx: 2, after: 3 }]);
    expect(await verdict(receiver)).toMatchObject({ status: 'complete' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(finishes).toHaveLength(1);
  });

  it.each(['giveUp', 'defer'] as const)('says nothing when the stream ended with %s() meanwhile', async (how) => {
    const { listens, sender, finishes, receiver } = await heldAtTheEnd('camera');
    listens();
    sender[how]();
    sender.resume(-1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(finishes).toEqual([]);
    expect(receiver.receivedFinalized).toBe(false);
  });
});

describe('endGuestRecording — sends frame rate on camera channel only when known', () => {
  it('sends frameRate on the camera channel and omits it on the WAV channel or when unset', async () => {
    const channel = { readyState: 'open', send: vi.fn() };
    const wavChannel = { readyState: 'open', send: vi.fn() };
    const screenChannel = { readyState: 'open', send: vi.fn(), close: vi.fn() };
    const sender = {
      drain: async () => true,
      digestHex: async () => 'abc',
      isAbandoned: false,
      hasQueuedChunks: false,
      lastAckedIdx: 3,
    };
    const wavSender = {
      drain: async () => true,
      digestHex: async () => 'abc',
      isAbandoned: false,
      hasQueuedChunks: false,
      lastAckedIdx: 3,
    };
    const screenSender = {
      drain: async () => true,
      digestHex: async () => 'abc',
      isAbandoned: false,
      hasQueuedChunks: false,
      lastAckedIdx: 3,
    };
    const screenRecorder = { stopAndFlush: async () => {} };

    const handles = {
      recordingId: 'r',
      videoFps: 25,
      channel,
      sender,
      wavChannel,
      wavSender,
      screenChannel,
      screenSender,
      screenRecorder,
    } as never;

    await endGuestRecording(handles);

    const camSent = JSON.parse(channel.send.mock.calls.at(-1)?.[0]);
    expect(camSent).toMatchObject({ type: 'recording-finalized', frameRate: 25 });

    const wavSent = JSON.parse(wavChannel.send.mock.calls.at(-1)?.[0]);
    expect(wavSent.type).toBe('recording-finalized');
    expect('frameRate' in wavSent).toBe(false);

    const screenSent = JSON.parse(screenChannel.send.mock.calls.at(-1)?.[0]);
    expect(screenSent.type).toBe('recording-finalized');
    expect('frameRate' in screenSent).toBe(false);

    const channelNoFps = { readyState: 'open', send: vi.fn() };
    const handlesNoFps = {
      recordingId: 'r',
      channel: channelNoFps,
      sender,
    } as never;

    await endGuestRecording(handlesNoFps);
    const camNoFpsSent = JSON.parse(channelNoFps.send.mock.calls.at(-1)?.[0]);
    expect(camNoFpsSent.type).toBe('recording-finalized');
    expect('frameRate' in camNoFpsSent).toBe(false);

    const channelZeroFps = { readyState: 'open', send: vi.fn() };
    const handlesZeroFps = {
      recordingId: 'r',
      videoFps: 0,
      channel: channelZeroFps,
      sender,
    } as never;

    await endGuestRecording(handlesZeroFps);
    const camZeroFpsSent = JSON.parse(channelZeroFps.send.mock.calls.at(-1)?.[0]);
    expect(camZeroFpsSent.type).toBe('recording-finalized');
    expect('frameRate' in camZeroFpsSent).toBe(false);
  });
});

describe('endHostRecording — patches WAV header on incomplete or abandoned take', () => {
  const mono = { sampleRate: 48000, channels: 1, bitDepth: 24 };
  const bytesOf = (data: ArrayBuffer | ArrayBufferView) =>
    Array.from(data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  /** A writer that keeps every write; `at0` is the bytes of the last one at offset 0. */
  const recordingWriter = (fileName: string) => {
    const writes: { offset: number; bytes: number[] }[] = [];
    const writer = {
      fileName,
      write: vi.fn().mockImplementation(async (offset: number, data: ArrayBuffer | ArrayBufferView) => {
        writes.push({ offset, bytes: bytesOf(data) });
      }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    return { writer, writes, at0: () => writes.filter((w) => w.offset === 0).at(-1)?.bytes };
  };
  /** A header with 28 bytes reserved after WAVE, 80 bytes in all. */
  const roomyHeader = () => {
    const buf = new ArrayBuffer(80);
    const v = new DataView(buf);
    const ascii = (at: number, text: string) => [...text].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
    ascii(0, 'RIFF');
    v.setUint32(4, 72, true);
    ascii(8, 'WAVE');
    ascii(12, 'JUNK');
    v.setUint32(16, 28, true);
    ascii(48, 'fmt ');
    v.setUint32(52, 16, true);
    v.setUint16(56, 1, true);
    v.setUint16(58, 1, true);
    v.setUint32(60, 48000, true);
    v.setUint32(64, 144000, true);
    v.setUint16(68, 3, true);
    v.setUint16(70, 24, true);
    ascii(72, 'data');
    return buf;
  };

  it('writes the header for the bytes that were written, at offset 0', async () => {
    const { writer, at0 } = recordingWriter('guest_r.wav');
    const wavReceiver = new ChunkReceiver({ recordingId: 'r', writer: writer as never, sendControl: vi.fn() });

    await wavReceiver.handleMessage(JSON.stringify({ idx: 0, offset: 0, size: 44, ts: 1 }));
    await wavReceiver.handleMessage(wavHeader(mono, 0));
    await wavReceiver.handleMessage(JSON.stringify({ idx: 1, offset: 44, size: 960, ts: 2 }));
    await wavReceiver.handleMessage(new ArrayBuffer(960));
    await wavReceiver.handleMessage(JSON.stringify({ type: 'stream-abandoned', recordingId: 'r', lastIdx: 1 }));

    await endHostRecording({ recordingId: 'r', guestWavWriter: writer as never, wavReceiver });

    expect(at0()).toEqual(bytesOf(wavHeader(mono, 960)));
  });

  it('leaves the header a guest finished with as it is', async () => {
    const positions: number[] = [];
    const guestWavWriter = {
      fileName: 'guest_r.wav',
      write: vi.fn().mockImplementation(async (offset: number) => {
        positions.push(offset);
      }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const wavReceiver = new ChunkReceiver({
      recordingId: 'r',
      writer: guestWavWriter as never,
      sendControl: vi.fn(),
    });

    await wavReceiver.handleMessage(JSON.stringify({ idx: 0, offset: 0, size: 44, ts: 1 }));
    await wavReceiver.handleMessage(wavHeader(mono, 0));
    await wavReceiver.handleMessage(JSON.stringify({ idx: 1, offset: 44, size: 960, ts: 2 }));
    await wavReceiver.handleMessage(new ArrayBuffer(960));
    // The recorder's last chunk is the header again, with the real sizes.
    await wavReceiver.handleMessage(JSON.stringify({ idx: 2, offset: 0, size: 44, ts: 3 }));
    await wavReceiver.handleMessage(wavHeader(mono, 960));
    await wavReceiver.handleMessage(JSON.stringify({ type: 'recording-finalized', recordingId: 'r', totalBytes: 1048, sha256: '' }));

    await endHostRecording({ recordingId: 'r', guestWavWriter: guestWavWriter as never, wavReceiver });

    expect(positions).toEqual([0, 44, 0]);
  });

  it("writes the sizes into a second guest's WAV that was cut off", async () => {
    const { writer, at0 } = recordingWriter('guest2_r.wav');
    const receiver = new ChunkReceiver({ recordingId: 'r', writer: writer as never, sendControl: vi.fn() });

    await receiver.handleMessage(JSON.stringify({ idx: 0, offset: 0, size: 44, ts: 1 }));
    await receiver.handleMessage(wavHeader(mono, 0));
    await receiver.handleMessage(JSON.stringify({ idx: 1, offset: 44, size: 65536, ts: 2 }));
    await receiver.handleMessage(new ArrayBuffer(65536));
    await receiver.handleMessage(JSON.stringify({ type: 'stream-abandoned', recordingId: 'r', lastIdx: 1 }));

    await endHostRecording({
      recordingId: 'r',
      guestReceivers: new Map([['K2:wav', { receiver, ref: { current: null }, writer: writer as never }]]),
      extraWriters: [writer as never],
    });

    expect(at0()).toEqual(bytesOf(wavHeader(mono, 65535)));
  });

  it.each([
    [1, 65535],
    [2, 65532],
  ])('declares only whole sample frames when a guest WAV of %i channel(s) was cut part-way through one', async (channels, declared) => {
    const fmt = { ...mono, channels };
    const { writer, at0 } = recordingWriter('guest_r.wav');
    const wavReceiver = new ChunkReceiver({ recordingId: 'r', writer: writer as never, sendControl: vi.fn() });

    await wavReceiver.handleMessage(JSON.stringify({ idx: 0, offset: 0, size: 44, ts: 1 }));
    await wavReceiver.handleMessage(wavHeader(fmt, 0));
    // One 64 KiB piece of the next chunk arrived, and nothing after it.
    await wavReceiver.handleMessage(JSON.stringify({ idx: 1, offset: 44, size: 65536, ts: 2 }));
    await wavReceiver.handleMessage(new ArrayBuffer(65536));
    await wavReceiver.handleMessage(JSON.stringify({ type: 'stream-abandoned', recordingId: 'r', lastIdx: 1 }));

    await endHostRecording({ recordingId: 'r', guestWavWriter: writer as never, wavReceiver });

    expect(at0()).toEqual(bytesOf(wavHeader(fmt, declared)));
  });

  it('finds the sizes of a header with reserved room where that header has them', async () => {
    const { writer, at0 } = recordingWriter('guest_r.wav');
    const wavReceiver = new ChunkReceiver({ recordingId: 'r', writer: writer as never, sendControl: vi.fn() });

    await wavReceiver.handleMessage(JSON.stringify({ idx: 0, offset: 0, size: 80, ts: 1 }));
    await wavReceiver.handleMessage(roomyHeader());
    await wavReceiver.handleMessage(JSON.stringify({ idx: 1, offset: 80, size: 960, ts: 2 }));
    await wavReceiver.handleMessage(new ArrayBuffer(960));
    await wavReceiver.handleMessage(JSON.stringify({ type: 'stream-abandoned', recordingId: 'r', lastIdx: 1 }));

    await endHostRecording({ recordingId: 'r', guestWavWriter: writer as never, wavReceiver });

    const out = new DataView(new Uint8Array(at0()!).buffer);
    expect(out.byteLength).toBe(80);
    expect(out.getUint32(4, true)).toBe(72 + 960);
    expect(out.getUint32(76, true)).toBe(960);
  });

  it('writes no header when none arrived', async () => {
    const { writer, writes } = recordingWriter('guest_r.wav');
    const wavReceiver = new ChunkReceiver({ recordingId: 'r', writer: writer as never, sendControl: vi.fn() });

    await wavReceiver.handleMessage(JSON.stringify({ idx: 0, offset: 44, size: 1000, ts: 1 }));
    await wavReceiver.handleMessage(new ArrayBuffer(1000));
    await wavReceiver.handleMessage(JSON.stringify({ type: 'stream-abandoned', recordingId: 'r', lastIdx: 0 }));

    await endHostRecording({ recordingId: 'r', guestWavWriter: writer as never, wavReceiver });

    expect(writes.map((w) => w.offset)).toEqual([44]);
  });
});
