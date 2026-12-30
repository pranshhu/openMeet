import { describe, it, expect, vi, afterEach } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import type { ServerMessage } from '@openmeet/protocol';

// Seeded directly in D1: POST /api/rooms is rate-limited across the whole run.
async function seedRoom(slug: string, hostToken: string): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO rooms (slug, host_token, created_at, expires_at, consumed) VALUES (?, ?, ?, ?, 0)'
  )
    .bind(slug, hostToken, Date.now(), Date.now() + 3_600_000)
    .run();
}

type Heard = Record<string, unknown> & { type: ServerMessage['type'] };

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 25));
  expect(cond()).toBe(true);
}

async function enter(slug: string, displayName: string, extra: Record<string, unknown> = {}) {
  const res = await SELF.fetch(`https://test/ws/r/${slug}`, { headers: { Upgrade: 'websocket' } });
  expect(res.status).toBe(101);
  const ws = res.webSocket! as unknown as WebSocket & { accept(): void };
  ws.accept();
  const heard: Heard[] = [];
  ws.addEventListener('message', (e) => heard.push(JSON.parse(e.data as string) as Heard));
  const send = (msg: Record<string, unknown>) => ws.send(JSON.stringify(msg));
  send({ type: 'join', displayName, userAgent: 'ua', ...extra });
  const of = (type: ServerMessage['type']) => heard.filter((m) => m.type === type);
  await until(() => of('role-assigned').length > 0);
  return { ws, heard, send, of, peerId: of('role-assigned')[0]!.peerId as string };
}
type Person = Awaited<ReturnType<typeof enter>>;

async function hostAndGuest(slug: string) {
  await seedRoom(slug, `tok-${slug}`);
  const host = await enter(slug, 'H', { hostToken: `tok-${slug}` });
  const guest = await enter(slug, 'G');
  return { host, guest };
}

/** The Room handles one socket's messages in order: once the last one arrived, every one before it was answered. */
let marks = 0;
async function afterEverything(from: Person, at: Person): Promise<void> {
  const candidate = `mark-${++marks}`;
  from.send({ type: 'ice-candidate', candidate: { candidate } });
  await until(() => at.of('ice-candidate').some((m) => (m.candidate as { candidate: string }).candidate === candidate));
}

const times = (n: number, fn: (i: number) => void) => Array.from({ length: n }, (_, i) => i).forEach(fn);

afterEach(() => vi.restoreAllMocks());

describe('Room DO: what one person can send in ten seconds', () => {
  it('passes on 20 of 100 chat messages', async () => {
    const { host, guest } = await hostAndGuest('fld-chat-aaa');
    times(100, (i) => guest.send({ type: 'chat', text: `line ${i}`, ts: i }));
    await afterEverything(guest, host);
    expect(host.of('chat').map((m) => m.text)).toEqual(Array.from({ length: 20 }, (_, i) => `line ${i}`));
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('counts chat for everyone and private messages together, and each person apart', async () => {
    const { host, guest } = await hostAndGuest('fld-priv-aaa');
    times(15, () => guest.send({ type: 'chat', text: 'all', ts: 1 }));
    times(15, () => guest.send({ type: 'private-message', to: host.peerId, text: 'you' }));
    await afterEverything(guest, host);
    expect([host.of('chat').length, host.of('private-message').length]).toEqual([15, 5]);

    times(20, () => host.send({ type: 'chat', text: 'mine', ts: 1 }));
    await afterEverything(host, guest);
    expect(guest.of('chat')).toHaveLength(20);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('lets 20 more chat messages through once ten seconds have passed since the first', async () => {
    const { host, guest } = await hostAndGuest('fld-tens-aaa');
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const burst = async (n: number) => {
      times(n, () => guest.send({ type: 'chat', text: 'x', ts: 1 }));
      await afterEverything(guest, host);
      return host.of('chat').length;
    };
    expect(await burst(5)).toBe(5);
    clock.mockReturnValue(start + 9_000);
    expect(await burst(20)).toBe(20);
    clock.mockReturnValue(start + 9_999);
    expect(await burst(5)).toBe(20);
    clock.mockReturnValue(start + 10_000);
    expect(await burst(25)).toBe(40);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('does not count chat sent before join against the allowance', async () => {
    await seedRoom('fld-prej-aaa', 'tok-fld-prej-aaa');
    const host = await enter('fld-prej-aaa', 'H', { hostToken: 'tok-fld-prej-aaa' });
    const res = await SELF.fetch('https://test/ws/r/fld-prej-aaa', { headers: { Upgrade: 'websocket' } });
    expect(res.status).toBe(101);
    const ws = res.webSocket! as unknown as WebSocket & { accept(): void };
    ws.accept();
    const heard: Heard[] = [];
    ws.addEventListener('message', (e) => heard.push(JSON.parse(e.data as string) as Heard));
    const send = (msg: Record<string, unknown>) => ws.send(JSON.stringify(msg));
    const of = (type: ServerMessage['type']) => heard.filter((m) => m.type === type);
    times(25, () => send({ type: 'chat', text: 'before', ts: 1 }));
    send({ type: 'join', displayName: 'G', userAgent: 'ua' });
    await until(() => of('role-assigned').length > 0);
    times(25, (i) => send({ type: 'chat', text: `after ${i}`, ts: i }));
    await afterEverything({ ws, heard, send, of, peerId: of('role-assigned')[0]!.peerId as string }, host);
    expect(host.of('chat').map((m) => m.text)).toEqual(Array.from({ length: 20 }, (_, i) => `after ${i}`));
    [host.ws, ws].forEach((w) => w.close());
  });

  it('lets a full call reconnect with offers, candidates and answers within ten seconds', async () => {
    const { host, guest } = await hostAndGuest('fld-recn-aaa');
    times(9, () => guest.send({ type: 'webrtc-offer', to: host.peerId, sdp: 'o' }));
    times(1_224, () => guest.send({ type: 'ice-candidate', to: host.peerId, candidate: {} }));
    times(9, () => guest.send({ type: 'webrtc-answer', to: host.peerId, sdp: 'a' }));
    guest.send({ type: 'webrtc-offer', to: host.peerId, sdp: 'o-last' });
    guest.send({ type: 'webrtc-answer', to: host.peerId, sdp: 'a-last' });
    guest.send({ type: 'recording-stop', recordingId: 'done' });
    await until(() => host.of('recording-stop').length > 0);
    expect([host.of('webrtc-offer').length, host.of('webrtc-answer').length]).toEqual([10, 10]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('passes on at most 8,000,000 characters of connection setup, and a small message after a large one was dropped', async () => {
    const { host, guest } = await hostAndGuest('fld-offr-aaa');
    times(12, () => guest.send({ type: 'webrtc-offer', to: host.peerId, sdp: 's'.repeat(900_000) }));
    guest.send({ type: 'webrtc-offer', to: host.peerId, sdp: 'small' });
    await afterEverything(guest, host);
    expect(host.of('webrtc-offer').map((m) => (m.sdp as string).length)).toEqual([...Array(8).fill(900_000), 5]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('does not read a message longer than 1,000,000 characters', async () => {
    const { host, guest } = await hostAndGuest('fld-long-aaa');
    const raw = (length: number) => {
      const empty = JSON.stringify({ type: 'webrtc-offer', sdp: '' }).length;
      return JSON.stringify({ type: 'webrtc-offer', sdp: 's'.repeat(length - empty) });
    };
    expect(raw(1_000_000)).toHaveLength(1_000_000);
    guest.ws.send(raw(1_000_001));
    await afterEverything(guest, host);
    expect(host.of('webrtc-offer')).toHaveLength(0);
    guest.ws.send(raw(1_000_000));
    await afterEverything(guest, host);
    expect(host.of('webrtc-offer')).toHaveLength(1);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it("passes on 200 of a guest's 300 markers", async () => {
    const { host, guest } = await hostAndGuest('fld-mark-aaa');
    times(300, () => guest.send({ type: 'marker', label: 'm' }));
    await afterEverything(guest, host);
    expect(host.of('marker')).toHaveLength(200);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it("counts a guest's recording messages, and types the Room does not know, with the markers", async () => {
    const { host, guest } = await hostAndGuest('fld-rest-aaa');
    times(50, () => guest.send({ type: 'recording-started', recordingId: 'r' }));
    times(50, () => guest.send({ type: 'recording-stop', recordingId: 'r' }));
    times(40, () => guest.send({ type: 'constructor' }));
    times(40, () => guest.send({ type: 7 }));
    times(100, () => guest.send({ type: 'marker', label: 'm' }));
    await afterEverything(guest, host);
    expect([
      host.of('recording-started').length,
      host.of('recording-stop').length,
      host.of('marker').length,
    ]).toEqual([50, 50, 20]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('passes on 30 looks and scripts together', async () => {
    const { host, guest } = await hostAndGuest('fld-look-aaa');
    times(20, () => host.send({ type: 'look', accent: 'red' }));
    times(20, () => host.send({ type: 'script', text: 's' }));
    await afterEverything(host, guest);
    expect([guest.of('look').length, guest.of('script').length]).toEqual([20, 10]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('counts the characters of the whole message in each allowance, and at most 3,000 connection messages', async () => {
    const { host, guest } = await hostAndGuest('fld-size-aaa');
    const pad = 'p'.repeat(99_000);
    times(3, () => host.send({ type: 'chat', text: 'x', ts: 1, pad }));
    times(3, () => host.send({ type: 'marker', label: 'm', pad }));
    times(42, () => host.send({ type: 'look', pad: pad.repeat(3) }));
    times(3_001, () => host.send({ type: 'ice-candidate', candidate: {} }));
    host.send({ type: 'recording-stop', recordingId: 'last' });
    await until(() => guest.of('recording-stop').length > 0);
    expect([
      guest.of('chat').length,
      guest.of('marker').length,
      guest.of('look').length,
      guest.of('ice-candidate').length,
    ]).toEqual([2, 2, 13, 3_000]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('still connects, and still lets go, a guest who flooded chat and markers', async () => {
    const { host, guest } = await hostAndGuest('fld-conn-aaa');
    times(100, () => guest.send({ type: 'chat', text: 'x', ts: 1 }));
    times(300, () => guest.send({ type: 'marker', label: 'm' }));
    guest.send({ type: 'webrtc-offer', to: host.peerId, sdp: 'v=0' });
    guest.send({ type: 'ice-candidate', to: host.peerId, candidate: { candidate: 'c' } });
    guest.send({ type: 'leave', reason: 'user' });
    await until(() => host.of('peer-left').length > 0);
    expect(host.of('webrtc-offer')).toHaveLength(1);
    expect(host.of('ice-candidate')).toHaveLength(1);
    expect(host.of('peer-left')).toMatchObject([{ peerId: guest.peerId, reason: 'user' }]);
    host.ws.close();
  });

  it('never drops the countdown, the start and the stop of a host who used up every allowance', async () => {
    const { host, guest } = await hostAndGuest('fld-host-aaa');
    const second = await enter('fld-host-aaa', 'G2');
    times(3_001, () => host.send({ type: 'ice-candidate', candidate: {} }));
    times(31, () => host.send({ type: 'look' }));
    times(21, () => host.send({ type: 'chat', text: 'x', ts: 1 }));
    times(201, () => host.send({ type: 'presence', micOn: true, camOn: true, screenSharing: false }));
    host.send({ type: 'recording-countdown', seconds: 3 });
    host.send({ type: 'recording-started', recordingId: 'take', kind: 'camera', filename: 'host_take.mp4' });
    host.send({ type: 'recording-stop', recordingId: 'take' });
    for (const g of [guest, second]) {
      await until(() => g.of('recording-stop').length > 0);
      expect(g.of('recording-countdown')).toEqual([{ type: 'recording-countdown', seconds: 3 }]);
      expect(g.of('recording-started')).toMatchObject([{ recordingId: 'take' }]);
      expect(g.of('recording-stop')).toMatchObject([{ recordingId: 'take' }]);
    }
    [host.ws, guest.ws, second.ws].forEach((w) => w.close());
  });

  it("keeps the host's six room controls working after everything else is used up", async () => {
    const slug = 'fld-ctrl-aaa';
    await seedRoom(slug, `tok-${slug}`);
    const host = await enter(slug, 'H', { hostToken: `tok-${slug}` });
    const guest = await enter(slug, 'G', { clientId: 'tab-g' });
    let closeCode: number | undefined;
    guest.ws.addEventListener('close', (e) => {
      closeCode = e.code;
    });
    host.send({ type: 'room-access', waitingRoom: true });
    await until(() => host.of('room-access').at(-1)?.waitingRoom === true);
    const res = await SELF.fetch(`https://test/ws/r/${slug}`, { headers: { Upgrade: 'websocket' } });
    expect(res.status).toBe(101);
    const waiterWs = res.webSocket! as unknown as WebSocket & { accept(): void };
    waiterWs.accept();
    const waiterHeard: Heard[] = [];
    waiterWs.addEventListener('message', (e) => waiterHeard.push(JSON.parse(e.data as string) as Heard));
    waiterWs.send(JSON.stringify({ type: 'join', displayName: 'W', userAgent: 'ua' }));
    await until(
      () => ((host.of('room-access').at(-1)?.waiting as Array<{ peerId: string }> | undefined)?.length ?? 0) === 1
    );
    const waitingId = (host.of('room-access').at(-1)!.waiting as Array<{ peerId: string }>)[0]!.peerId;

    times(201, () => host.send({ type: 'presence', micOn: true, camOn: true, screenSharing: false }));
    host.send({ type: 'peer-mute', peerId: guest.peerId });
    host.send({ type: 'peer-help', peerId: guest.peerId, ask: 'reconnect' });
    host.send({ type: 'peer-recorded', peerId: guest.peerId, recorded: false });
    host.send({ type: 'room-access', locked: true });
    host.send({ type: 'admit', peerId: waitingId, admit: true });
    host.send({ type: 'peer-remove', peerId: guest.peerId });
    await until(() => closeCode !== undefined);
    await new Promise((r) => setTimeout(r, 150));
    expect(guest.of('peer-mute')).toHaveLength(1);
    expect(guest.of('peer-help')).toEqual([{ type: 'peer-help', ask: 'reconnect' }]);
    expect(guest.of('peer-recorded')).toEqual([{ type: 'peer-recorded', peerId: guest.peerId, recorded: false }]);
    expect(host.of('peer-recorded')).toEqual([{ type: 'peer-recorded', peerId: guest.peerId, recorded: false }]);
    expect(host.of('room-access').some((m) => m.locked === true)).toBe(true);
    expect(waiterHeard.some((m) => m.type === 'role-assigned')).toBe(true);
    expect(closeCode).toBe(4007);
    [host.ws, waiterWs].forEach((w) => w.close());
  });

  it('passes on 200 of 201 peer-mute messages from the host', async () => {
    const { host, guest } = await hostAndGuest('fld-hctl-aaa');
    times(201, () => host.send({ type: 'peer-mute', peerId: guest.peerId }));
    await afterEverything(host, guest);
    expect(guest.of('peer-mute')).toHaveLength(200);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('drops nothing of a full room that comes back at once, with the largest logo and the longest script', async () => {
    const slug = 'fld-full-aaa';
    await seedRoom(slug, 'tok-full');
    const host = await enter(slug, 'H', { hostToken: 'tok-full', audioOnly: true });
    const others: Person[] = [];
    for (let i = 0; i < 7; i++) others.push(await enter(slug, `G${i}`, { audioOnly: true }));
    for (let i = 0; i < 2; i++) others.push(await enter(slug, `P${i}`, { producer: true }));

    // The first 24 bytes of a PNG of 160 by 160: signature, the IHDR chunk header, width, height.
    const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 160, 0, 0, 0, 160];
    const logo = 'data:image/png;base64,' + btoa(String.fromCharCode(...head)) + 'A'.repeat(149_500);
    expect(logo.length).toBeGreaterThanOrEqual(149_000);
    expect(logo.length).toBeLessThanOrEqual(150_000);
    const script = 'x'.repeat(50_000);

    times(10, () => host.send({ type: 'look', accent: 'red', logo }));
    host.send({ type: 'script', text: script });
    times(10, () => host.send({ type: 'presence', micOn: true, camOn: false, screenSharing: false }));
    times(10, () => host.send({ type: 'recording-capability', mp4: true, wav: true }));
    for (const { peerId: to } of others) {
      times(2, () => host.send({ type: 'webrtc-offer', to, sdp: 'o'.repeat(20_000) }));
      times(2, () => host.send({ type: 'webrtc-answer', to, sdp: 'a'.repeat(20_000) }));
      times(30, () => host.send({ type: 'ice-candidate', to, candidate: { candidate: to } }));
    }
    host.send({ type: 'recording-stop', recordingId: 'take' });

    for (const o of others) {
      await until(() => o.of('recording-stop').length > 0);
      expect(o.of('look').map((m) => m.logo === logo)).toEqual(Array(10).fill(true));
      expect(o.of('script').map((m) => m.text === script)).toEqual([true]);
      expect(o.of('presence')).toHaveLength(10);
      expect(o.of('recording-capability')).toHaveLength(10);
      expect(o.of('webrtc-offer').map((m) => (m.sdp as string).length)).toEqual([20_000, 20_000]);
      expect(o.of('webrtc-answer').map((m) => (m.sdp as string).length)).toEqual([20_000, 20_000]);
      expect(o.of('ice-candidate').map((m) => m.candidate)).toEqual(Array(30).fill({ candidate: o.peerId }));
    }
    [host, ...others].forEach((w) => w.ws.close());
  });
});

describe('Room DO: fields that are passed on are bounded', () => {
  it('drops a chat text that is no string or longer than 4,000 characters', async () => {
    const { host, guest } = await hostAndGuest('fld-text-aaa');
    for (const text of ['x'.repeat(4_001), { a: 1 }, 'x'.repeat(4_000)]) {
      guest.send({ type: 'chat', text, ts: 1 });
      guest.send({ type: 'private-message', to: host.peerId, text });
    }
    await afterEverything(guest, host);
    expect(host.of('chat').map((m) => m.text)).toEqual(['x'.repeat(4_000)]);
    expect(host.of('private-message').map((m) => m.text)).toEqual(['x'.repeat(4_000)]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('stamps a chat message itself when its time is no finite number', async () => {
    const { host, guest } = await hostAndGuest('fld-time-aaa');
    const now = 1_790_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    for (const ts of [42, 'x'.repeat(1_000), null]) guest.send({ type: 'chat', text: 'hi', ts });
    await afterEverything(guest, host);
    expect(host.of('chat').map((m) => m.ts)).toEqual([42, now, now]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('passes on a marker whose label is too long or no string with an empty label', async () => {
    const { host, guest } = await hostAndGuest('fld-labl-aaa');
    for (const label of ['x'.repeat(201), { a: 1 }, 'x'.repeat(200)]) guest.send({ type: 'marker', label });
    await afterEverything(guest, host);
    expect(host.of('marker').map((m) => m.label)).toEqual(['', '', 'x'.repeat(200)]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('passes on presence and capability as booleans only', async () => {
    const { host, guest } = await hostAndGuest('fld-bool-aaa');
    guest.send({ type: 'presence', micOn: 'x'.repeat(1_000), camOn: 1, screenSharing: { a: 1 } });
    guest.send({ type: 'presence', micOn: true, camOn: true, screenSharing: true });
    guest.send({ type: 'recording-capability', mp4: { a: 1 }, wav: 'yes' });
    guest.send({ type: 'recording-capability', mp4: true, wav: true });
    await afterEverything(guest, host);
    expect(host.of('presence')).toMatchObject([
      { micOn: false, camOn: false, screenSharing: false },
      { micOn: true, camOn: true, screenSharing: true },
    ]);
    expect(host.of('recording-capability')).toMatchObject([
      { mp4: false, wav: false },
      { mp4: true, wav: true },
    ]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('cuts the reason of a leave to 64 characters, and gives its own for one that is no string', async () => {
    const { host, guest } = await hostAndGuest('fld-leav-aaa');
    const second = await enter('fld-leav-aaa', 'G2');
    guest.send({ type: 'leave', reason: 'r'.repeat(3_000) });
    await until(() => host.of('peer-left').length === 1);
    second.send({ type: 'leave', reason: { a: 1 } });
    await until(() => host.of('peer-left').length === 2);
    expect(host.of('peer-left').map((m) => m.reason)).toEqual(['r'.repeat(64), 'disconnect']);
    host.ws.close();
  });

  it('starts and stops a take whose id is no string or too long, with an empty id', async () => {
    const { host, guest } = await hostAndGuest('fld-recd-aaa');
    for (const recordingId of ['i'.repeat(65), { a: 1 }, 'i'.repeat(64)]) {
      host.send({ type: 'recording-started', recordingId, kind: 'camera', filename: 'f.mp4' });
      host.send({ type: 'recording-stop', recordingId });
    }
    await until(() => guest.of('recording-stop').length === 3);
    expect(guest.of('recording-started').map((m) => m.recordingId)).toEqual(['', '', 'i'.repeat(64)]);
    expect(guest.of('recording-stop').map((m) => m.recordingId)).toEqual(['', '', 'i'.repeat(64)]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });
});
