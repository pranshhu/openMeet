import { describe, it, expect, vi } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { runInDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import type { ServerMessage } from '@openmeet/protocol';
import { Room } from '../src/do/Room.js';
import { insertRecording } from '../src/db/queries.js';

async function createRoom(ip?: string): Promise<{ slug: string; hostToken: string }> {
  const res = await SELF.fetch('https://test/api/rooms', {
    method: 'POST',
    headers: ip ? { 'CF-Connecting-IP': ip } : {},
  });
  expect(res.status).toBe(201);
  const setCookie = res.headers.get('Set-Cookie')!;
  const { slug } = (await res.json()) as { slug: string };
  const m = setCookie.match(new RegExp(`host_token__${slug}=([0-9a-f]+)`));
  return { slug, hostToken: m![1]! };
}

// Seed a room directly in D1 (no POST /api/rooms) to avoid the 10/min rate
// limit shared across tests in this worker run.
async function seedRoom(slug: string, hostToken: string): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO rooms (slug, host_token, created_at, expires_at, consumed) VALUES (?, ?, ?, ?, 0)'
  )
    .bind(slug, hostToken, Date.now(), Date.now() + 3_600_000)
    .run();
}

async function openWs(slug: string, cookie?: string, search = ''): Promise<WebSocket> {
  const res = await SELF.fetch(`https://test/ws/r/${slug}${search}`, {
    headers: {
      Upgrade: 'websocket',
      ...(cookie ? { Cookie: cookie } : {}),
    },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  return ws as unknown as WebSocket;
}

function waitForMessage(ws: WebSocket): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    const onMsg = (e: MessageEvent) => {
      ws.removeEventListener('message', onMsg);
      try {
        resolve(JSON.parse(e.data as string) as ServerMessage);
      } catch (err) {
        reject(err);
      }
    };
    ws.addEventListener('message', onMsg);
  });
}

function waitForRoleAssigned(ws: WebSocket): Promise<ServerMessage & { type: 'role-assigned' }> {
  return new Promise((resolve, reject) => {
    const onMsg = (e: MessageEvent) => {
      try {
        const msg = JSON.parse(e.data as string) as ServerMessage;
        if (msg.type === 'role-assigned') {
          ws.removeEventListener('message', onMsg);
          resolve(msg as ServerMessage & { type: 'role-assigned' });
        }
      } catch (err) {
        reject(err);
      }
    };
    ws.addEventListener('message', onMsg);
  });
}

function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.addEventListener('close', (e) => resolve({ code: e.code, reason: e.reason }));
  });
}

function waitForRoleOrClose(
  ws: WebSocket
): Promise<
  | { kind: 'role-assigned'; msg: ServerMessage & { type: 'role-assigned' } }
  | { kind: 'close'; code: number; reason: string }
> {
  return new Promise((resolve, reject) => {
    const onMsg = (e: MessageEvent) => {
      try {
        const msg = JSON.parse(e.data as string) as ServerMessage;
        if (msg.type === 'role-assigned') {
          cleanup();
          resolve({ kind: 'role-assigned', msg: msg as ServerMessage & { type: 'role-assigned' } });
        }
      } catch (err) {
        cleanup();
        reject(err);
      }
    };
    const onClose = (e: Event) => {
      cleanup();
      const ce = e as CloseEvent;
      resolve({ kind: 'close', code: ce.code, reason: ce.reason });
    };
    const cleanup = () => {
      ws.removeEventListener('message', onMsg);
      ws.removeEventListener('close', onClose);
    };
    ws.addEventListener('message', onMsg);
    ws.addEventListener('close', onClose);
  });
}

describe('Room DO — WS join', () => {
  it('accepts host with cookie and assigns role=host', async () => {
    const { slug, hostToken } = await createRoom();
    const ws = await openWs(slug, `host_token__${slug}=${hostToken}`);
    ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    const msg = await waitForMessage(ws);
    expect(msg.type).toBe('role-assigned');
    if (msg.type === 'role-assigned') {
      expect(msg.role).toBe('host');
      expect(msg.peerCount).toBe(1);
    }
    ws.close();
  });

  it('accepts guest without cookie and assigns role=guest', async () => {
    const { slug } = await createRoom();
    const ws = await openWs(slug);
    ws.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
    const msg = await waitForMessage(ws);
    expect(msg.type).toBe('role-assigned');
    if (msg.type === 'role-assigned') expect(msg.role).toBe('guest');
    ws.close();
  });

  // The regression that stranded every call on "Connecting…": politeness used to
  // be derived client-side as `role === 'guest'`, so when neither tab held the
  // host token — opening the invite link directly, a new tab, private mode —
  // BOTH peers were 'guest', BOTH polite, and no offer/answer pair could ever
  // complete. Ordinals are a TOTAL order, so every pair has exactly one impolite
  // side (the lower ordinal) no matter how role assignment lands or how many
  // peers are present.
  it('gives every pair exactly one impolite side, even when all peers are guests', async () => {
    const { slug } = await createRoom();
    const a = await openWs(slug); // no cookie, no hostToken -> guest
    a.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua' }));
    const ma = await waitForMessage(a);
    const b = await openWs(slug); // also guest
    b.send(JSON.stringify({ type: 'join', displayName: 'B', userAgent: 'ua' }));
    const mb = await waitForMessage(b);

    expect(ma.type).toBe('role-assigned');
    expect(mb.type).toBe('role-assigned');
    if (ma.type === 'role-assigned' && mb.type === 'role-assigned') {
      expect(ma.role).toBe('guest');
      expect(mb.role).toBe('guest'); // role degraded...
      expect(ma.ordinal).not.toBe(mb.ordinal); // ...but negotiation still works
      expect(ma.ordinal).toBeLessThan(mb.ordinal); // first in is impolite
      expect(ma.peerId).not.toBe(mb.peerId);
    }
    a.close();
    b.close();
  });

  it('relays marker, chat and presence to the other peer, stamped with from, fromPeerId and fromName', async () => {
    // seedRoom, not createRoom: POST /api/rooms is rate-limited to 10 per 60s
    // per isolate, and these tests share one.
    const slug = 'mrk-erpq-aaa';
    await seedRoom(slug, 'tok-marker-aaa');
    const a = await openWs(slug);
    a.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua' }));
    await waitForMessage(a);
    const b = await openWs(slug);
    b.send(JSON.stringify({ type: 'join', displayName: 'B', userAgent: 'ua' }));
    const bRoleAssigned = await waitForMessage(b);
    await waitForMessage(a); // peer-joined
    const bPeerId = bRoleAssigned.type === 'role-assigned' ? bRoleAssigned.peerId : '';

    b.send(JSON.stringify({ type: 'marker', label: 'Topic two' }));
    const relayedMarker = await waitForMessage(a);
    expect(relayedMarker.type).toBe('marker');
    if (relayedMarker.type === 'marker') {
      expect(relayedMarker.label).toBe('Topic two');
      expect(relayedMarker.from).toBe('guest');
      expect(relayedMarker.fromPeerId).toBe(bPeerId);
      expect(relayedMarker.fromName).toBe('B');
    }

    b.send(JSON.stringify({ type: 'chat', text: 'hello', ts: 1234 }));
    const relayedChat = await waitForMessage(a);
    expect(relayedChat.type).toBe('chat');
    if (relayedChat.type === 'chat') {
      expect(relayedChat.text).toBe('hello');
      expect(relayedChat.from).toBe('guest');
      expect(relayedChat.fromPeerId).toBe(bPeerId);
      expect(relayedChat.fromName).toBe('B');
    }

    b.send(JSON.stringify({ type: 'presence', micOn: false, camOn: true, screenSharing: false }));
    const relayedPresence = await waitForMessage(a);
    expect(relayedPresence.type).toBe('presence');
    if (relayedPresence.type === 'presence') {
      expect(relayedPresence.micOn).toBe(false);
      expect(relayedPresence.camOn).toBe(true);
      expect(relayedPresence.screenSharing).toBe(false);
      expect(relayedPresence.from).toBe('guest');
      expect(relayedPresence.fromPeerId).toBe(bPeerId);
      expect(relayedPresence.fromName).toBe('B');
    }

    a.close();
    b.close();
  });

  it('relays recording-capability to the other peer, stamped with from and fromPeerId', async () => {
    const slug = 'cap-erpq-aaa';
    await seedRoom(slug, 'tok-cap-aaaa');
    const a = await openWs(slug);
    a.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua' }));
    await waitForMessage(a);
    const b = await openWs(slug);
    b.send(JSON.stringify({ type: 'join', displayName: 'B', userAgent: 'ua' }));
    const bRoleAssigned = await waitForMessage(b);
    await waitForMessage(a); // peer-joined
    const bPeerId = bRoleAssigned.type === 'role-assigned' ? bRoleAssigned.peerId : '';

    b.send(JSON.stringify({ type: 'recording-capability', mp4: false, wav: true }));
    const relayed = await waitForMessage(a);
    expect(relayed.type).toBe('recording-capability');
    if (relayed.type === 'recording-capability') {
      expect(relayed.mp4).toBe(false);
      expect(relayed.wav).toBe(true);
      expect(relayed.from).toBe('guest');
      expect(relayed.fromPeerId).toBe(bPeerId);
    }
    a.close();
    b.close();
  });

  it('relays recording-capability with note to the other peer', async () => {
    const slug = 'cap-note-aaa';
    await seedRoom(slug, 'tok-cap-note');
    const a = await openWs(slug);
    a.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua' }));
    await waitForMessage(a);
    const b = await openWs(slug);
    b.send(JSON.stringify({ type: 'join', displayName: 'B', userAgent: 'ua' }));
    const bRoleAssigned = await waitForMessage(b);
    await waitForMessage(a); // peer-joined
    const bPeerId = bRoleAssigned.type === 'role-assigned' ? bRoleAssigned.peerId : '';

    b.send(JSON.stringify({ type: 'recording-capability', mp4: true, wav: false, note: 'safari' }));
    const relayed = await waitForMessage(a);
    expect(relayed.type).toBe('recording-capability');
    if (relayed.type === 'recording-capability') {
      expect(relayed.mp4).toBe(true);
      expect(relayed.wav).toBe(false);
      expect((relayed as unknown as { note?: string }).note).toBe('safari');
      expect(relayed.from).toBe('guest');
      expect(relayed.fromPeerId).toBe(bPeerId);
    }
    a.close();
    b.close();
  });

  it('drops a recording-capability note that is not a known code', async () => {
    const slug = 'cap-note-bbb';
    await seedRoom(slug, 'tok-cap-note-b');
    const a = await openWs(slug);
    a.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua' }));
    await waitForMessage(a);
    const b = await openWs(slug);
    b.send(JSON.stringify({ type: 'join', displayName: 'B', userAgent: 'ua' }));
    await waitForMessage(b);
    await waitForMessage(a); // peer-joined

    b.send(JSON.stringify({ type: 'recording-capability', mp4: true, wav: true, note: 'Host: click this link' }));
    const relayed = await waitForMessage(a);
    expect(relayed.type).toBe('recording-capability');
    expect('note' in relayed).toBe(false);
    a.close();
    b.close();
  });

  it('closes with 4002 (invalid_slug) for a room that never existed', async () => {
    const ws = await openWs('zzz-zzzz-zzz'); // valid format, no such room
    const { code, reason } = await waitForClose(ws);
    expect(code).toBe(4002);
    expect(reason).toBe('invalid_slug');
  });

  it('closes with 4003 (expired_slug) for a known but expired room', async () => {
    await env.DB.prepare(
      'INSERT INTO rooms (slug, host_token, created_at, expires_at, consumed) VALUES (?, ?, ?, ?, 0)'
    )
      .bind('exp-ired-aaa', 'tok-exp-aaa', Date.now() - 7_200_000, Date.now() - 3_600_000)
      .run();
    const ws = await openWs('exp-ired-aaa');
    const { code, reason } = await waitForClose(ws);
    expect(code).toBe(4003);
    expect(reason).toBe('expired_slug');
  });

  it('does not corrupt room slug when a percent-encoded request routes to the room', async () => {
    const { slug, hostToken } = await createRoom('10.0.19.5');
    const host = await openWs(slug, `host_token__${slug}=${hostToken}`);

    // Percent-encode the last character of the slug: the router decodes it,
    // so it routes to the same Durable Object, but the raw path has the percent encoding.
    const lastChar = slug[slug.length - 1]!;
    const encodedChar = `%${lastChar.charCodeAt(0).toString(16)}`;
    const encodedSlug = `${slug.slice(0, -1)}${encodedChar}`;

    const encodedRes = await SELF.fetch(`https://test/ws/r/${encodedSlug}`, {
      headers: { Upgrade: 'websocket' },
    });
    expect(encodedRes.status).toBe(101);
    const encodedWs = encodedRes.webSocket!;
    encodedWs.accept();
    const { code, reason } = await waitForClose(encodedWs as unknown as WebSocket);
    expect(code).toBe(4002);
    expect(reason).toBe('invalid_slug');

    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    const msg = await waitForMessage(host);
    expect(msg.type).toBe('role-assigned');

    const session = await env.DB.prepare('SELECT id, room_slug FROM sessions WHERE room_slug = ?')
      .bind(slug)
      .first<{ id: string; room_slug: string }>();
    expect(session).not.toBeNull();
    expect(session?.room_slug).toBe(slug);

    host.close();
  });

  it('closes with 4002 (invalid_slug) when raw path is not a well-formed slug', async () => {
    await seedRoom('not_a_valid_slug', 'tok-not-valid');
    const id = env.ROOM_DO.idFromName('mal-form-aaa');
    const stub = env.ROOM_DO.get(id);
    const res = await stub.fetch('https://test/ws/r/not-a-valid-slug', {
      headers: { Upgrade: 'websocket' },
    });
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    ws.accept();
    const { code, reason } = await waitForClose(ws as unknown as WebSocket);
    expect(code).toBe(4002);
    expect(reason).toBe('invalid_slug');
  });

  it('assigns role=host when join carries a valid hostToken (no cookie, cross-origin path)', async () => {
    await seedRoom('hto-kenn-aaa', 'tok-host-aaa');
    const ws = await openWs('hto-kenn-aaa'); // no cookie
    ws.send(
      JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua', hostToken: 'tok-host-aaa' })
    );
    const msg = await waitForMessage(ws);
    expect(msg.type).toBe('role-assigned');
    if (msg.type === 'role-assigned') expect(msg.role).toBe('host');
    ws.close();
  });

  it('stays role=guest when join carries a wrong hostToken', async () => {
    await seedRoom('hto-kenn-bbb', 'tok-host-bbb');
    const ws = await openWs('hto-kenn-bbb');
    ws.send(
      JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua', hostToken: 'wrong-token' })
    );
    const msg = await waitForMessage(ws);
    expect(msg.type).toBe('role-assigned');
    if (msg.type === 'role-assigned') expect(msg.role).toBe('guest');
    ws.close();
  });

  it('enforces unique host: newest verified host replaces previous host connection (overlap)', async () => {
    const slug = 'uni-queh-ost';
    const hostToken = 'tok-unique-host';
    await seedRoom(slug, hostToken);

    // Socket A joins with host token -> becomes host
    const a = await openWs(slug);
    const closePromiseA = waitForClose(a);
    a.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua', hostToken }));
    const ma = await waitForMessage(a);
    expect(ma.type).toBe('role-assigned');
    if (ma.type === 'role-assigned') {
      expect(ma.role).toBe('host');
    }

    // Socket B joins with same token while A is still open -> becomes host
    const b = await openWs(slug);
    b.send(JSON.stringify({ type: 'join', displayName: 'B', userAgent: 'ua', hostToken }));
    const mb = await waitForRoleAssigned(b);
    expect(mb.type).toBe('role-assigned');
    expect(mb.role).toBe('host');

    // Socket A is closed with code 4006 (WS_CLOSE_REPLACED) and reason 'replaced'
    const closeA = await closePromiseA;
    expect(closeA.code).toBe(4006);
    expect(closeA.reason).toBe('replaced');

    b.close();
  });

  it('enforces unique host with cookies: second socket with valid cookie replaces first host', async () => {
    const slug = 'uni-quec-ook';
    const hostToken = 'tok-unique-cook';
    await seedRoom(slug, hostToken);

    const c1 = await openWs(slug, `host_token__${slug}=${hostToken}`);
    const closePromiseC1 = waitForClose(c1);
    c1.send(JSON.stringify({ type: 'join', displayName: 'C1', userAgent: 'ua' }));
    const m1 = await waitForMessage(c1);
    expect(m1.type).toBe('role-assigned');
    if (m1.type === 'role-assigned') {
      expect(m1.role).toBe('host');
    }

    const c2 = await openWs(slug, `host_token__${slug}=${hostToken}`);
    c2.send(JSON.stringify({ type: 'join', displayName: 'C2', userAgent: 'ua' }));
    const m2 = await waitForRoleAssigned(c2);
    expect(m2.type).toBe('role-assigned');
    expect(m2.role).toBe('host');

    const closeC1 = await closePromiseC1;
    expect(closeC1.code).toBe(4006);
    expect(closeC1.reason).toBe('replaced');

    c2.close();
  });

  it('preserves recording state when host is replaced during recording', async () => {
    const slug = 'rec-repl-ace';
    const hostToken = 'tok-rec-replace';
    await seedRoom(slug, hostToken);

    const a = await openWs(slug);
    const closePromiseA = waitForClose(a);
    a.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua', hostToken }));
    const ma = await waitForMessage(a);
    expect(ma.type).toBe('role-assigned');
    if (ma.type === 'role-assigned') {
      expect(ma.role).toBe('host');
    }

    a.send(
      JSON.stringify({ type: 'recording-started', recordingId: 'r-repl', kind: 'camera', filename: 'h.mp4' })
    );
    await new Promise((r) => setTimeout(r, 50));

    // B joins with same token while A was recording
    const b = await openWs(slug);
    b.send(JSON.stringify({ type: 'join', displayName: 'B', userAgent: 'ua', hostToken }));
    const mb = await waitForRoleAssigned(b);
    expect(mb.type).toBe('role-assigned');
    expect(mb.role).toBe('host');
    expect(mb.recording).toBe(true);

    const closeA = await closePromiseA;
    expect(closeA.code).toBe(4006);

    b.close();
  });

  it('admits reconnecting host into a full room of 4 recorded peers and broadcasts peer-left for replaced host', async () => {
    const slug = 'rec-full-aaa';
    const hostToken = 'tok-full-room';
    await seedRoom(slug, hostToken);

    // Host A joins
    const a = await openWs(slug);
    const closePromiseA = waitForClose(a);
    a.send(JSON.stringify({ type: 'join', displayName: 'HostA', userAgent: 'ua', hostToken }));
    const ma = await waitForMessage(a);
    expect(ma.type).toBe('role-assigned');
    const hostAPeerId = (ma as { peerId: string }).peerId;

    // 3 guests join -> room has 4 recorded peers (Host A + 3 guests)
    const guests: WebSocket[] = [];
    const guestMessages: ServerMessage[][] = [[], [], []];
    for (let i = 0; i < 3; i++) {
      const g = await openWs(slug);
      g.addEventListener('message', (e) => {
        guestMessages[i]!.push(JSON.parse(e.data as string) as ServerMessage);
      });
      g.send(JSON.stringify({ type: 'join', displayName: `G${i}`, userAgent: 'ua' }));
      guests.push(g);
    }

    // Wait until all 3 guests have received their role-assigned
    for (let i = 0; i < 3; i++) {
      for (let attempt = 0; attempt < 20; attempt++) {
        if (guestMessages[i]!.some((m) => m.type === 'role-assigned')) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(guestMessages[i]!.some((m) => m.type === 'role-assigned')).toBe(true);
    }

    // Socket B presents the same host token while A is still open
    const b = await openWs(slug);
    b.send(JSON.stringify({ type: 'join', displayName: 'HostB', userAgent: 'ua', hostToken }));

    // B gets role-assigned with role host (not close 4001)
    const mb = await waitForRoleAssigned(b);
    expect(mb.type).toBe('role-assigned');
    expect(mb.role).toBe('host');

    // Socket A is closed with replaced (4006)
    const closeA = await closePromiseA;
    expect(closeA.code).toBe(4006);
    expect(closeA.reason).toBe('replaced');

    // Wait briefly for all message delivery
    for (let attempt = 0; attempt < 20; attempt++) {
      const allReceived = guestMessages.every((msgs) =>
        msgs.some((m) => m.type === 'peer-left' && m.peerId === hostAPeerId)
      );
      if (allReceived) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    // Each other peer receives exactly one peer-left for A's peerId
    for (let i = 0; i < 3; i++) {
      const peerLeftMsgs = guestMessages[i]!.filter(
        (m) => m.type === 'peer-left' && m.peerId === hostAPeerId
      );
      expect(peerLeftMsgs).toHaveLength(1);
    }

    b.close();
    guests.forEach((g) => g.close());
  });

  it('does not admit concurrent joins beyond the recorded seat cap', async () => {
    const slug = 'con-curr-aaa';
    await seedRoom(slug, 'tok-curr-aaa');
    const open: WebSocket[] = [];
    for (let i = 0; i < 3; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `P${i}`, userAgent: 'ua' }));
      const msg = await waitForRoleAssigned(ws);
      expect(msg.type).toBe('role-assigned');
      open.push(ws);
    }

    const ws4 = await openWs(slug);
    const ws5 = await openWs(slug);
    const resultPromise4 = waitForRoleOrClose(ws4);
    const resultPromise5 = waitForRoleOrClose(ws5);

    ws4.send(JSON.stringify({ type: 'join', displayName: 'P4', userAgent: 'ua' }));
    ws5.send(JSON.stringify({ type: 'join', displayName: 'P5', userAgent: 'ua' }));

    const [r4, r5] = await Promise.all([resultPromise4, resultPromise5]);

    const roleAssignedCount = [r4, r5].filter((r) => r.kind === 'role-assigned').length;
    const rejected4001Count = [r4, r5].filter(
      (r) => r.kind === 'close' && r.code === 4001
    ).length;

    expect(roleAssignedCount).toBe(1);
    expect(rejected4001Count).toBe(1);

    open.forEach((w) => w.close());
    ws4.close();
    ws5.close();
  });


  // Mesh is O(n^2) connections, so the room caps at 4. Beyond ~4-5 the honest
  // answer is an SFU, which would mean a media server — breaking both the
  // free-tier promise and the "bytes never touch a server" guarantee.
  it('accepts up to 4 peers and rejects the 5th with close code 4001', async () => {
    const slug = 'cap-acit-aaa';
    await seedRoom(slug, 'tok-cap-aaa');
    const open: WebSocket[] = [];
    for (let i = 0; i < 4; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `P${i}`, userAgent: 'ua' }));
      const msg = await waitForMessage(ws);
      expect(msg.type).toBe('role-assigned');
      open.push(ws);
    }

    const overflow = await openWs(slug);
    overflow.send(JSON.stringify({ type: 'join', displayName: 'X', userAgent: 'ua' }));
    const closeCode = await new Promise<number>((resolve) => {
      overflow.addEventListener('close', (e) => resolve((e as CloseEvent).code));
    });
    expect(closeCode).toBe(4001);
    open.forEach((w) => w.close());
  });

  it('ignores a clientId longer than 64 characters (stored in the socket attachment)', async () => {
    const slug = 'cid-long-aaa';
    await seedRoom(slug, 'tok-cid-long');
    const long = 'x'.repeat(65);
    const a = await openWs(slug);
    a.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua', clientId: long }));
    expect((await waitForMessage(a)).type).toBe('role-assigned');
    const b = await openWs(slug);
    b.send(JSON.stringify({ type: 'join', displayName: 'B', userAgent: 'ua', clientId: long }));
    expect((await waitForMessage(b)).type).toBe('role-assigned');
    // Not treated as the same tab: A is still connected and hears B join.
    expect((await waitForMessage(a)).type).toBe('peer-joined');
    a.close();
    b.close();
  });

  it('full room (4 recorded) + a socket with the same client id is admitted and closes old socket, while different id gets 4001', async () => {
    const slug = 'cap-stab-aaa';
    await seedRoom(slug, 'tok-cap-stab');
    const open: WebSocket[] = [];
    const clientIds = ['cid-0', 'cid-1', 'cid-2', 'cid-3'];
    for (let i = 0; i < 4; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `P${i}`, userAgent: 'ua', clientId: clientIds[i] }));
      const msg = await waitForMessage(ws);
      expect(msg.type).toBe('role-assigned');
      open.push(ws);
    }

    const oldSocketClosedPromise = new Promise<{ code: number; reason: string }>((resolve) => {
      open[3]!.addEventListener('close', (e) => {
        resolve({ code: (e as CloseEvent).code, reason: (e as CloseEvent).reason });
      });
    });

    const reconnecting = await openWs(slug);
    reconnecting.send(JSON.stringify({ type: 'join', displayName: 'P3-reconnected', userAgent: 'ua', clientId: 'cid-3' }));
    const recMsg = await waitForRoleAssigned(reconnecting);
    expect(recMsg.type).toBe('role-assigned');

    const oldClose = await oldSocketClosedPromise;
    expect(oldClose.code).toBe(4006);
    expect(oldClose.reason).toBe('replaced');

    const different = await openWs(slug);
    different.send(JSON.stringify({ type: 'join', displayName: 'Diff', userAgent: 'ua', clientId: 'cid-diff' }));
    const diffCloseCode = await new Promise<number>((resolve) => {
      different.addEventListener('close', (e) => resolve((e as CloseEvent).code));
    });
    expect(diffCloseCode).toBe(4001);

    open.forEach((w) => {
      try { w.close(); } catch { /* ignore */ }
    });
    reconnecting.close();
  });

  it('gives every peer in a 4-way room a distinct id and ordinal', async () => {
    const slug = 'mes-hnet-aaa';
    await seedRoom(slug, 'tok-mesh-aaa');
    const ids = new Set<string>();
    const ordinals = new Set<number>();
    const open: WebSocket[] = [];
    for (let i = 0; i < 4; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `P${i}`, userAgent: 'ua' }));
      const msg = await waitForMessage(ws);
      if (msg.type === 'role-assigned') {
        ids.add(msg.peerId);
        ordinals.add(msg.ordinal);
        // Each joiner is told about everyone already present, so it can open a
        // connection to each rather than only learning of future arrivals.
        expect(msg.peers).toHaveLength(i);
      }
      open.push(ws);
    }
    expect(ids.size).toBe(4);
    expect(ordinals.size).toBe(4);
    open.forEach((w) => w.close());
  });

  it('rejects a malformed join with invalid_join error and close code 4005', async () => {
    const slug = 'mal-form-aaa';
    await seedRoom(slug, 'tok-malform-aaa');
    const ws = await openWs(slug);
    const msgPromise = waitForMessage(ws);
    const closePromise = waitForClose(ws);
    ws.send(JSON.stringify({ type: 'join', name: 'x' }));
    const msg = await msgPromise;
    expect(msg).toEqual({
      type: 'error',
      code: 'invalid_join',
      message: 'join requires string displayName and userAgent',
    });
    const { code } = await closePromise;
    expect(code).toBe(4005);
  });
});

describe('Room DO — signaling relay', () => {
  it('relays webrtc-offer from host to guest with from=host', async () => {
    const { slug, hostToken } = await createRoom();
    const host = await openWs(slug, `host_token__${slug}=${hostToken}`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(host); // role-assigned

    const guest = await openWs(slug);
    guest.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
    await waitForMessage(guest); // role-assigned

    const hostPeerJoined = await waitForMessage(host);
    expect(hostPeerJoined.type).toBe('peer-joined');

    host.send(JSON.stringify({ type: 'webrtc-offer', sdp: 'v=0\r\n' }));
    const guestReceived = await waitForMessage(guest);
    expect(guestReceived.type).toBe('webrtc-offer');
    if (guestReceived.type === 'webrtc-offer') {
      expect(guestReceived.sdp).toBe('v=0\r\n');
      expect(guestReceived.from).toBe('host');
    }
    host.close();
    guest.close();
  });

  it('does not echo SDP back to sender (loop guard)', async () => {
    const { slug, hostToken } = await createRoom();
    const host = await openWs(slug, `host_token__${slug}=${hostToken}`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(host);

    const guest = await openWs(slug);
    guest.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
    await waitForMessage(guest);
    await waitForMessage(host); // peer-joined

    host.send(JSON.stringify({ type: 'webrtc-offer', sdp: 'v=0' }));

    const guestMsg = await waitForMessage(guest);
    expect(guestMsg.type).toBe('webrtc-offer');

    const hostRace = await Promise.race([
      waitForMessage(host).then((m) => ({ kind: 'msg' as const, m })),
      new Promise<{ kind: 'timeout' }>((r) => setTimeout(() => r({ kind: 'timeout' }), 200)),
    ]);
    expect(hostRace.kind).toBe('timeout');

    host.close();
    guest.close();
  });
});

describe('Room DO — close handshake', () => {
  // Without the DO reciprocating ws.close() in webSocketClose, a client that
  // initiates close never receives its own close event promptly — it waits
  // out whatever the runtime's abandoned-connection timeout is (10s+ in real
  // Chrome). The DO must echo a close frame so the handshake completes.
  it('completes the closing handshake promptly when the client initiates close', async () => {
    const slug = 'clo-sehn-daa';
    const hostToken = 'tok-close-hs';
    await seedRoom(slug, hostToken);
    const ws = await openWs(slug, `host_token__${slug}=${hostToken}`);
    ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(ws);

    const closed = waitForClose(ws);
    ws.close();
    const result = await Promise.race([
      closed.then(() => 'closed' as const),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 1500)),
    ]);
    expect(
      result,
      'close event did not fire within 1.5s — webSocketClose never reciprocates ws.close()'
    ).toBe('closed');
  });
});

describe('Room DO — save() left guard', () => {
  // webSocketMessage deserialises its own copy of the attachment, then awaits
  // D1 (insertSession/markRoomConsumed) before saving it back. If onClose for
  // the same socket runs during that await (its own close, or a host
  // replacement) and saves left:true, the message handler's later save must
  // not clobber it with a stale copy that lacks the flag — otherwise a
  // departed socket reappears in allPeers()/role-assigned.peers.
  it('keeps left:true once set, even when a caller saves a stale copy without it', async () => {
    const slug = 'sav-elef-taa';
    const hostToken = 'tok-save-left';
    await seedRoom(slug, hostToken);
    const host = await openWs(slug, `host_token__${slug}=${hostToken}`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(host);

    const id = env.ROOM_DO.idFromName(slug);
    const stub = env.ROOM_DO.get(id);

    const leftAfterStaleSave = await runInDurableObject(stub, async (instance, state) => {
      const serverWs = state.getWebSockets()[0]!;
      const room = instance as unknown as {
        peer: (ws: WebSocket) => Record<string, unknown> & { left?: boolean };
        save: (ws: WebSocket, p: Record<string, unknown> & { left?: boolean }) => void;
      };
      // A handler mid-await deserialised its own copy BEFORE onClose ran.
      const stale = room.peer(serverWs);
      // onClose runs first (its own close, or closeExistingHosts) and marks left.
      room.save(serverWs, { ...room.peer(serverWs), left: true });
      // The mid-await handler now saves its stale copy, which has no `left`.
      room.save(serverWs, stale);
      return room.peer(serverWs).left;
    });

    expect(
      leftAfterStaleSave,
      'a stale save clobbered left — the departed socket would reappear in allPeers()'
    ).toBe(true);
    host.close();
  });
});

describe('Room DO — heartbeat', () => {
  it('replies pong to ping', async () => {
    const { slug, hostToken } = await createRoom('10.0.18.1');
    const ws = await openWs(slug, `host_token__${slug}=${hostToken}`);
    ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(ws);

    // A host is also sent `room-access` after its role-assigned, so wait for the pong itself.
    const pong = new Promise<ServerMessage>((resolve) => {
      ws.addEventListener('message', (e) => {
        const m = JSON.parse(e.data as string) as ServerMessage;
        if (m.type === 'pong') resolve(m);
      });
    });
    ws.send(JSON.stringify({ type: 'ping' }));
    expect((await pong).type).toBe('pong');
    ws.close();
  });
});

describe('Room DO — peer-left on close', () => {
  it('notifies remaining peer when other closes', async () => {
    const { slug, hostToken } = await createRoom('10.0.18.2');
    const host = await openWs(slug, `host_token__${slug}=${hostToken}`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(host);

    const guest = await openWs(slug);
    guest.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
    await waitForMessage(guest);
    await waitForMessage(host); // peer-joined

    guest.close();
    const hostMsg = await waitForMessage(host);
    expect(hostMsg.type).toBe('peer-left');
    if (hostMsg.type === 'peer-left') expect(hostMsg.role).toBe('guest');
    host.close();
  });
});

describe('Room DO — D1 persistence', () => {
  it('inserts a session row when first peer joins', async () => {
    const { slug, hostToken } = await createRoom('10.0.19.1');
    const ws = await openWs(slug, `host_token__${slug}=${hostToken}`);
    ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(ws);
    const row = await env.DB.prepare('SELECT * FROM sessions WHERE room_slug = ?')
      .bind(slug)
      .first();
    expect(row).not.toBeNull();
    ws.close();
  });

  it('inserts a participant row per joiner', async () => {
    const { slug, hostToken } = await createRoom('10.0.19.2');
    const host = await openWs(slug, `host_token__${slug}=${hostToken}`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua-host' }));
    await waitForMessage(host);

    const guest = await openWs(slug);
    guest.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua-guest' }));
    await waitForMessage(guest);

    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM participants').first<{ n: number }>();
    expect(row?.n).toBeGreaterThanOrEqual(2);
    host.close();
    guest.close();
  });

  it('marks room consumed on first join', async () => {
    const { slug, hostToken } = await createRoom('10.0.19.3');
    const ws = await openWs(slug, `host_token__${slug}=${hostToken}`);
    ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(ws);
    const row = await env.DB.prepare('SELECT consumed FROM rooms WHERE slug = ?')
      .bind(slug)
      .first<{ consumed: number }>();
    expect(row?.consumed).toBe(1);
    ws.close();
  });

  it('persists a recordings row with status=recording on recording-started', async () => {
    const { slug, hostToken } = await createRoom('10.0.19.4');
    const ws = await openWs(slug, `host_token__${slug}=${hostToken}`);
    ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(ws);

    const recordingId = crypto.randomUUID();
    ws.send(
      JSON.stringify({
        type: 'recording-started',
        recordingId,
        kind: 'camera',
        filename: 'host_x.mp4',
      })
    );

    let row: { id: string; status: string; started_at: number } | null = null;
    for (let i = 0; i < 20 && !row; i++) {
      row = await env.DB.prepare('SELECT * FROM recordings WHERE id = ?')
        .bind(recordingId)
        .first<{ id: string; status: string; started_at: number }>();
      if (!row) await new Promise((r) => setTimeout(r, 25));
    }
    expect(row).not.toBeNull();
    expect(row?.status).toBe('recording');
    expect(row?.started_at).toBeGreaterThan(1e12);
    ws.close();
  });

  it('logs an error and takes the count back when insertRecording fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { slug, hostToken } = await createRoom('10.0.19.99');
      const ws = await openWs(slug, `host_token__${slug}=${hostToken}`);
      ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
      await waitForMessage(ws);

      // A database that refuses this one row stands in for the real failures
      // an insert can hit. A conflicting id no longer reaches the catch:
      // resuming a take is not an error.
      const recordingId = 'r-insert-refused';
      await env.DB.prepare(
        `CREATE TRIGGER refuse_take BEFORE INSERT ON recordings
           WHEN NEW.id = '${recordingId}'
           BEGIN SELECT RAISE(ABORT, 'refused'); END`
      ).run();

      ws.send(
        JSON.stringify({
          type: 'recording-started',
          recordingId,
          kind: 'camera',
          filename: 'host_x.mp4',
        })
      );

      for (let i = 0; i < 20; i++) {
        if (errorSpy.mock.calls.some((c) => c[0] === 'room:insertRecording')) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const matchingCall = errorSpy.mock.calls.find((c) => c[0] === 'room:insertRecording');
      expect(matchingCall, 'expected console.error with room:insertRecording').toBeDefined();
      expect(matchingCall![0]).toBe('room:insertRecording');

      // No row was written, so the session must not have spent one.
      const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(slug));
      const stored = await runInDurableObject(stub, async (_instance, state) =>
        state.storage.get<{ recordingCount?: number }>('session')
      );
      expect(stored?.recordingCount).toBe(0);
      ws.close();
    } finally {
      await env.DB.prepare('DROP TRIGGER IF EXISTS refuse_take').run();
      errorSpy.mockRestore();
    }
  });

  // Recording is one room-wide act. The guest's capture is STARTED by this
  // relay, so if the DO swallows it (as it used to) the host records itself
  // talking to a silent, unrecorded guest and nobody finds out until playback.
  it('relays recording-started to the other peer', async () => {
    const slug = 'rel-star-aaa';
    await seedRoom(slug, 'tok-relay-start');
    const host = await openWs(slug, `host_token__${slug}=tok-relay-start`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(host);
    const guest = await openWs(slug);
    guest.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
    await waitForMessage(guest); // role-assigned
    await waitForMessage(host); // peer-joined

    const seen = waitForMessage(guest);
    host.send(
      JSON.stringify({ type: 'recording-started', recordingId: 'r-1', kind: 'camera', filename: 'host_x.mp4' })
    );
    const msg = await seen;
    expect(msg.type).toBe('recording-started');
    if (msg.type === 'recording-started') {
      expect(msg.recordingId).toBe('r-1');
      // The guest only obeys the HOST, so the stamp has to survive the relay.
      expect(msg.from).toBe('host');
    }
    host.close();
    guest.close();
  });

  // Rejoining mid-session (crashed tab, closed laptop) is routine on a long
  // recording. The recording-started broadcast went out before this socket
  // existed, so without room state the returning guest sits there unrecorded
  // and untold — the exact failure nobody notices until playback.
  it('tells a peer joining mid-recording that the room is recording', async () => {
    const slug = 'lat-join-aaa';
    await seedRoom(slug, 'tok-late-join');
    const host = await openWs(slug, `host_token__${slug}=tok-late-join`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(host);
    host.send(
      JSON.stringify({ type: 'recording-started', recordingId: 'r-late', kind: 'camera', filename: 'h.mp4' })
    );

    const late = await openWs(slug);
    late.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
    const msg = await waitForMessage(late);
    expect(msg.type).toBe('role-assigned');
    if (msg.type === 'role-assigned') expect(msg.recording).toBe(true);

    // ...and stops saying so once the host ends it.
    host.send(JSON.stringify({ type: 'recording-stop', recordingId: 'r-late' }));
    await waitForMessage(late); // the relayed recording-stop
    const after = await openWs(slug);
    after.send(JSON.stringify({ type: 'join', displayName: 'G2', userAgent: 'ua' }));
    const msg2 = await waitForMessage(after);
    if (msg2.type === 'role-assigned') expect(msg2.recording).toBe(false);

    host.close();
    late.close();
    after.close();
  });

  it('relays recording-stop to the other peer', async () => {
    const slug = 'rel-stop-aaa';
    await seedRoom(slug, 'tok-relay-stop');
    const host = await openWs(slug, `host_token__${slug}=tok-relay-stop`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(host);
    const guest = await openWs(slug);
    guest.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
    await waitForMessage(guest);
    await waitForMessage(host);

    const seen = waitForMessage(guest);
    host.send(JSON.stringify({ type: 'recording-stop', recordingId: 'r-1' }));
    const msg = await seen;
    expect(msg.type).toBe('recording-stop');
    if (msg.type === 'recording-stop') expect(msg.from).toBe('host');
    host.close();
    guest.close();
  });
});

describe('reusable rooms', () => {
  it('lets a room be rejoined after everyone has left', async () => {
    const slug = 'reu-sabl-aaa';
    await seedRoom(slug, 'tok-reuse-aaa');

    const first = await openWs(slug);
    first.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua' }));
    expect((await waitForMessage(first)).type).toBe('role-assigned');
    first.close();
    await new Promise((r) => setTimeout(r, 50));

    // Same link, later. A one-shot room would refuse this.
    const second = await openWs(slug);
    second.send(JSON.stringify({ type: 'join', displayName: 'A again', userAgent: 'ua' }));
    const msg = await waitForMessage(second);
    expect(msg.type).toBe('role-assigned');
    second.close();
  });

  it('keeps host role across a reconnect when the token is presented again', async () => {
    const slug = 'reh-ostt-aaa';
    await seedRoom(slug, 'tok-rehost-aaa');
    for (const attempt of [1, 2]) {
      const ws = await openWs(slug);
      ws.send(
        JSON.stringify({ type: 'join', displayName: `H${attempt}`, userAgent: 'ua', hostToken: 'tok-rehost-aaa' })
      );
      const msg = await waitForMessage(ws);
      if (msg.type === 'role-assigned') expect(msg.role).toBe('host');
      ws.close();
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  it('pushes the expiry out on join so a recurring show keeps one link', async () => {
    const slug = 'sli-ding-aaa';
    const soon = Date.now() + 60_000;
    await env.DB.prepare(
      'INSERT INTO rooms (slug, host_token, created_at, expires_at, consumed) VALUES (?, ?, ?, ?, 0)'
    )
      .bind(slug, 'tok-slide-aaa', Date.now(), soon)
      .run();

    const ws = await openWs(slug);
    ws.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua' }));
    await waitForMessage(ws);
    ws.close();
    await new Promise((r) => setTimeout(r, 100));

    const row = await env.DB.prepare('SELECT expires_at FROM rooms WHERE slug = ?').bind(slug).first<{ expires_at: number }>();
    expect(row!.expires_at).toBeGreaterThan(soon);
  });
});

describe('producer role', () => {
  it('assigns role=producer when the join asks for it', async () => {
    const slug = 'pro-duce-aaa';
    await seedRoom(slug, 'tok-prod-aaa');
    const ws = await openWs(slug);
    ws.send(JSON.stringify({ type: 'join', displayName: 'P', userAgent: 'ua', producer: true }));
    const msg = await waitForMessage(ws);
    if (msg.type === 'role-assigned') expect(msg.role).toBe('producer');
    ws.close();
  });

  // The point of the role: a producer runs the session without consuming one of
  // the four recorded seats.
  it('does not consume a recorded seat', async () => {
    const slug = 'pro-seat-aaa';
    await seedRoom(slug, 'tok-seat-aaa');
    const open: WebSocket[] = [];

    const prod = await openWs(slug);
    prod.send(JSON.stringify({ type: 'join', displayName: 'P', userAgent: 'ua', producer: true }));
    await waitForMessage(prod);
    open.push(prod);

    // All four recorded seats must still be available alongside the producer.
    for (let i = 0; i < 4; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `G${i}`, userAgent: 'ua' }));
      const msg = await waitForMessage(ws);
      expect(msg.type).toBe('role-assigned');
      if (msg.type === 'role-assigned') expect(msg.role).not.toBe('producer');
      open.push(ws);
    }
    open.forEach((w) => w.close());
  });

  it('a producer request wins over a host token — it is an explicit choice', async () => {
    await seedRoom('pro-host-aaa', 'tok-prodh-aa');
    const ws = await openWs('pro-host-aaa');
    ws.send(
      JSON.stringify({ type: 'join', displayName: 'P', userAgent: 'ua', producer: true, hostToken: 'tok-prodh-aa' })
    );
    const msg = await waitForMessage(ws);
    if (msg.type === 'role-assigned') expect(msg.role).toBe('producer');
    ws.close();
  });

  it('rejects a 3rd producer with 4001 while recorded seats are free', async () => {
    const slug = 'pro-capa-aaa';
    await seedRoom(slug, 'tok-capa-aaa');
    const open: WebSocket[] = [];

    // Host joins (recorded seats still free)
    const host = await openWs(slug, `host_token__${slug}=tok-capa-aaa`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(host);
    open.push(host);

    // Two producers join
    for (let i = 0; i < 2; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `P${i}`, userAgent: 'ua', producer: true }));
      const msg = await waitForMessage(ws);
      expect(msg.type).toBe('role-assigned');
      if (msg.type === 'role-assigned') expect(msg.role).toBe('producer');
      open.push(ws);
    }

    // 3rd producer must be closed with 4001
    const p3 = await openWs(slug);
    p3.send(JSON.stringify({ type: 'join', displayName: 'P3', userAgent: 'ua', producer: true }));
    const closePromise = waitForClose(p3);
    const result = await Promise.race([
      waitForMessage(p3).then((m) => ({ kind: 'msg' as const, msg: m })),
      closePromise.then((c) => ({ kind: 'close' as const, close: c })),
    ]);
    expect(result.kind).toBe('close');
    if (result.kind === 'close') expect(result.close.code).toBe(4001);

    open.forEach((w) => w.close());
    p3.close();
  });

  it('admits 4 recorded peers and 2 producers together', async () => {
    const slug = 'pro-maxa-aaa';
    await seedRoom(slug, 'tok-maxa-aaa');
    const open: WebSocket[] = [];

    for (let i = 0; i < 4; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `G${i}`, userAgent: 'ua' }));
      const msg = await waitForMessage(ws);
      expect(msg.type).toBe('role-assigned');
      if (msg.type === 'role-assigned') expect(msg.role).not.toBe('producer');
      open.push(ws);
    }

    for (let i = 0; i < 2; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `P${i}`, userAgent: 'ua', producer: true }));
      const msg = await waitForMessage(ws);
      expect(msg.type).toBe('role-assigned');
      if (msg.type === 'role-assigned') expect(msg.role).toBe('producer');
      open.push(ws);
    }

    expect(open).toHaveLength(6);
    open.forEach((w) => w.close());
  });

  it('unjoined pending sockets do not consume recorded seats', async () => {
    const slug = 'pro-unjo-aaa';
    await seedRoom(slug, 'tok-unjo-aaa');
    const open: WebSocket[] = [];

    // 3 recorded peers join
    for (let i = 0; i < 3; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `G${i}`, userAgent: 'ua' }));
      const msg = await waitForMessage(ws);
      expect(msg.type).toBe('role-assigned');
      open.push(ws);
    }

    // 3 pending sockets connect without sending join (total sockets in DO = 6)
    const pendingSockets: WebSocket[] = [];
    for (let i = 0; i < 3; i++) {
      const pending = await openWs(slug);
      pendingSockets.push(pending);
    }

    // 4th recorded peer joins successfully
    const g4 = await openWs(slug);
    g4.send(JSON.stringify({ type: 'join', displayName: 'G3', userAgent: 'ua' }));
    const msg = await waitForMessage(g4);
    expect(msg.type).toBe('role-assigned');
    if (msg.type === 'role-assigned') expect(msg.role).not.toBe('producer');
    open.push(g4);

    open.forEach((w) => w.close());
    pendingSockets.forEach((w) => w.close());
  });
});

describe('companion mode', () => {
  it('a companion join does not use a recorded seat', async () => {
    const slug = 'cmp-seat-aaa';
    await seedRoom(slug, 'tok-cmp-seat');
    const open: WebSocket[] = [];

    const comp = await openWs(slug);
    comp.send(JSON.stringify({ type: 'join', displayName: 'C', userAgent: 'ua', companion: true }));
    const compMsg = await waitForMessage(comp);
    expect(compMsg.type).toBe('role-assigned');
    open.push(comp);

    // All four recorded seats must still be available alongside the companion.
    for (let i = 0; i < 4; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `G${i}`, userAgent: 'ua' }));
      const msg = await waitForMessage(ws);
      expect(msg.type).toBe('role-assigned');
      open.push(ws);
    }
    open.forEach((w) => w.close());
  });

  it('4 recorded + 2 companions/producers fit', async () => {
    const slug = 'cmp-maxa-aaa';
    await seedRoom(slug, 'tok-cmp-max');
    const open: WebSocket[] = [];

    // 4 recorded peers
    for (let i = 0; i < 4; i++) {
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: `G${i}`, userAgent: 'ua' }));
      const msg = await waitForMessage(ws);
      expect(msg.type).toBe('role-assigned');
      open.push(ws);
    }

    // 1 producer
    const prod = await openWs(slug);
    prod.send(JSON.stringify({ type: 'join', displayName: 'P0', userAgent: 'ua', producer: true }));
    const pMsg = await waitForMessage(prod);
    expect(pMsg.type).toBe('role-assigned');
    open.push(prod);

    // 1 companion
    const comp = await openWs(slug);
    comp.send(JSON.stringify({ type: 'join', displayName: 'C0', userAgent: 'ua', companion: true }));
    const cMsg = await waitForMessage(comp);
    expect(cMsg.type).toBe('role-assigned');
    open.push(comp);

    expect(open).toHaveLength(6);
    open.forEach((w) => w.close());
  });

  it('a third unrecorded is refused with 4001', async () => {
    const slug = 'cmp-capa-aaa';
    await seedRoom(slug, 'tok-cmp-capa');
    const open: WebSocket[] = [];

    // 1 producer + 1 companion = 2 unrecorded
    const prod = await openWs(slug);
    prod.send(JSON.stringify({ type: 'join', displayName: 'P', userAgent: 'ua', producer: true }));
    await waitForMessage(prod);
    open.push(prod);

    const comp = await openWs(slug);
    comp.send(JSON.stringify({ type: 'join', displayName: 'C', userAgent: 'ua', companion: true }));
    await waitForMessage(comp);
    open.push(comp);

    // 3rd unrecorded (companion) must be closed with 4001
    const comp2 = await openWs(slug);
    comp2.send(JSON.stringify({ type: 'join', displayName: 'C2', userAgent: 'ua', companion: true }));
    const closePromise = waitForClose(comp2);
    const result = await Promise.race([
      waitForMessage(comp2).then((m) => ({ kind: 'msg' as const, msg: m })),
      closePromise.then((c) => ({ kind: 'close' as const, close: c })),
    ]);
    expect(result.kind).toBe('close');
    if (result.kind === 'close') expect(result.close.code).toBe(4001);

    open.forEach((w) => w.close());
    comp2.close();
  });

  it('the flag is echoed in peer info', async () => {
    const slug = 'cmp-echo-aaa';
    await seedRoom(slug, 'tok-cmp-echo');
    const a = await openWs(slug);
    a.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua', companion: true }));
    const aRoleAssigned = await waitForMessage(a);
    expect(aRoleAssigned.type).toBe('role-assigned');

    const b = await openWs(slug);
    b.send(JSON.stringify({ type: 'join', displayName: 'B', userAgent: 'ua' }));
    const bRoleAssigned = await waitForMessage(b);
    expect(bRoleAssigned.type).toBe('role-assigned');
    if (bRoleAssigned.type === 'role-assigned') {
      const aInfo = bRoleAssigned.peers.find((p) => p.displayName === 'A');
      expect(aInfo?.companion).toBe(true);
    }

    const aPeerJoined = await waitForMessage(a);
    expect(aPeerJoined.type).toBe('peer-joined');

    const c = await openWs(slug);
    const aHearsCPromise = waitForMessage(a);
    const bHearsCPromise = waitForMessage(b);
    const cRoleAssignedPromise = waitForMessage(c);
    c.send(JSON.stringify({ type: 'join', displayName: 'C', userAgent: 'ua', companion: true }));

    const [aHearsC, bHearsC, cRoleAssigned] = await Promise.all([
      aHearsCPromise,
      bHearsCPromise,
      cRoleAssignedPromise,
    ]);

    expect(aHearsC.type).toBe('peer-joined');
    if (aHearsC.type === 'peer-joined') {
      expect(aHearsC.displayName).toBe('C');
      expect((aHearsC as unknown as { companion?: boolean }).companion).toBe(true);
    }

    expect(bHearsC.type).toBe('peer-joined');
    if (bHearsC.type === 'peer-joined') {
      expect(bHearsC.displayName).toBe('C');
      expect((bHearsC as unknown as { companion?: boolean }).companion).toBe(true);
    }

    expect(cRoleAssigned.type).toBe('role-assigned');
    if (cRoleAssigned.type === 'role-assigned') {
      const aInfo = cRoleAssigned.peers.find((p) => p.displayName === 'A');
      expect(aInfo?.companion).toBe(true);
      const bInfo = cRoleAssigned.peers.find((p) => p.displayName === 'B');
      expect(bInfo?.companion).toBeFalsy();
    }

    a.close();
    b.close();
    c.close();
  });
});

describe('Room DO — hardening', () => {
  // Every distinct name instantiates a Durable Object. Without validation,
  // varying the URL spins up unbounded DOs — each billable, and DO count is a
  // free-tier limit.
  it('rejects a malformed slug before instantiating a Durable Object', async () => {
    for (const bad of ['UPPERCASE', 'no_dashes', '-abc', '../etc', '%00']) {
      const res = await SELF.fetch(`https://test/ws/r/${encodeURIComponent(bad)}`, {
        headers: { Upgrade: 'websocket' },
      });
      expect(res.status, bad).toBe(400);
    }
  });

  it('rejects an arbitrary long name', async () => {
    const res = await SELF.fetch(`https://test/ws/r/${'a'.repeat(200)}`, {
      headers: { Upgrade: 'websocket' },
    });
    expect(res.status).toBe(400);
  });

  // A host whose tab crashes mid-recording must not leave the room telling
  // every future joiner to start capturing into a host that isn't there.
  it('clears the recording flag when the host disconnects', async () => {
    const slug = 'hos-tgon-eaa';
    await seedRoom(slug, 'tok-host-gone');
    const host = await openWs(slug, `host_token__${slug}=tok-host-gone`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(host);
    const guest = await openWs(slug);
    guest.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
    await waitForMessage(guest);
    await waitForMessage(host);

    host.send(
      JSON.stringify({ type: 'recording-started', recordingId: 'r-gone', kind: 'camera', filename: 'h.mp4' })
    );
    await waitForMessage(guest); // the relay
    host.close();
    await waitForMessage(guest); // peer-left

    const late = await openWs(slug);
    late.send(JSON.stringify({ type: 'join', displayName: 'L', userAgent: 'ua' }));
    const msg = await waitForMessage(late);
    if (msg.type === 'role-assigned') expect(msg.recording).toBe(false);

    guest.close();
    late.close();
  });
});

describe('Room DO — recording-completed is ignored', () => {
  it('changes nothing, whoever sends recording-completed', async () => {
    // A recording that belongs to somebody else's session.
    await seedRoom('vic-timr-oma', 'tok-victim');
    await env.DB.prepare(
      'INSERT INTO sessions (id, room_slug, started_at) VALUES (?, ?, ?)'
    ).bind('victim-session', 'vic-timr-oma', Date.now()).run();
    await env.DB.prepare(
      'INSERT INTO participants (id, session_id, role, display_name, joined_at) VALUES (?, ?, ?, ?, ?)'
    ).bind('victim-participant', 'victim-session', 'host', 'V', Date.now()).run();
    await env.DB.prepare(
      `INSERT INTO recordings (id, session_id, participant_id, kind, filename,
        total_bytes, last_offset, sha256, status, started_at, finalized_at)
       VALUES (?, ?, ?, 'camera', 'host_v.mp4', 999, 0, 'REALHASH', 'recording', 1, NULL)`
    ).bind('victim-recording', 'victim-session', 'victim-participant').run();

    // An unrelated room.
    const slug = 'atk-acke-aaa';
    await seedRoom(slug, 'tok-attacker');
    const ws = await openWs(slug);
    ws.send(JSON.stringify({ type: 'join', displayName: 'A', userAgent: 'ua' }));
    await waitForMessage(ws);

    ws.send(
      JSON.stringify({
        type: 'recording-completed',
        recordingId: 'victim-recording',
        lastIdx: 0,
        totalBytes: 1,
        sha256: 'FORGED',
      })
    );
    await new Promise((r) => setTimeout(r, 300));

    const row = await env.DB.prepare('SELECT sha256, status, total_bytes FROM recordings WHERE id = ?')
      .bind('victim-recording')
      .first<{ sha256: string; status: string; total_bytes: number }>();
    expect(row?.sha256).toBe('REALHASH');
    expect(row?.status).toBe('recording');
    expect(row?.total_bytes).toBe(999);
    ws.close();
  });

  it('leaves the row recording when the host sends recording-completed', async () => {
    const slug = 'own-eron-aaa';
    await seedRoom(slug, 'tok-owner');
    const ws = await openWs(slug, `host_token__${slug}=tok-owner`);
    ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(ws);

    const recId = 'owned-recording';
    ws.send(JSON.stringify({ type: 'recording-started', recordingId: recId, kind: 'camera', filename: 'h.mp4' }));
    let row: { status: string; finalized_at: number | null } | null = null;
    for (let i = 0; i < 20 && !row; i++) {
      row = await env.DB.prepare('SELECT status, finalized_at FROM recordings WHERE id = ?').bind(recId).first();
      if (!row) await new Promise((r) => setTimeout(r, 25));
    }
    expect(row?.status).toBe('recording');

    ws.send(JSON.stringify({ type: 'recording-completed', recordingId: recId, lastIdx: 1, totalBytes: 42, sha256: 'MINE' }));
    await new Promise((r) => setTimeout(r, 150));

    const finalRow = await env.DB.prepare('SELECT status, finalized_at FROM recordings WHERE id = ?')
      .bind(recId)
      .first<{ status: string; finalized_at: number | null }>();
    expect(finalRow?.status).toBe('recording');
    expect(finalRow?.finalized_at).toBeNull();

    const guestWs = await openWs(slug);
    guestWs.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
    await waitForMessage(guestWs);

    guestWs.send(JSON.stringify({ type: 'recording-completed', recordingId: recId, lastIdx: 1, totalBytes: 99, sha256: 'GUEST' }));
    await new Promise((r) => setTimeout(r, 150));

    const afterGuest = await env.DB.prepare('SELECT status, finalized_at FROM recordings WHERE id = ?')
      .bind(recId)
      .first<{ status: string; finalized_at: number | null }>();
    expect(afterGuest?.status).toBe('recording');
    expect(afterGuest?.finalized_at).toBeNull();

    guestWs.close();
    ws.close();
  });
});

describe('Room DO — hibernation wake', () => {
  // The DO can be evicted from memory between messages under the Hibernation
  // API, so nothing a peer needs may live only in private instance fields on
  // the one JS object that happened to handle earlier messages — it has to be
  // in DO storage (room/session/nextOrdinal) or WebSocket attachments
  // (per-peer role/joined/peerId/ordinal). Simulate a wake by constructing a
  // SECOND `Room` over the SAME `DurableObjectState` — exactly what the
  // runtime does when it re-instantiates an evicted actor — and driving the
  // whole third-peer join through THAT instance's own methods directly
  // (bypassing normal WS dispatch, which would route to the still-resident
  // first instance and prove nothing about storage/attachment persistence).
  it('a freshly constructed Room answers a late join with recording state and peer roles from storage/attachments alone', async () => {
    const slug = 'hib-erna-tea';
    const hostToken = 'tok-hibernate-a';
    await seedRoom(slug, hostToken);

    const host = await openWs(slug, `host_token__${slug}=${hostToken}`);
    host.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(host); // role-assigned

    const guest = await openWs(slug);
    guest.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
    await waitForMessage(guest); // role-assigned
    await waitForMessage(host); // peer-joined

    host.send(
      JSON.stringify({ type: 'recording-started', recordingId: 'r-hib', kind: 'camera', filename: 'h.mp4' })
    );
    await waitForMessage(guest); // the relayed recording-started

    const id = env.ROOM_DO.idFromName(slug);
    const stub = env.ROOM_DO.get(id);

    const storedSession = await runInDurableObject(stub, async (_instance, state) =>
      state.storage.get<{ sessionId: string | null; recording: boolean; recordingCount?: number }>('session')
    );
    expect(storedSession?.recordingCount).toBe(1);

    const late = await runInDurableObject(stub, async (_instance, state) => {
      const fresh = new Room(state, env);
      // Let the constructor's blockConcurrencyWhile finish loading
      // room/session/nextOrdinal from storage before using `fresh`.
      await new Promise((r) => setTimeout(r, 50));

      const beforeSockets = new Set(state.getWebSockets());
      const req = new Request(`https://test/ws/r/${slug}`, {
        headers: { Upgrade: 'websocket' },
      });
      const res = await fresh.fetch(req);
      const clientWs = res.webSocket!;
      clientWs.accept();
      const serverWs = state.getWebSockets().find((s) => !beforeSockets.has(s));
      if (!serverWs) throw new Error('expected a newly accepted socket');

      const reply = new Promise<ServerMessage & { type: 'role-assigned' }>((resolve, reject) => {
        clientWs.addEventListener('message', (e: MessageEvent) => {
          try {
            const msg = JSON.parse(e.data as string) as ServerMessage;
            if (msg.type === 'role-assigned') resolve(msg as ServerMessage & { type: 'role-assigned' });
          } catch (err) {
            reject(err);
          }
        });
      });
      // Call the fresh instance's own handler directly rather than sending
      // over the wire: real WS dispatch would be routed by the runtime to
      // whichever instance it currently considers resident (the original,
      // still-warm one), which would trivially pass this test regardless of
      // whether hibernation persistence actually works.
      await fresh.webSocketMessage(
        serverWs,
        JSON.stringify({ type: 'join', displayName: 'Late', userAgent: 'ua' })
      );
      return reply;
    });

    expect(late.recording, 'recording flag must survive from DO storage, not an instance field').toBe(true);
    expect(late.peers).toHaveLength(2);
    expect(late.peers.map((p) => p.role).sort()).toEqual(['guest', 'host']);

    const capRecId = 'r-hib-capped';
    await runInDurableObject(stub, async (_instance, state) => {
      const sess = (await state.storage.get<{ sessionId: string | null; recording: boolean; recordingCount?: number }>('session'))!;
      await state.storage.put('session', { ...sess, recordingCount: 256 });
      const freshAtCap = new Room(state, env);
      await new Promise((r) => setTimeout(r, 50));
      const hostWs = state.getWebSockets().find((s) => {
        const att = s.deserializeAttachment() as { role?: string };
        return att?.role === 'host';
      })!;
      await freshAtCap.webSocketMessage(
        hostWs,
        JSON.stringify({ type: 'recording-started', recordingId: capRecId, kind: 'camera', filename: 'h-cap.mp4' })
      );
    });
    await new Promise((r) => setTimeout(r, 150));
    const cappedRow = await env.DB.prepare('SELECT id FROM recordings WHERE id = ?').bind(capRecId).first();
    expect(cappedRow).toBeNull();

    host.close();
    guest.close();
  });
});

describe('Room DO — mid-call expiry (alarm)', () => {
  // join arms an alarm for the room's (freshly extended) expires_at. If
  // nobody rejoins before that time, the room must close itself instead of
  // running on forever — connect-time expiry checks alone never fire again
  // once a call is already underway.
  it('closes open sockets with 4003 when the room has expired by the time the alarm fires', async () => {
    const slug = 'alm-expi-red';
    const hostToken = 'tok-alarm-expired';
    await seedRoom(slug, hostToken);

    const ws = await openWs(slug, `host_token__${slug}=${hostToken}`);
    const closed = waitForClose(ws);
    ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(ws); // role-assigned; join armed the alarm

    // Simulate the room having since expired: push expires_at into the past,
    // exactly like a room nobody rejoined before its TTL lapsed.
    await env.DB.prepare('UPDATE rooms SET expires_at = ? WHERE slug = ?')
      .bind(Date.now() - 1000, slug)
      .run();

    const id = env.ROOM_DO.idFromName(slug);
    const stub = env.ROOM_DO.get(id);
    const ran = await runDurableObjectAlarm(stub);
    expect(ran, 'join must have scheduled an alarm for the alarm to run').toBe(true);

    const { code, reason } = await closed;
    expect(code).toBe(4003);
    expect(reason).toBe('expired_slug');

    const session = await env.DB.prepare('SELECT ended_at, end_reason FROM sessions WHERE room_slug = ?')
      .bind(slug)
      .first<{ ended_at: number | null; end_reason: string | null }>();
    expect(session?.end_reason).toBe('expired');
    expect(session?.ended_at).not.toBeNull();
  });

  it('re-arms instead of closing when expires_at is still in the future (a later join extended it)', async () => {
    const slug = 'alm-futu-rea';
    const hostToken = 'tok-alarm-future';
    await seedRoom(slug, hostToken);

    const ws = await openWs(slug, `host_token__${slug}=${hostToken}`);
    ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    await waitForMessage(ws); // role-assigned; join pushed expires_at (and the alarm) into the future

    const id = env.ROOM_DO.idFromName(slug);
    const stub = env.ROOM_DO.get(id);
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    // Nothing closes...
    const raced = await Promise.race([
      waitForClose(ws).then(() => 'closed' as const),
      new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 200)),
    ]);
    expect(raced).toBe('timeout');

    // ...and a fresh alarm is armed for the (still future) expiry.
    const alarmAt = await runInDurableObject(stub, async (_instance, state) => state.storage.getAlarm());
    expect(alarmAt).not.toBeNull();
    expect(alarmAt!).toBeGreaterThan(Date.now());

    ws.close();
  });
});

describe('WS Origin check', () => {
  const upgrade = (slug: string, origin?: string) =>
    SELF.fetch(`https://test/ws/r/${slug}`, {
      headers: { Upgrade: 'websocket', ...(origin ? { Origin: origin } : {}) },
    });

  it('refuses a handshake from a foreign Origin with 403', async () => {
    await seedRoom('ori-gine-vil', 'tok-origin-evil');
    const res = await upgrade('ori-gine-vil', 'https://evil.example');
    expect(res.status).toBe(403);
    expect(res.webSocket).toBeNull();
  });

  it('upgrades a handshake from the configured PAGES_ORIGIN', async () => {
    await seedRoom('ori-ginp-age', 'tok-origin-page');
    const res = await upgrade('ori-ginp-age', env.PAGES_ORIGIN);
    expect(res.status).toBe(101);
    res.webSocket!.accept();
    res.webSocket!.close();
  });

  it('upgrades a handshake with no Origin (non-browser tooling)', async () => {
    await seedRoom('ori-ginn-one', 'tok-origin-none');
    const res = await upgrade('ori-ginn-one');
    expect(res.status).toBe(101);
    res.webSocket!.accept();
    res.webSocket!.close();
  });
});

// A socket is in the room only between a `join` that passed the caps and its
// close. These drive the sockets that are NOT: connected but never joined,
// refused at the cap, or already replaced — each of which keeps a working
// socket for as long as its client declines to finish the closing handshake.
describe('Room DO — only a joined socket is in the room', () => {
  // Everything a socket is sent, so a test can assert on what it did NOT get.
  function collect(ws: WebSocket): ServerMessage[] {
    const heard: ServerMessage[] = [];
    ws.addEventListener('message', (e) => heard.push(JSON.parse(e.data as string) as ServerMessage));
    return heard;
  }

  function ofType<T extends ServerMessage['type']>(heard: ServerMessage[], type: T) {
    return heard.filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
  }

  async function enter(
    slug: string,
    displayName: string,
    extra: Record<string, unknown> = {},
    cookie?: string,
    search?: string
  ) {
    const ws = await openWs(slug, cookie, search);
    const heard = collect(ws);
    const assigned = waitForRoleAssigned(ws);
    ws.send(JSON.stringify({ type: 'join', displayName, userAgent: 'ua', ...extra }));
    return { ws, heard, me: await assigned };
  }

  const settle = () => new Promise((r) => setTimeout(r, 150));

  async function until(cond: () => boolean | Promise<boolean>): Promise<void> {
    for (let i = 0; i < 80 && !(await cond()); i++) await new Promise((r) => setTimeout(r, 25));
  }

  const sessionOf = (slug: string) =>
    env.DB.prepare('SELECT id, ended_at FROM sessions WHERE room_slug = ? ORDER BY started_at DESC')
      .bind(slug)
      .first<{ id: string; ended_at: number | null }>();

  const started = (recordingId: string, over: Record<string, unknown> = {}) =>
    JSON.stringify({ type: 'recording-started', recordingId, kind: 'camera', filename: `guest_${recordingId}.mp4`, ...over });

  async function whileRefused<T>(
    table: 'sessions' | 'participants' | 'rooms',
    slug: string,
    run: () => Promise<T>
  ): Promise<T> {
    const write = {
      sessions: `INSERT ON sessions WHEN NEW.room_slug = '${slug}'`,
      participants: `INSERT ON participants WHEN NEW.session_id IN (SELECT id FROM sessions WHERE room_slug = '${slug}')`,
      rooms: `UPDATE OF consumed ON rooms WHEN NEW.slug = '${slug}'`,
    }[table];
    await env.DB.prepare(
      `CREATE TRIGGER refuse_row BEFORE ${write} BEGIN SELECT RAISE(ABORT, 'refused'); END`
    ).run();
    try {
      return await run();
    } finally {
      await env.DB.prepare('DROP TRIGGER refuse_row').run();
    }
  }

  type Seat = { role: string; joined: boolean; left?: boolean };

  type StoredSession = {
    sessionId: string | null;
    recording: boolean;
    locked: boolean;
    admitted: string[];
    removed: string[];
    notRecorded?: string[];
    take?: { id: string; ended: boolean };
  };

  type SlowSocket = {
    heard: ServerMessage[];
    codes: number[];
    say: (message: Record<string, unknown>) => Promise<void>;
    join: (extra?: Record<string, unknown>) => Promise<void>;
    drop: () => Promise<void>;
  };
  type SlowRoom = {
    open: (cookie?: string, search?: string) => Promise<SlowSocket>;
    release: () => void;
    begun: (sql: string) => number;
    done: (sql: string) => number;
    stored: () => Promise<StoredSession | undefined>;
  };

  /** Over the wire, a message that makes the Room throw would end the test run. */
  const handle = (slug: string, which: (p: Seat) => boolean, message: string) =>
    runInDurableObject(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)), (instance, state) =>
      (instance as Room)
        .webSocketMessage(
          state.getWebSockets().find((ws) => {
            const p = ws.deserializeAttachment() as Seat;
            return !p.left && which(p);
          })!,
          message
        )
        .then(
          () => null,
          (e: Error) => e.message
        )
    );

  async function enterDirectly(slug: string, displayName: string, extra: Record<string, unknown> = {}) {
    const ws = await openWs(slug);
    const heard = collect(ws);
    const threw = await handle(slug, (p) => !p.joined, JSON.stringify({ type: 'join', displayName, userAgent: 'ua', ...extra }));
    await settle();
    expect({ threw, seated: ofType(heard, 'role-assigned').length }).toEqual({ threw: null, seated: 1 });
    return { ws, heard, me: ofType(heard, 'role-assigned')[0]! };
  }

  /**
   * A second Room over the same state, whose database holds back every write
   * that begins with `held` until `release`. The resident Room has its own
   * `recording` and `sessionId`, so every socket of such a test goes through this one.
   */
  function withSlowWrites<T>(slug: string, held: string, run: (slow: SlowRoom) => Promise<T>): Promise<T> {
    return runInDurableObject(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)), async (_instance, state) => {
      let release = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      const begun: string[] = [];
      const done: string[] = [];
      const DB = {
        prepare: (sql: string) => ({
          bind: (...values: unknown[]) => {
            const statement = env.DB.prepare(sql).bind(...values);
            return {
              first: () => statement.first(),
              run: async () => {
                begun.push(sql);
                if (sql.startsWith(held)) await gate;
                const result = await statement.run();
                done.push(sql);
                return result;
              },
            };
          },
        }),
      };
      const room = new Room(state, { ...env, DB } as unknown as typeof env);
      await new Promise((r) => setTimeout(r, 50));

      const open = async (cookie?: string, search = '') => {
        const before = new Set(state.getWebSockets());
        const res = await room.fetch(
          new Request(`https://test/ws/r/${slug}${search}`, {
            headers: { Upgrade: 'websocket', ...(cookie ? { Cookie: cookie } : {}) },
          })
        );
        const client = res.webSocket!;
        client.accept();
        const heard = collect(client as unknown as WebSocket);
        const codes: number[] = [];
        client.addEventListener('close', (e) => codes.push(e.code));
        const server = state.getWebSockets().find((ws) => !before.has(ws))!;
        return {
          heard,
          codes,
          say: (message: Record<string, unknown>) => room.webSocketMessage(server, JSON.stringify(message)),
          join: (extra: Record<string, unknown> = {}) =>
            room.webSocketMessage(server, JSON.stringify({ type: 'join', displayName: 'X', userAgent: 'ua', ...extra })),
          drop: () => room.webSocketClose(server, 1006, '', false),
        };
      };
      const count = (list: string[], sql: string) => list.filter((x) => x.startsWith(sql)).length;
      return run({
        open,
        release,
        begun: (sql) => count(begun, sql),
        done: (sql) => count(done, sql),
        stored: () => state.storage.get<StoredSession>('session'),
      });
    });
  }

  it('delivers nothing to a socket that never sent join', async () => {
    const slug = 'unj-hear-aaa';
    await seedRoom(slug, 'tok-unj-hear');
    const lurker = await openWs(slug);
    const overheard = collect(lurker);

    const host = await enter(slug, 'H', { hostToken: 'tok-unj-hear' });
    const guest = await enter(slug, 'G');
    host.ws.send(JSON.stringify({ type: 'chat', text: 'private', ts: 1 }));
    host.ws.send(JSON.stringify({ type: 'presence', micOn: true, camOn: true, screenSharing: false }));
    host.ws.send(JSON.stringify({ type: 'marker', label: 'm' }));
    host.ws.send(started('r-unj-hear'));
    host.ws.send(JSON.stringify({ type: 'recording-stop', recordingId: 'r-unj-hear' }));
    await until(() => ofType(guest.heard, 'recording-stop').length > 0);
    guest.ws.close();
    await until(() => ofType(host.heard, 'peer-left').length > 0);

    // The guest, who did join, got all of it — so this is not just a quiet room.
    expect(guest.heard.map((m) => m.type)).toEqual([
      'role-assigned',
      'chat',
      'presence',
      'marker',
      'recording-started',
      'recording-stop',
    ]);
    expect(overheard).toEqual([]);
    host.ws.close();
    lurker.close();
  });

  it('relays nothing sent by a socket that never sent join', async () => {
    const slug = 'unj-send-aaa';
    await seedRoom(slug, 'tok-unj-send');
    const a = await enter(slug, 'A');
    const b = await enter(slug, 'B');
    const lurker = await openWs(slug);
    for (const msg of [
      { type: 'chat', text: 'from nobody', ts: 1 },
      { type: 'presence', micOn: false, camOn: false, screenSharing: true },
      { type: 'marker', label: 'm' },
      { type: 'recording-capability', mp4: true, wav: true },
      { type: 'webrtc-offer', sdp: 'v=0' },
      { type: 'recording-started', recordingId: 'r-unj-send', kind: 'camera', filename: 'x.mp4' },
      { type: 'recording-stop', recordingId: 'r-unj-send' },
      { type: 'leave', reason: 'user-exit' },
    ]) {
      lurker.send(JSON.stringify(msg));
    }
    await settle();
    b.ws.send(JSON.stringify({ type: 'chat', text: 'sentinel', ts: 2 }));
    await until(() => ofType(a.heard, 'chat').some((m) => m.text === 'sentinel'));

    expect(a.heard.map((m) => m.type)).toEqual(['role-assigned', 'peer-joined', 'chat']);
    expect(b.heard.map((m) => m.type)).toEqual(['role-assigned']);
    a.ws.close();
    b.ws.close();
    lurker.close();
  });

  // The cookie path makes a socket role=host at connect, before any join.
  it('does not let an un-joined socket holding the host cookie mark the room as recording', async () => {
    const slug = 'unj-cook-aaa';
    await seedRoom(slug, 'tok-unj-cook');
    const lurker = await openWs(slug, `host_token__${slug}=tok-unj-cook`);
    lurker.send(started('r-unj-cook'));
    await settle();
    const late = await enter(slug, 'L');
    expect(late.me.recording).toBe(false);
    late.ws.close();
    lurker.close();
  });

  it('counts only joined sockets in role-assigned.peerCount', async () => {
    const slug = 'unj-coun-taa';
    await seedRoom(slug, 'tok-unj-count');
    const idle = [await openWs(slug), await openWs(slug)];
    const a = await enter(slug, 'A');
    expect(a.me.peerCount).toBe(1);
    const b = await enter(slug, 'B');
    expect(b.me.peerCount).toBe(2);
    expect(b.me.peers).toHaveLength(1);
    [a.ws, b.ws, ...idle].forEach((w) => w.close());
  });

  it('keeps a socket refused at the cap outside the room', async () => {
    const slug = 'cap-outs-ide';
    await seedRoom(slug, 'tok-cap-outside');
    const seated: Array<Awaited<ReturnType<typeof enter>>> = [];
    for (let i = 0; i < 4; i++) seated.push(await enter(slug, `P${i}`));

    const fifth = await openWs(slug);
    const refused = waitForClose(fifth);
    fifth.send(JSON.stringify({ type: 'join', displayName: 'X', userAgent: 'ua' }));
    expect((await refused).code).toBe(4001);
    // Refused, but its client has not closed its own end yet.
    fifth.send(JSON.stringify({ type: 'chat', text: 'from outside', ts: 1 }));
    await settle();
    fifth.close();
    await settle();
    seated[1]!.ws.send(JSON.stringify({ type: 'chat', text: 'sentinel', ts: 2 }));
    await until(() => ofType(seated[0]!.heard, 'chat').some((m) => m.text === 'sentinel'));

    expect(ofType(seated[0]!.heard, 'chat').map((m) => m.text)).toEqual(['sentinel']);
    // Nobody was told it joined, so nobody is told it left.
    expect(ofType(seated[0]!.heard, 'peer-left')).toEqual([]);
    seated.forEach((s) => s.ws.close());
  });

  it('ignores everything a replaced host sends after it was replaced', async () => {
    const slug = 'rep-ghos-taa';
    const hostToken = 'tok-rep-ghost';
    await seedRoom(slug, hostToken);
    const old = await enter(slug, 'Old', { hostToken });
    const guest = await enter(slug, 'G');
    const replaced = waitForClose(old.ws);
    const next = await enter(slug, 'New', { hostToken });
    expect((await replaced).code).toBe(4006);

    old.ws.send(JSON.stringify({ type: 'chat', text: 'ghost', ts: 1 }));
    old.ws.send(started('r-rep-ghost'));
    await settle();
    next.ws.send(JSON.stringify({ type: 'chat', text: 'sentinel', ts: 2 }));
    await until(() => ofType(guest.heard, 'chat').some((m) => m.text === 'sentinel'));

    expect(ofType(guest.heard, 'chat').map((m) => m.text)).toEqual(['sentinel']);
    expect(ofType(guest.heard, 'recording-started')).toEqual([]);
    const late = await enter(slug, 'L');
    expect(late.me.recording).toBe(false);
    [old.ws, guest.ws, next.ws, late.ws].forEach((w) => w.close());
  });

  it('treats a second join on a joined socket as a no-op', async () => {
    const slug = 'rej-oinn-oop';
    await seedRoom(slug, 'tok-rejoin-noop');
    const a = await enter(slug, 'A');
    const b = await enter(slug, 'B');
    b.ws.send(JSON.stringify({ type: 'join', displayName: 'Someone else', userAgent: 'ua2', producer: true }));
    b.ws.send(JSON.stringify({ type: 'join', displayName: 'Someone else', userAgent: 'ua2', hostToken: 'tok-rejoin-noop' }));
    await settle();
    b.ws.send(JSON.stringify({ type: 'chat', text: 'sentinel', ts: 1 }));
    await until(() => ofType(a.heard, 'chat').length > 0);

    expect(ofType(a.heard, 'peer-joined')).toHaveLength(1);
    expect(ofType(b.heard, 'role-assigned')).toHaveLength(1);
    // Neither the name nor the role moved.
    expect(ofType(a.heard, 'chat')[0]).toMatchObject({ from: 'guest', fromName: 'B' });
    const session = await sessionOf(slug);
    const rows = await env.DB.prepare('SELECT COUNT(*) AS n FROM participants WHERE session_id = ?')
      .bind(session!.id)
      .first<{ n: number }>();
    expect(rows?.n).toBe(2);
    a.ws.close();
    b.ws.close();
  });

  it('persists a recordings row only for a bounded id and filename and a known kind', async () => {
    const slug = 'rec-vali-daa';
    await seedRoom(slug, 'tok-rec-valid');
    const host = await enter(slug, 'H', { hostToken: 'tok-rec-valid' });
    const guest = await enter(slug, 'G');
    const producer = await enter(slug, 'P', { producer: true });
    const hostRec = crypto.randomUUID();
    const guestRec = crypto.randomUUID();
    const prodRec = crypto.randomUUID();

    host.ws.send(started(crypto.randomUUID(), { filename: 'f'.repeat(3000) }));
    host.ws.send(started('i'.repeat(3000)));
    host.ws.send(started('', { filename: 'host_empty_id.mp4' }));
    host.ws.send(started(crypto.randomUUID(), { filename: '' }));
    host.ws.send(started(crypto.randomUUID(), { kind: 'audio' }));
    host.ws.send(started(crypto.randomUUID(), { kind: undefined }));
    host.ws.send(started(crypto.randomUUID(), { filename: { nested: true } }));
    host.ws.send(started(hostRec, { filename: `host_${hostRec}.mp4` }));

    guest.ws.send(started(guestRec));
    producer.ws.send(started(prodRec));

    const session = await sessionOf(slug);
    const rows = () =>
      env.DB.prepare(
        `SELECT r.id, r.kind, r.filename, p.role FROM recordings r
           JOIN participants p ON p.id = r.participant_id WHERE r.session_id = ?`
      )
        .bind(session!.id)
        .all<{ id: string; kind: string; filename: string; role: string }>();

    await until(async () => (await rows()).results.some((r) => r.id === hostRec));
    await settle();

    const written = (await rows()).results;
    expect(written.map((r) => r.id)).toEqual([hostRec]);
    expect(written.find((r) => r.id === hostRec)).toMatchObject({
      kind: 'camera',
      filename: `host_${hostRec}.mp4`,
      role: 'host',
    });

    const hostRelayed = ofType(guest.heard, 'recording-started').filter((m) => m.from === 'host');
    expect(hostRelayed).toHaveLength(8);

    const guestRelayed = ofType(host.heard, 'recording-started').find((m) => m.recordingId === guestRec);
    expect(guestRelayed).toBeDefined();
    expect(guestRelayed?.from).toBe('guest');

    const prodRelayed = ofType(host.heard, 'recording-started').find((m) => m.recordingId === prodRec);
    expect(prodRelayed).toBeDefined();
    expect(prodRelayed?.from).toBe('producer');

    host.ws.close();
    guest.ws.close();
    producer.ws.close();
  });

  // 260 messages, each a database write: seconds on a small CI runner, so the
  // default five-second limit is not this test's.
  it('bounds the recordings rows per session', async () => {
    const slug = 'rec-boun-daa';
    await seedRoom(slug, 'tok-rec-bound');
    const host = await enter(slug, 'H', { hostToken: 'tok-rec-bound' });
    for (let i = 0; i < 260; i++) host.ws.send(started(crypto.randomUUID()));

    const session = await sessionOf(slug);
    const count = async (sessId: string) =>
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM recordings WHERE session_id = ?')
        .bind(sessId)
        .first<{ n: number }>())!.n;
    await until(async () => (await count(session!.id)) >= 256);
    await settle();
    expect(await count(session!.id)).toBe(256);

    // A host that reconnects in the same session does not get a fresh allowance.
    const host2 = await openWs(slug, `host_token__${slug}=tok-rec-bound`);
    host2.send(JSON.stringify({ type: 'join', displayName: 'H2', userAgent: 'ua' }));
    await waitForRoleAssigned(host2);
    host2.send(started(crypto.randomUUID()));
    await settle();
    expect(await count(session!.id)).toBe(256);

    // End the session by closing all sockets.
    host.ws.close();
    host2.close();
    await until(async () => (await sessionOf(slug))?.ended_at != null);

    // A new session starts at zero.
    const host3 = await enter(slug, 'H3', { hostToken: 'tok-rec-bound' });
    const newSession = await sessionOf(slug);
    expect(newSession!.id).not.toBe(session!.id);
    const newRec = crypto.randomUUID();
    host3.ws.send(started(newRec));
    await until(async () => (await count(newSession!.id)) >= 1);
    expect(await count(newSession!.id)).toBe(1);
    host3.ws.close();
  }, 30_000);

  // A host that reloads mid-take resumes the file it was already writing and
  // announces the SAME id again, because the guests follow one take. The row
  // for that id already exists, so the second announcement must not insert a
  // second one, must not log a database error, and must leave the first
  // announcement's file name in place.
  it('keeps the recording row and the first file name when a take is announced again', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const slug = 'rec-resu-mea';
      await seedRoom(slug, 'tok-rec-resume');
      const host = await enter(slug, 'H', { hostToken: 'tok-rec-resume' });
      const guest = await enter(slug, 'G');
      const rec = crypto.randomUUID();

      host.ws.send(started(rec, { filename: 'host_first.mp4' }));
      await until(() => ofType(guest.heard, 'recording-started').length >= 1);
      host.ws.send(started(rec, { filename: 'host_second.mp4' }));
      await until(() => ofType(guest.heard, 'recording-started').length >= 2);
      await settle();

      const session = await sessionOf(slug);
      const rows = await env.DB.prepare('SELECT id, filename FROM recordings WHERE session_id = ?')
        .bind(session!.id)
        .all<{ id: string; filename: string }>();
      expect(rows.results).toEqual([{ id: rec, filename: 'host_first.mp4' }]);
      expect(errorSpy.mock.calls.filter((c) => c[0] === 'room:insertRecording')).toEqual([]);

      // The resume still reaches the guests, or they never learn the take is
      // running again.
      expect(ofType(guest.heard, 'recording-started').filter((m) => m.recordingId === rec)).toHaveLength(2);
      host.ws.close();
      guest.ws.close();
    } finally {
      errorSpy.mockRestore();
    }
  });

  // The cap counts takes, and a resume is the same take. Spending a row on it
  // would shorten the session every time a host reloads the tab.
  it('does not spend a row from the session cap when a take is announced again', async () => {
    const slug = 'rec-resu-cap';
    await seedRoom(slug, 'tok-rec-resume-cap');
    const host = await enter(slug, 'H', { hostToken: 'tok-rec-resume-cap' });
    const rec = crypto.randomUUID();

    host.ws.send(started(rec, { filename: 'host_first.mp4' }));
    const session = await sessionOf(slug);
    const count = async () =>
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM recordings WHERE session_id = ?')
        .bind(session!.id)
        .first<{ n: number }>())!.n;
    await until(async () => (await count()) === 1);

    host.ws.send(started(rec, { filename: 'host_second.mp4' }));
    await settle();
    expect(await count()).toBe(1);

    const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(slug));
    const stored = await runInDurableObject(stub, async (_instance, state) =>
      state.storage.get<{ recordingCount?: number }>('session')
    );
    expect(stored?.recordingCount).toBe(1);

    // A different take still gets its row: the cap must not drift downward.
    const next = crypto.randomUUID();
    host.ws.send(started(next, { filename: 'host_next.mp4' }));
    await until(async () => (await count()) === 2);
    expect(await count()).toBe(2);
    host.ws.close();
  });

  it('writes one row per distinct take id', async () => {
    const slug = 'rec-twoo-ids';
    await seedRoom(slug, 'tok-rec-two-ids');
    const host = await enter(slug, 'H', { hostToken: 'tok-rec-two-ids' });
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();

    host.ws.send(started(first, { filename: 'host_a.mp4' }));
    host.ws.send(started(second, { filename: 'host_b.mp4' }));

    const session = await sessionOf(slug);
    const rows = () =>
      env.DB.prepare('SELECT id, filename FROM recordings WHERE session_id = ? ORDER BY filename')
        .bind(session!.id)
        .all<{ id: string; filename: string }>();
    await until(async () => (await rows()).results.length === 2);
    expect((await rows()).results).toEqual([
      { id: first, filename: 'host_a.mp4' },
      { id: second, filename: 'host_b.mp4' },
    ]);
    host.ws.close();
  });

  it('insertRecording reports whether it wrote the row', async () => {
    const slug = 'ins-bool-aaa';
    await seedRoom(slug, 'tok-ins-rec-bool');
    const host = await enter(slug, 'H', { hostToken: 'tok-ins-rec-bool' });
    const session = await sessionOf(slug);
    const participant = await env.DB.prepare('SELECT id FROM participants WHERE session_id = ?')
      .bind(session!.id)
      .first<{ id: string }>();
    const row = {
      id: 'r-insert-bool',
      session_id: session!.id,
      participant_id: participant!.id,
      kind: 'camera',
      filename: 'host_bool.mp4',
      total_bytes: 0,
      last_offset: 0,
      sha256: null,
      status: 'recording',
      started_at: Date.now(),
      finalized_at: null,
    };

    expect(await insertRecording(env.DB, row)).toBe(true);
    expect(await insertRecording(env.DB, { ...row, filename: 'host_again.mp4' })).toBe(false);
    const stored = await env.DB.prepare('SELECT filename FROM recordings WHERE id = ?')
      .bind(row.id)
      .first<{ filename: string }>();
    expect(stored?.filename).toBe('host_bool.mp4');
    host.ws.close();
  });

  it('stores neither a name nor a browser description, and still passes both to the others', async () => {
    const slug = 'nam-notk-ept';
    await seedRoom(slug, 'tok-names-not-kept');
    const host = await enter(slug, 'Hana', { hostToken: 'tok-names-not-kept', userAgent: 'Hana-UA/1.0' });
    const guest = await enter(slug, 'Asha', { userAgent: 'Asha-UA/1.0' });
    await until(() => ofType(host.heard, 'peer-joined').length > 0);

    expect(ofType(host.heard, 'peer-joined')).toMatchObject([
      { peerId: guest.me.peerId, displayName: 'Asha', userAgent: 'Asha-UA/1.0' },
    ]);
    expect(guest.me.peers.map((p) => p.displayName)).toEqual(['Hana']);
    const session = await sessionOf(slug);
    const rows = await env.DB.prepare(
      'SELECT role, display_name, user_agent FROM participants WHERE session_id = ? ORDER BY role'
    )
      .bind(session!.id)
      .all();
    expect(rows.results).toEqual([
      { role: 'guest', display_name: '', user_agent: null },
      { role: 'host', display_name: '', user_agent: null },
    ]);
    [host.ws, guest.ws].forEach((w) => w.close());
  });

  it('truncates an over-long displayName and userAgent in what the others are sent', async () => {
    const slug = 'trn-cate-aaa';
    await seedRoom(slug, 'tok-truncate');
    const a = await enter(slug, 'A');
    const b = await enter(slug, 'n'.repeat(3000), { userAgent: 'u'.repeat(3000) });
    await until(() => ofType(a.heard, 'peer-joined').length > 0);

    expect(ofType(a.heard, 'peer-joined')[0]).toMatchObject({
      displayName: 'n'.repeat(64),
      userAgent: 'u'.repeat(512),
    });
    b.ws.send(JSON.stringify({ type: 'chat', text: 'hi', ts: 1 }));
    await until(() => ofType(a.heard, 'chat').length > 0);
    expect(ofType(a.heard, 'chat')[0]!.fromName).toBe('n'.repeat(64));
    // A later joiner is given the same capped name.
    const c = await enter(slug, 'C');
    expect(c.me.peers.map((p) => p.displayName).sort()).toEqual(['A', 'n'.repeat(64)]);
    // A cut that lands inside a surrogate pair drops the pair, rather than
    // relaying half of one.
    await enter(slug, 'e'.repeat(63) + '\u{1F600}');
    await until(() => ofType(c.heard, 'peer-joined').length > 0);
    expect(ofType(c.heard, 'peer-joined')[0]!.displayName).toBe('e'.repeat(63));
    [a.ws, b.ws, c.ws].forEach((w) => w.close());
  });

  // The attachment is limited to 2048 bytes and a string outside Latin-1 costs
  // two bytes a character, so this is the largest attachment a socket can have:
  // every capped field at its cap, every optional one set.
  it('fits the socket attachment when every capped field is at its cap in two-byte characters', async () => {
    const slug = 'trn-wide-aaa';
    await seedRoom(slug, 'tok-truncate-wide');
    const wide = await enter(slug, '名'.repeat(3000), {
      userAgent: '名'.repeat(3000),
      clientId: '名'.repeat(64),
      producer: true,
      companion: true,
    });
    expect(wide.me.role).toBe('producer');
    wide.ws.close();
  });

  describe('each pair of people is announced once', () => {
    type Person = { ws: WebSocket; heard: ServerMessage[] };

    async function joinTogether(slug: string, joins: Array<Record<string, unknown>>): Promise<Person[]> {
      const people: Person[] = [];
      for (const _ of joins) {
        const ws = await openWs(slug);
        people.push({ ws, heard: collect(ws) });
      }
      joins.forEach((join, i) => people[i]!.ws.send(JSON.stringify({ type: 'join', userAgent: 'ua', ...join })));
      await until(() => people.every((p) => ofType(p.heard, 'role-assigned').length > 0));
      await settle();
      return people;
    }

    const me = (p: Person) => ofType(p.heard, 'role-assigned')[0]!;

    const toldOf = (p: Person) =>
      [...me(p).peers, ...ofType(p.heard, 'peer-joined')].map((other) => other.peerId).sort();

    it('when two guests join a room with a host in the same moment', async () => {
      const slug = 'pai-once-two';
      await seedRoom(slug, 'tok-pair-two');
      const host = await enter(slug, 'H', { hostToken: 'tok-pair-two' });
      const [a, b] = (await joinTogether(slug, [{ displayName: 'A' }, { displayName: 'B' }])) as [Person, Person];

      expect(toldOf(a)).toEqual([host.me.peerId, me(b).peerId].sort());
      expect(toldOf(b)).toEqual([host.me.peerId, me(a).peerId].sort());
      expect(toldOf(host)).toEqual([me(a).peerId, me(b).peerId].sort());
      expect([a, b].map((p) => p.heard[0]!.type)).toEqual(['role-assigned', 'role-assigned']);
      [host, a, b].forEach((p) => p.ws.close());
    });

    it('when four people all come back at once', async () => {
      const slug = 'pai-once-fou';
      await seedRoom(slug, 'tok-pair-four');
      const joins = [
        { displayName: 'H', clientId: 'tab-h', hostToken: 'tok-pair-four' },
        { displayName: 'A', clientId: 'tab-a' },
        { displayName: 'B', clientId: 'tab-b' },
        { displayName: 'C', clientId: 'tab-c' },
      ];
      const before: Person[] = [];
      for (const { displayName, ...extra } of joins) before.push(await enter(slug, displayName, extra));
      before.forEach((p) => p.ws.close());
      await settle();

      const back = await joinTogether(slug, joins);
      const ids = back.map((p) => me(p).peerId);
      for (const p of back) {
        expect(toldOf(p)).toEqual(ids.filter((id) => id !== me(p).peerId).sort());
        expect(p.heard[0]!.type).toBe('role-assigned');
      }
      back.forEach((p) => p.ws.close());
    });

    it('and a person who leaves before the join is written is announced to nobody', async () => {
      const slug = 'pai-gone-aaa';
      await seedRoom(slug, 'tok-pair-gone');
      const host = await enter(slug, 'H', { hostToken: 'tok-pair-gone' });
      const ws = await openWs(slug);
      ws.send(JSON.stringify({ type: 'join', displayName: 'Gone', userAgent: 'ua' }));
      ws.send(JSON.stringify({ type: 'leave', reason: 'user-exit' }));
      await until(() => ofType(host.heard, 'peer-left').length > 0);
      await settle();

      expect(ofType(host.heard, 'peer-joined')).toEqual([]);
      const late = await enter(slug, 'L');
      expect(late.me.peers.map((p) => p.peerId)).toEqual([host.me.peerId]);
      [host.ws, ws, late.ws].forEach((w) => w.close());
    });

    // A room that hibernates across a deploy wakes under the new code with its
    // sockets still open, and their attachments are the older server's.
    it('and a person seated by a server without the flag still meets a newcomer', async () => {
      const slug = 'pai-olda-ttt';
      await seedRoom(slug, 'tok-pair-old');
      const host = await enter(slug, 'H', { hostToken: 'tok-pair-old' });
      await runInDurableObject(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)), (_instance, state) => {
        const ws = state.getWebSockets()[0]!;
        const { announced: _announced, ...older } = ws.deserializeAttachment() as Record<string, unknown>;
        ws.serializeAttachment(older);
      });

      const guest = await enter(slug, 'G');
      await settle();
      expect(guest.me.peers.map((p) => p.peerId)).toEqual([host.me.peerId]);
      expect(ofType(host.heard, 'peer-joined').map((m) => m.peerId)).toEqual([guest.me.peerId]);
      [host.ws, guest.ws].forEach((w) => w.close());
    });

    it.each(['sessions', 'participants', 'rooms'] as const)('a person who joins while the database refuses writes to %s is announced once too', async (table) => {
      const slug = `pai-fail-${table.slice(0, 3)}`;
      await seedRoom(slug, 'tok-pair-fail');
      const guest = await whileRefused(table, slug, () => enterDirectly(slug, 'G'));
      const host = await enter(slug, 'H', { hostToken: 'tok-pair-fail' });
      await settle();

      expect(toldOf(host)).toEqual([me(guest).peerId]);
      expect(toldOf(guest)).toEqual([host.me.peerId]);
      const removed = waitForClose(guest.ws);
      host.ws.send(JSON.stringify({ type: 'peer-remove', peerId: me(guest).peerId }));
      expect((await removed).code).toBe(4007);
      [host.ws, guest.ws].forEach((w) => w.close());
    });
  });

  const storedSession = (slug: string) =>
    runInDurableObject(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)), (_instance, state) =>
      state.storage.get<StoredSession>('session')
    );

  describe('a row the database refuses', () => {
    const lock = JSON.stringify({ type: 'room-access', locked: true });

    it('is written for the next person, once the database takes rows again', async () => {
      const slug = 'ref-next-aaa';
      await seedRoom(slug, 'tok-ref-next');
      const first = await whileRefused('sessions', slug, () => enterDirectly(slug, 'First'));
      const second = await enter(slug, 'Second', { hostToken: 'tok-ref-next' });

      const rows = await env.DB.prepare(
        'SELECT p.role FROM sessions s LEFT JOIN participants p ON p.session_id = s.id WHERE s.room_slug = ?'
      )
        .bind(slug)
        .all();
      expect(rows.results).toEqual([{ role: 'host' }]);
      [first.ws, second.ws].forEach((w) => w.close());
    });

    it.each(['sessions', 'participants'] as const)('in %s does not stop the host from starting a take', async (table) => {
      const slug = `ref-take-${table.slice(0, 3)}`;
      await seedRoom(slug, 'tok-ref-take');
      const host = await whileRefused(table, slug, () => enterDirectly(slug, 'H', { hostToken: 'tok-ref-take' }));
      const guest = await enter(slug, 'G');
      expect(await handle(slug, (p) => p.role === 'host', started(`r-ref-${table}`))).toBeNull();

      await until(() => ofType(guest.heard, 'recording-started').length > 0);
      expect(ofType(guest.heard, 'recording-started')).toHaveLength(1);
      [host.ws, guest.ws].forEach((w) => w.close());
    });

    it('does not leave the room locked for the next meeting', async () => {
      const slug = 'ref-lock-aaa';
      await seedRoom(slug, 'tok-ref-lock');
      const host = await whileRefused('sessions', slug, () => enterDirectly(slug, 'H', { hostToken: 'tok-ref-lock' }));
      host.ws.send(lock);
      await until(() => ofType(host.heard, 'room-access').some((m) => m.locked));
      host.ws.close();
      await settle();

      const next = await openWs(slug);
      const answer = waitForRoleOrClose(next);
      next.send(JSON.stringify({ type: 'join', displayName: 'G', userAgent: 'ua' }));
      expect(await answer).toMatchObject({ kind: 'role-assigned' });
      next.close();
    });

    it('does not leave the room locked when the host comes back by cookie and closes before joining', async () => {
      const slug = 'ref-cook-aaa';
      await seedRoom(slug, 'tok-ref-cook');
      const host = await whileRefused('sessions', slug, () => enterDirectly(slug, 'H', { hostToken: 'tok-ref-cook' }));
      host.ws.send(lock);
      await until(() => ofType(host.heard, 'room-access').some((m) => m.locked));
      const back = await openWs(slug, `host_token__${slug}=tok-ref-cook`);
      await settle();
      expect((await storedSession(slug))?.locked).toBe(true);
      back.close();
      await settle();

      expect((await storedSession(slug))?.locked).toBe(false);
      host.ws.close();
    });

    it("does not end the take when the host's tab comes back over its own old socket", async () => {
      const slug = 'ref-back-aaa';
      await seedRoom(slug, 'tok-ref-back');
      const tab = { hostToken: 'tok-ref-back', clientId: 'tab-h' };
      await whileRefused('sessions', slug, async () => {
        const host = await enterDirectly(slug, 'H', tab);
        const guest = await enterDirectly(slug, 'G');
        host.ws.send(started('r-ref-back'));
        await until(() => ofType(guest.heard, 'recording-started').length > 0);
        const back = await enterDirectly(slug, 'H', tab);

        expect(ofType(back.heard, 'role-assigned')[0]!.recording).toBe(true);
        expect(ofType(guest.heard, 'peer-left')).toEqual([
          { type: 'peer-left', role: 'host', reason: 'disconnect', peerId: host.me.peerId },
        ]);
        [host.ws, guest.ws, back.ws].forEach((w) => w.close());
      });
    });
  });

  it('forgets the tab ids of a room that expires during a call, once every socket has closed', async () => {
    const slug = 'alm-tabi-dss';
    await seedRoom(slug, 'tok-alarm-tabs');
    const host = await enter(slug, 'H', { hostToken: 'tok-alarm-tabs', clientId: 'tab-h' });
    const kept = await enter(slug, 'A', { clientId: 'tab-a' });
    const gone = await enter(slug, 'B', { clientId: 'tab-b' });
    host.ws.send(JSON.stringify({ type: 'peer-remove', peerId: gone.me.peerId }));
    await until(() => ofType(kept.heard, 'peer-left').length > 0);
    expect(await storedSession(slug)).toMatchObject({ admitted: ['tab-a', 'tab-b'], removed: ['tab-b'] });

    const closes = [host.ws, kept.ws].map(waitForClose);
    await env.DB.prepare('UPDATE rooms SET expires_at = ? WHERE slug = ?').bind(Date.now() - 1000, slug).run();
    await runDurableObjectAlarm(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)));
    expect((await Promise.all(closes)).map((c) => c.code)).toEqual([4003, 4003]);
    [host.ws, kept.ws, gone.ws].forEach((w) => w.close());
    await settle();
    expect(await storedSession(slug)).toMatchObject({ sessionId: null, admitted: [], removed: [] });
  });

  it('announces a graceful leave exactly once, with the reason the leaver gave', async () => {
    const slug = 'lea-veon-cea';
    await seedRoom(slug, 'tok-leave-once');
    const a = await enter(slug, 'A');
    const b = await enter(slug, 'B');
    const closed = waitForClose(b.ws);
    b.ws.send(JSON.stringify({ type: 'leave', reason: 'user-exit' }));
    expect((await closed).code).toBe(1000);
    // What a browser does next: finish the handshake, which runs the DO's own
    // close callback for the same socket.
    b.ws.close();
    await settle();

    expect(ofType(a.heard, 'peer-left')).toEqual([
      { type: 'peer-left', role: 'guest', reason: 'user-exit', peerId: b.me.peerId },
    ]);
    a.ws.close();
  });

  it('ends the session when the last joined peer leaves, even with an un-joined socket still connected', async () => {
    const slug = 'ses-ends-aaa';
    await seedRoom(slug, 'tok-session-ends');
    const idle = await openWs(slug);
    const a = await enter(slug, 'A', {}, `host_token__${slug}=tok-session-ends`);
    a.ws.send(started('r-ses-ends'));
    await until(async () => (await env.DB.prepare('SELECT 1 FROM recordings WHERE id = ?').bind('r-ses-ends').first()) !== null);
    expect((await sessionOf(slug))?.ended_at).toBeNull();
    a.ws.close();
    await until(async () => (await sessionOf(slug))?.ended_at != null);
    expect((await sessionOf(slug))?.ended_at).not.toBeNull();
    const stored = await runInDurableObject(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)), async (_instance, state) =>
      state.storage.get<{ recordingCount?: number }>('session')
    );
    expect(stored?.recordingCount).toBe(0);
    idle.close();
  });

  it('does not end a session, or announce a departure, when an un-joined socket closes', async () => {
    const slug = 'ses-stay-saa';
    await seedRoom(slug, 'tok-session-stays');
    const a = await enter(slug, 'A');
    const idle = await openWs(slug);
    idle.close();
    await settle();
    expect((await sessionOf(slug))?.ended_at).toBeNull();
    expect(a.heard.map((m) => m.type)).toEqual(['role-assigned']);
    a.ws.close();
  });

  it('still closes an un-joined socket with 4003 when the room expires mid-call', async () => {
    const slug = 'alm-unjo-ina';
    await seedRoom(slug, 'tok-alarm-unjoined');
    const a = await enter(slug, 'A', {}, `host_token__${slug}=tok-alarm-unjoined`); // join arms the alarm
    a.ws.send(started('r-alm-unjo'));
    await until(async () => (await env.DB.prepare('SELECT 1 FROM recordings WHERE id = ?').bind('r-alm-unjo').first()) !== null);
    const idle = await openWs(slug);
    const closes = [waitForClose(a.ws), waitForClose(idle)];
    await env.DB.prepare('UPDATE rooms SET expires_at = ? WHERE slug = ?').bind(Date.now() - 1000, slug).run();
    await runDurableObjectAlarm(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)));
    expect((await Promise.all(closes)).map((c) => c.code)).toEqual([4003, 4003]);
    const stored = await runInDurableObject(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)), async (_instance, state) =>
      state.storage.get<{ recordingCount?: number }>('session')
    );
    expect(stored?.recordingCount).toBe(0);
  });

  // The cookie path replaces the old host at connect, before the new socket
  // has joined — so for a moment the room has a host but no joined peer.
  it('keeps the take and the session when a host alone in the room reconnects on the cookie path', async () => {
    const slug = 'coo-krec-onn';
    const cookie = `host_token__${slug}=tok-cookie-reconnect`;
    await seedRoom(slug, 'tok-cookie-reconnect');
    const old = await enter(slug, 'H', {}, cookie);
    const rec = crypto.randomUUID();
    old.ws.send(started(rec));
    await until(async () => (await env.DB.prepare('SELECT 1 FROM recordings WHERE id = ?').bind(rec).first()) !== null);

    const replaced = waitForClose(old.ws);
    const next = await openWs(slug, cookie);
    expect((await replaced).code).toBe(4006);
    // The old socket's close has run to its end before the new one joins.
    await settle();
    const assigned = waitForRoleAssigned(next);
    next.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
    expect((await assigned).recording).toBe(true);
    const late = await enter(slug, 'G');
    expect(late.me.recording, 'a guest joining now would not be recorded').toBe(true);
    const sessions = await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE room_slug = ?')
      .bind(slug)
      .first<{ n: number }>();
    expect(sessions?.n).toBe(1);
    [old.ws, next, late.ws].forEach((w) => w.close());
  });

  it('ends the session when a socket holding the host cookie closes without joining and nobody else is left', async () => {
    const slug = 'coo-kidl-eaa';
    await seedRoom(slug, 'tok-cookie-idle');
    const a = await enter(slug, 'A');
    const idleHost = await openWs(slug, `host_token__${slug}=tok-cookie-idle`);
    a.ws.close();
    await settle();
    idleHost.close();
    await until(async () => (await sessionOf(slug))?.ended_at != null);
    expect((await sessionOf(slug))?.ended_at).not.toBeNull();
  });

  it('leaves the socket open and sends no error after ignored messages', async () => {
    const slug = 'rco-open-aaa';
    await seedRoom(slug, 'tok-rc-open');
    const host = await enter(slug, 'H', { hostToken: 'tok-rc-open' });
    const guest = await enter(slug, 'G');
    const producer = await enter(slug, 'P', { producer: true });
    const speaker = await enter(slug, 'S');

    host.ws.send(JSON.stringify({ type: 'recording-completed', recordingId: 'rec-1', lastIdx: 0, totalBytes: 1 }));
    guest.ws.send(JSON.stringify({ type: 'recording-completed', recordingId: 'rec-1', lastIdx: 0, totalBytes: 1 }));
    guest.ws.send(started(crypto.randomUUID()));
    producer.ws.send(started(crypto.randomUUID()));

    await new Promise((r) => setTimeout(r, 100));

    expect(ofType(host.heard, 'error')).toHaveLength(0);
    expect(ofType(guest.heard, 'error')).toHaveLength(0);
    expect(ofType(producer.heard, 'error')).toHaveLength(0);

    speaker.ws.send(JSON.stringify({ type: 'chat', text: 'check-open', ts: 1 }));
    await until(() => ofType(host.heard, 'chat').some((m) => m.text === 'check-open'));
    await until(() => ofType(guest.heard, 'chat').some((m) => m.text === 'check-open'));
    await until(() => ofType(producer.heard, 'chat').some((m) => m.text === 'check-open'));

    expect(ofType(host.heard, 'chat').some((m) => m.text === 'check-open')).toBe(true);
    expect(ofType(guest.heard, 'chat').some((m) => m.text === 'check-open')).toBe(true);
    expect(ofType(producer.heard, 'chat').some((m) => m.text === 'check-open')).toBe(true);

    host.ws.close();
    guest.ws.close();
    producer.ws.close();
    speaker.ws.close();
  });

  it('relays recording-stop from a guest without clearing the recording flag', async () => {
    const slug = 'rec-stop-gst';
    await seedRoom(slug, 'tok-rec-stop');
    const host = await enter(slug, 'H', { hostToken: 'tok-rec-stop' });
    const guest = await enter(slug, 'G');

    const recId = crypto.randomUUID();
    host.ws.send(started(recId));
    await until(() => ofType(guest.heard, 'recording-started').length > 0);

    guest.ws.send(JSON.stringify({ type: 'recording-stop', recordingId: recId }));
    await until(() => ofType(host.heard, 'recording-stop').length > 0);

    const relayed = ofType(host.heard, 'recording-stop')[0];
    expect(relayed).toMatchObject({
      type: 'recording-stop',
      recordingId: recId,
      from: 'guest',
    });

    const late = await enter(slug, 'L');
    expect(late.me.recording).toBe(true);

    host.ws.close();
    guest.ws.close();
    late.ws.close();
  });

  // Called on the instance, since over the wire a throw is only a log line.
  it('drops a frame that is not a JSON object without throwing', async () => {
    const slug = 'bad-fram-eaa';
    await seedRoom(slug, 'tok-bad-frame');
    const a = await enter(slug, 'A');
    const idle = await openWs(slug);
    await runInDurableObject(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)), async (instance, state) => {
      for (const ws of state.getWebSockets()) {
        for (const frame of ['null', '5', '"join"', '[]', 'true', '{}', '{"type":null}', '']) {
          await (instance as Room).webSocketMessage(ws, frame);
        }
        await (instance as Room).webSocketMessage(ws, new ArrayBuffer(4));
      }
    });
    a.ws.close();
    idle.close();
  });

  describe('not recorded', () => {
    it("acts on only the host's request, and tells everyone", async () => {
      const slug = 'pnr-host-aaa';
      await seedRoom(slug, 'tok-pnr-host');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-host' });
      const a = await enter(slug, 'A', { clientId: 'c-a' });
      const b = await enter(slug, 'B');
      const p = await enter(slug, 'P', { producer: true });

      // Neither a guest's word nor a producer's counts, whoever it names.
      b.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      p.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      await settle();
      for (const w of [h, a, b, p]) expect(ofType(w.heard, 'peer-recorded')).toEqual([]);

      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      await until(() => [h, a, b, p].every((w) => ofType(w.heard, 'peer-recorded').length > 0));
      for (const w of [h, a, b, p]) {
        expect(ofType(w.heard, 'peer-recorded')).toEqual([
          { type: 'peer-recorded', peerId: a.me.peerId, recorded: false },
        ]);
      }

      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: true }));
      await until(() => [h, a, b, p].every((w) => ofType(w.heard, 'peer-recorded').length > 1));
      for (const w of [h, a, b, p]) {
        expect(ofType(w.heard, 'peer-recorded').map((m) => m.recorded)).toEqual([false, true]);
      }

      [h.ws, a.ws, b.ws, p.ws].forEach((w) => w.close());
    });

    it('refuses a change to who is recorded while a take is running', async () => {
      const slug = 'pnr-take-aaa';
      await seedRoom(slug, 'tok-pnr-take');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-take' });
      const a = await enter(slug, 'A', { clientId: 'c-a' });
      const rec = crypto.randomUUID();

      h.ws.send(started(rec));
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      h.ws.send(JSON.stringify({ type: 'recording-stop', recordingId: rec }));
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));

      await until(() => ofType(a.heard, 'peer-recorded').length > 0);
      expect(a.heard.map((m) => m.type)).toEqual([
        'role-assigned',
        'recording-started',
        'recording-stop',
        'peer-recorded',
      ]);

      [h.ws, a.ws].forEach((w) => w.close());
    });

    it('ignores a request that names nothing usable, without closing the socket', async () => {
      const slug = 'pnr-ignr-aaa';
      await seedRoom(slug, 'tok-pnr-ignore');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-ignore' });
      const a = await enter(slug, 'A', { clientId: 'c-a' });
      const p = await enter(slug, 'P', { producer: true });

      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: 'no' }));
      for (const peerId of ['nobody', h.me.peerId, p.me.peerId]) {
        h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId, recorded: false }));
      }
      // A valid request on the same socket, after all of the above.
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));

      await until(() => ofType(a.heard, 'peer-recorded').length > 0);
      await settle();

      for (const w of [h, a, p]) {
        expect(ofType(w.heard, 'peer-recorded')).toEqual([
          { type: 'peer-recorded', peerId: a.me.peerId, recorded: false },
        ]);
        expect(ofType(w.heard, 'error')).toEqual([]);
      }

      [h.ws, a.ws, p.ws].forEach((w) => w.close());
    });

    it('tells only joined sockets, and names only a joined guest', async () => {
      const slug = 'pnr-unjo-ina';
      await seedRoom(slug, 'tok-pnr-unjoined');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-unjoined' });
      const a = await enter(slug, 'A', { clientId: 'c-a' });
      const lurker = await openWs(slug);
      const idle = collect(lurker);
      const lurkerId = await runInDurableObject(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)), async (_i, state) =>
        state
          .getWebSockets()
          .map((ws) => (ws.deserializeAttachment() as { peerId: string }).peerId)
          .find((id) => id !== h.me.peerId && id !== a.me.peerId)!
      );

      // A socket that never joined is not in the room, so it can neither be
      // named nor told.
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: lurkerId, recorded: false }));
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: true }));

      await until(() => ofType(a.heard, 'peer-recorded').length > 0);
      await settle();
      for (const w of [h, a]) {
        expect(ofType(w.heard, 'peer-recorded')).toEqual([
          { type: 'peer-recorded', peerId: a.me.peerId, recorded: true },
        ]);
      }
      expect(idle).toEqual([]);

      [h.ws, a.ws].forEach((w) => w.close());
      lurker.close();
    });

    it('tells a later joiner, and the guest itself across its own reconnect', async () => {
      const slug = 'pnr-late-aaa';
      await seedRoom(slug, 'tok-pnr-late');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-late' });
      const a = await enter(slug, 'A', { clientId: 'tab-alpha' });

      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      await until(() => ofType(a.heard, 'peer-recorded').length > 0);

      // A guest arriving after the choice is told about it in its own snapshot.
      const c = await enter(slug, 'C');
      expect(c.me.peers.find((p) => p.peerId === a.me.peerId)?.notRecorded).toBe(true);
      expect(c.me.peers.filter((p) => p.notRecorded).map((p) => p.peerId)).toEqual([a.me.peerId]);

      // The same tab comes back on a new socket, and a peerId is minted per
      // socket, so only the client id it joins with can carry the choice.
      a.ws.close();
      await until(() => ofType(h.heard, 'peer-left').some((m) => m.peerId === a.me.peerId));
      const a2 = await enter(slug, 'A', { clientId: 'tab-alpha' });
      expect(a2.me.notRecorded).toBe(true);
      await until(() => ofType(h.heard, 'peer-joined').some((m) => m.peerId === a2.me.peerId));
      expect(ofType(h.heard, 'peer-joined').filter((m) => m.peerId === a2.me.peerId)).toEqual([
        {
          type: 'peer-joined',
          role: 'guest',
          displayName: 'A',
          userAgent: 'ua',
          peerId: a2.me.peerId,
          ordinal: a2.me.ordinal,
          notRecorded: true,
        },
      ]);
      // The id itself never leaves the Room: a peer who knew it could present
      // it and have that tab's socket closed.
      expect(JSON.stringify([c.me, a2.me, ...h.heard])).not.toContain('tab-alpha');

      [h.ws, c.ws, a2.ws].forEach((w) => w.close());
    });

    it('clears the flag when the host sets the guest as recorded again', async () => {
      const slug = 'pnr-back-aaa';
      await seedRoom(slug, 'tok-pnr-back');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-back' });
      const a = await enter(slug, 'A', { clientId: 'c-a' });

      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      await until(() => ofType(a.heard, 'peer-recorded').some((m) => !m.recorded));
      a.ws.close();
      await until(() => ofType(h.heard, 'peer-left').some((m) => m.peerId === a.me.peerId));
      const flagged = await enter(slug, 'A', { clientId: 'c-a' });
      expect(flagged.me.notRecorded).toBe(true);

      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: flagged.me.peerId, recorded: true }));
      await until(() => ofType(flagged.heard, 'peer-recorded').some((m) => m.recorded));
      flagged.ws.close();
      await until(() => ofType(h.heard, 'peer-left').some((m) => m.peerId === flagged.me.peerId));
      const clear = await enter(slug, 'A', { clientId: 'c-a' });
      expect(clear.me.notRecorded).toBeUndefined();

      [h.ws, clear.ws].forEach((w) => w.close());
    });

    it('refuses a guest whose tab sent no client id, because it could not be remembered', async () => {
      const slug = 'pnr-noid-aaa';
      await seedRoom(slug, 'tok-pnr-noid');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-noid' });
      const a = await enter(slug, 'A', { clientId: 'c-a' });
      const b = await enter(slug, 'B');

      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: b.me.peerId, recorded: false }));
      await settle();
      for (const w of [h, a, b]) expect(ofType(w.heard, 'peer-recorded')).toEqual([]);

      // A valid request on the same socket, after the refused one.
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      await until(() => ofType(a.heard, 'peer-recorded').length > 0);
      expect(ofType(a.heard, 'peer-recorded')).toEqual([
        { type: 'peer-recorded', peerId: a.me.peerId, recorded: false },
      ]);

      [h.ws, a.ws, b.ws].forEach((w) => w.close());
    });

    it('remembers at most sixteen tabs, forgetting the oldest', async () => {
      const slug = 'pnr-boun-tea';
      await seedRoom(slug, 'tok-pnr-bound');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-bound' });

      // One tab at a time: each leaves before the next arrives, so only the
      // remembered list grows, never the room.
      for (let i = 0; i < 17; i++) {
        const g = await enter(slug, 'G', { clientId: `c-${i}` });
        h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: g.me.peerId, recorded: false }));
        await until(() => ofType(g.heard, 'peer-recorded').length > 0);
        g.ws.close();
        await until(() => ofType(h.heard, 'peer-left').length >= i + 1);
      }

      const oldest = await enter(slug, 'G0', { clientId: 'c-0' });
      expect(oldest.me.notRecorded, 'the tab remembered first is forgotten').toBeUndefined();
      const newest = await enter(slug, 'G16', { clientId: 'c-16' });
      expect(newest.me.notRecorded, 'the tab remembered last is still remembered').toBe(true);
      // c-0 is the only other guest in the room, and its entry carries no flag.
      expect(newest.me.peers.map((p) => p.notRecorded ?? null)).toEqual([null, null]);

      [h.ws, oldest.ws, newest.ws].forEach((w) => w.close());
    }, 30_000);

    it('forgets a tab that has left before one that is still in the room', async () => {
      const slug = 'pnr-stay-aaa';
      await seedRoom(slug, 'tok-pnr-stay');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-stay' });
      const stay = await enter(slug, 'S', { clientId: 'c-stay' });
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: stay.me.peerId, recorded: false }));
      await until(() => ofType(stay.heard, 'peer-recorded').length > 0);

      // Sixteen more tabs are set and leave, one at a time, while the first stays.
      for (let i = 0; i < 16; i++) {
        const g = await enter(slug, 'G', { clientId: `c-${i}` });
        h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: g.me.peerId, recorded: false }));
        await until(() => ofType(g.heard, 'peer-recorded').length > 0);
        g.ws.close();
        await until(() => ofType(h.heard, 'peer-left').length >= i + 1);
      }

      // The tab that never left is still set, and a joiner is told so.
      const late = await enter(slug, 'L', { clientId: 'c-late' });
      expect(late.me.peers.find((p) => p.peerId === stay.me.peerId)?.notRecorded).toBe(true);
      // The first of the tabs that left is the one forgotten.
      const first = await enter(slug, 'G0', { clientId: 'c-0' });
      expect(first.me.notRecorded).toBeUndefined();

      [h.ws, stay.ws, late.ws, first.ws].forEach((w) => w.close());
    }, 30_000);

    it('forgets the setting when the session ends and no take runs', async () => {
      const slug = 'pnr-ends-aaa';
      await seedRoom(slug, 'tok-pnr-ends');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-ends' });
      const a = await enter(slug, 'A', { clientId: 'c-a' });
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      await until(() => ofType(a.heard, 'peer-recorded').length > 0);

      // The setting is live in this session: the same tab comes back flagged.
      a.ws.close();
      await until(() => ofType(h.heard, 'peer-left').length > 0);
      const back = await enter(slug, 'A', { clientId: 'c-a' });
      expect(back.me.notRecorded).toBe(true);

      back.ws.close();
      h.ws.close();
      await until(async () => (await sessionOf(slug))?.ended_at != null);

      // A new gathering is a new session with no take left open, and starts with nobody set.
      const h2 = await enter(slug, 'H', { hostToken: 'tok-pnr-ends' });
      const a2 = await enter(slug, 'A', { clientId: 'c-a' });
      expect(a2.me.notRecorded).toBeUndefined();

      [h2.ws, a2.ws].forEach((w) => w.close());
    }, 15_000);

    const openWithNotRecordedTake = async (slug: string, hostToken: string, rec: string) => {
      await seedRoom(slug, hostToken);
      const h = await enter(slug, 'H', { hostToken });
      const a = await enter(slug, 'A', { clientId: 'c-a' });
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      h.ws.send(started(rec));
      await until(
        () =>
          ofType(a.heard, 'peer-recorded').length > 0 &&
          ofType(a.heard, 'recording-started').length > 0
      );
      return { h, a };
    };

    const closeAllAndWaitEnded = async (slug: string, sockets: WebSocket[]) => {
      sockets.forEach((w) => w.close());
      await until(async () => (await sessionOf(slug))?.ended_at != null);
    };

    it.each([
      { leave: 'host', join: 'host', slug: 'pnr-drop-hha' },
      { leave: 'host', join: 'guest', slug: 'pnr-drop-hga' },
      { leave: 'guest', join: 'host', slug: 'pnr-drop-gha' },
      { leave: 'guest', join: 'guest', slug: 'pnr-drop-gga' },
    ] as const)(
      'keeps the setting when everyone drops during a take ($leave leaves first, $join returns first)',
      async ({ leave, join, slug }) => {
        const hostToken = `tok-${slug}`;
        const rec = crypto.randomUUID();
        const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec);

        const [first, second] = leave === 'host' ? [h, a] : [a, h];
        first.ws.close();
        await until(() => ofType(second.heard, 'peer-left').some((m) => m.peerId === first.me.peerId));
        await closeAllAndWaitEnded(slug, [second.ws]);

        expect(await storedSession(slug)).toMatchObject({
          notRecorded: ['c-a'],
          take: { id: rec, ended: false },
          sessionId: null,
          locked: false,
          admitted: [],
        });

        let h2: Awaited<ReturnType<typeof enter>>;
        let a2: Awaited<ReturnType<typeof enter>>;
        if (join === 'host') {
          h2 = await enter(slug, 'H', { hostToken });
          a2 = await enter(slug, 'A', { clientId: 'c-a' });
          await until(() => ofType(h2.heard, 'peer-joined').some((m) => m.peerId === a2.me.peerId));
          expect(ofType(h2.heard, 'peer-joined').find((m) => m.peerId === a2.me.peerId)?.notRecorded).toBe(true);
        } else {
          a2 = await enter(slug, 'A', { clientId: 'c-a' });
          h2 = await enter(slug, 'H', { hostToken });
          expect(h2.me.peers.find((p) => p.peerId === a2.me.peerId)?.notRecorded).toBe(true);
        }
        expect(a2.me.notRecorded).toBe(true);

        h2.ws.send(started(rec));
        await until(() => ofType(a2.heard, 'recording-started').length > 0);
        a2.ws.close();
        await until(() => ofType(h2.heard, 'peer-left').some((m) => m.peerId === a2.me.peerId));
        const a3 = await enter(slug, 'A', { clientId: 'c-a' });
        expect(a3.me.recording).toBe(true);
        expect(a3.me.notRecorded).toBe(true);

        [h2.ws, a3.ws].forEach((w) => w.close());
      },
      15_000
    );

    it.each([
      { label: 'with the take id', slug: 'pnr-stop-ida', stopId: 'same' },
      { label: 'with an empty id', slug: 'pnr-stop-ema', stopId: 'empty' },
    ] as const)(
      'forgets the setting when the host ends the take $label and everyone leaves',
      async ({ slug, stopId }) => {
        const hostToken = `tok-${slug}`;
        const rec = crypto.randomUUID();
        const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec);

        h.ws.send(JSON.stringify({ type: 'recording-stop', recordingId: stopId === 'same' ? rec : '' }));
        await until(() => ofType(a.heard, 'recording-stop').length > 0);

        await closeAllAndWaitEnded(slug, [h.ws, a.ws]);

        const stored = await storedSession(slug);
        expect(stored).toMatchObject({ notRecorded: [] });
        expect(stored?.take).toBeUndefined();

        const a2 = await enter(slug, 'A', { clientId: 'c-a' });
        expect(a2.me.notRecorded).toBeUndefined();
        a2.ws.close();
      },
      15_000
    );

    it('forgets the setting after the host ends the take even if a guest announces recording-started', async () => {
      const slug = 'pnr-gsta-rta';
      const hostToken = `tok-${slug}`;
      const rec = crypto.randomUUID();
      const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec);

      h.ws.send(JSON.stringify({ type: 'recording-stop', recordingId: rec }));
      await until(() => ofType(a.heard, 'recording-stop').length > 0);
      a.ws.send(started(rec));
      await until(() => ofType(h.heard, 'recording-started').some((m) => m.from === 'guest'));

      await closeAllAndWaitEnded(slug, [h.ws, a.ws]);

      const stored = await storedSession(slug);
      expect(stored).toMatchObject({ notRecorded: [] });
      expect(stored?.take).toBeUndefined();
    }, 15_000);

    it('keeps the take open when a socket that replaced the host joins as a producer', async () => {
      const slug = 'pnr-hpro-dpa';
      const hostToken = `tok-${slug}`;
      const rec = crypto.randomUUID();
      const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec);

      const next = await openWs(slug, `host_token__${slug}=${hostToken}`);
      await until(() => ofType(a.heard, 'peer-left').some((m) => m.peerId === h.me.peerId));
      const assigned = waitForRoleAssigned(next);
      next.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua', producer: true }));
      expect(await assigned).toMatchObject({ role: 'producer', recording: false });
      await until(() => ofType(a.heard, 'peer-left').some((m) => m.recordingEnded));

      expect(await storedSession(slug)).toMatchObject({
        recording: false,
        notRecorded: ['c-a'],
        take: { id: rec, ended: false },
      });

      await closeAllAndWaitEnded(slug, [next, a.ws]);
      expect(await storedSession(slug)).toMatchObject({
        notRecorded: ['c-a'],
        take: { id: rec, ended: false },
      });
    }, 15_000);

    it('still clears the lock and removed list when everyone drops during a take', async () => {
      const slug = 'pnr-lrmv-tka';
      const hostToken = `tok-${slug}`;
      const rec = crypto.randomUUID();
      const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec);
      const b = await enter(slug, 'B', { clientId: 'c-b' });

      h.ws.send(JSON.stringify({ type: 'room-access', locked: true }));
      await until(() => ofType(h.heard, 'room-access').some((m) => m.locked));
      h.ws.send(JSON.stringify({ type: 'peer-remove', peerId: b.me.peerId }));
      await until(() =>
        ofType(h.heard, 'peer-left').some((m) => m.peerId === b.me.peerId && m.reason === 'removed')
      );

      expect(await storedSession(slug)).toMatchObject({
        locked: true,
        removed: ['c-b'],
        notRecorded: ['c-a'],
        take: { id: rec, ended: false },
      });

      await closeAllAndWaitEnded(slug, [h.ws, a.ws]);

      expect(await storedSession(slug)).toMatchObject({
        locked: false,
        removed: [],
        notRecorded: ['c-a'],
        take: { id: rec, ended: false },
      });
    }, 15_000);

    it('keeps the setting when a guest sends recording-stop with the real take id', async () => {
      const slug = 'pnr-gsto-paa';
      const hostToken = `tok-${slug}`;
      const rec = crypto.randomUUID();
      const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec);
      const b = await enter(slug, 'B', { clientId: 'c-b' });

      b.ws.send(JSON.stringify({ type: 'recording-stop', recordingId: rec }));
      await until(() => ofType(a.heard, 'recording-stop').some((m) => m.from === 'guest'));

      await closeAllAndWaitEnded(slug, [h.ws, a.ws, b.ws]);

      const a2 = await enter(slug, 'A', { clientId: 'c-a' });
      expect(a2.me.notRecorded).toBe(true);
      a2.ws.close();
    }, 15_000);

    it('keeps the setting when the host drops alone and the guest leaves later, and lets the host undo it', async () => {
      const slug = 'pnr-hdro-paa';
      const hostToken = `tok-${slug}`;
      const rec = crypto.randomUUID();
      const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec);

      h.ws.close();
      await until(() => ofType(a.heard, 'peer-left').some((m) => m.role === 'host'));
      await closeAllAndWaitEnded(slug, [a.ws]);

      const a2 = await enter(slug, 'A', { clientId: 'c-a' });
      expect(a2.me.notRecorded).toBe(true);

      const h2 = await enter(slug, 'H', { hostToken });
      h2.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a2.me.peerId, recorded: true }));
      await until(() => ofType(a2.heard, 'peer-recorded').some((m) => m.recorded));

      a2.ws.close();
      await until(() => ofType(h2.heard, 'peer-left').some((m) => m.peerId === a2.me.peerId));
      const a3 = await enter(slug, 'A', { clientId: 'c-a' });
      expect(a3.me.notRecorded).toBeUndefined();

      [h2.ws, a3.ws].forEach((w) => w.close());
    }, 15_000);

    it.each([
      { label: 'the same id', slug: 'pnr-resu-sma', newId: false },
      { label: 'a new id', slug: 'pnr-resu-nwa', newId: true },
    ] as const)(
      'keeps the setting across a resumed take ($label) and forgets it once stopped and emptied',
      async ({ slug, newId }) => {
        const hostToken = `tok-${slug}`;
        const rec1 = crypto.randomUUID();
        const rec2 = newId ? crypto.randomUUID() : rec1;
        const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec1);

        await closeAllAndWaitEnded(slug, [h.ws, a.ws]);

        const h2 = await enter(slug, 'H', { hostToken });
        const a2 = await enter(slug, 'A', { clientId: 'c-a' });
        expect(a2.me.notRecorded).toBe(true);
        h2.ws.send(started(rec2));
        await until(() => ofType(a2.heard, 'recording-started').length > 0);

        await closeAllAndWaitEnded(slug, [h2.ws, a2.ws]);
        expect(await storedSession(slug)).toMatchObject({
          notRecorded: ['c-a'],
          take: { id: rec2, ended: false },
        });

        const h3 = await enter(slug, 'H', { hostToken });
        const a3 = await enter(slug, 'A', { clientId: 'c-a' });
        expect(a3.me.notRecorded).toBe(true);
        h3.ws.send(started(rec2));
        await until(() => ofType(a3.heard, 'recording-started').length > 0);
        h3.ws.send(JSON.stringify({ type: 'recording-stop', recordingId: rec2 }));
        await until(() => ofType(a3.heard, 'recording-stop').length > 0);

        await closeAllAndWaitEnded(slug, [h3.ws, a3.ws]);
        const stored = await storedSession(slug);
        expect(stored).toMatchObject({ notRecorded: [] });
        expect(stored?.take).toBeUndefined();
      },
      15_000
    );

    it('keeps the setting when the take id is longer than 64 characters', async () => {
      const slug = 'pnr-long-ida';
      const hostToken = `tok-${slug}`;
      const { h, a } = await openWithNotRecordedTake(slug, hostToken, 'x'.repeat(65));

      await closeAllAndWaitEnded(slug, [h.ws, a.ws]);

      expect(await storedSession(slug)).toMatchObject({
        notRecorded: ['c-a'],
        take: { id: '', ended: false },
      });
    }, 15_000);

    it.each([
      { label: 'with take stored', slug: 'pnr-evic-new', keepTake: true },
      { label: 'with a pre-deploy row lacking take', slug: 'pnr-evic-old', keepTake: false },
    ] as const)(
      'keeps the setting when evicted during a take ($label)',
      async ({ slug, keepTake }) => {
        const hostToken = `tok-${slug}`;
        const rec = crypto.randomUUID();
        const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec);

        const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(slug));
        await runInDurableObject(stub, async (_instance, state) => {
          if (!keepTake) {
            const stored = (await state.storage.get<Record<string, unknown>>('session'))!;
            delete stored.take;
            await state.storage.put('session', stored);
          }
          const fresh = new Room(state, env);
          await new Promise((r) => setTimeout(r, 50));
          for (const ws of state.getWebSockets()) {
            await fresh.webSocketClose(ws, 1006, '', false);
          }
        });

        expect(await storedSession(slug)).toMatchObject({
          notRecorded: ['c-a'],
          take: { id: keepTake ? rec : '', ended: false },
        });
        [h.ws, a.ws].forEach((w) => w.close());
      },
      15_000
    );

    it('forgets the setting and take when an empty room expires, not before', async () => {
      const slug = 'pnr-alme-mpt';
      const hostToken = `tok-${slug}`;
      const rec = crypto.randomUUID();
      const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec);
      await closeAllAndWaitEnded(slug, [h.ws, a.ws]);

      const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(slug));
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await storedSession(slug)).toMatchObject({
        notRecorded: ['c-a'],
        take: { id: rec, ended: false },
      });

      await env.DB.prepare('UPDATE rooms SET expires_at = ? WHERE slug = ?')
        .bind(Date.now() - 1000, slug)
        .run();
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      const after = await storedSession(slug);
      expect(after).toMatchObject({ notRecorded: [] });
      expect(after?.take).toBeUndefined();
    }, 15_000);

    it('forgets the setting and take when a room expires during a call', async () => {
      const slug = 'pnr-almc-all';
      const hostToken = `tok-${slug}`;
      const rec = crypto.randomUUID();
      const { h, a } = await openWithNotRecordedTake(slug, hostToken, rec);

      const closes = [h.ws, a.ws].map(waitForClose);
      await env.DB.prepare('UPDATE rooms SET expires_at = ? WHERE slug = ?')
        .bind(Date.now() - 1000, slug)
        .run();
      const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(slug));
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect((await Promise.all(closes)).map((c) => c.code)).toEqual([4003, 4003]);

      const beforeClose = await storedSession(slug);
      expect(beforeClose).toMatchObject({ sessionId: null, recording: false, notRecorded: [] });
      expect(beforeClose?.take).toBeUndefined();

      [h.ws, a.ws].forEach((w) => w.close());
      await settle();
      const afterClose = await storedSession(slug);
      expect(afterClose).toMatchObject({ sessionId: null, recording: false, notRecorded: [] });
      expect(afterClose?.take).toBeUndefined();
    }, 15_000);

    it('survives an eviction: a fresh Room still flags the guest', async () => {
      const slug = 'pnr-hibe-aaa';
      const hostToken = 'tok-pnr-hibernate';
      await seedRoom(slug, hostToken);
      const h = await enter(slug, 'H', { hostToken });
      const a = await enter(slug, 'A', { clientId: 'c-a' });
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      await until(() => ofType(a.heard, 'peer-recorded').length > 0);

      const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(slug));
      const late = await runInDurableObject(stub, async (_instance, state) => {
        // A second Room over the same state: what the runtime does when it
        // re-instantiates an evicted actor, which has no instance fields left.
        const fresh = new Room(state, env);
        await new Promise((r) => setTimeout(r, 50));

        const beforeSockets = new Set(state.getWebSockets());
        const res = await fresh.fetch(
          new Request(`https://test/ws/r/${slug}`, { headers: { Upgrade: 'websocket' } })
        );
        const clientWs = res.webSocket!;
        clientWs.accept();
        const serverWs = state.getWebSockets().find((s) => !beforeSockets.has(s));
        if (!serverWs) throw new Error('expected a newly accepted socket');

        const reply = new Promise<ServerMessage & { type: 'role-assigned' }>((resolve, reject) => {
          clientWs.addEventListener('message', (e: MessageEvent) => {
            try {
              const msg = JSON.parse(e.data as string) as ServerMessage;
              if (msg.type === 'role-assigned') resolve(msg as ServerMessage & { type: 'role-assigned' });
            } catch (err) {
              reject(err);
            }
          });
        });
        await fresh.webSocketMessage(
          serverWs,
          JSON.stringify({ type: 'join', displayName: 'Late', userAgent: 'ua' })
        );
        return reply;
      });

      expect(late.peers.find((p) => p.peerId === a.me.peerId)?.notRecorded).toBe(true);
      expect(late.peers.filter((p) => p.notRecorded).map((p) => p.peerId)).toEqual([a.me.peerId]);

      [h.ws, a.ws].forEach((w) => w.close());
    }, 15_000);

    it('loads a session row written before the setting existed as an empty list', async () => {
      const slug = 'pnr-oldr-owa';
      await seedRoom(slug, 'tok-pnr-oldrow');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-oldrow' });
      const a = await enter(slug, 'A', { clientId: 'c-a' });
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      await until(() => ofType(a.heard, 'peer-recorded').length > 0);

      const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(slug));
      const late = await runInDurableObject(stub, async (_instance, state) => {
        const stored = (await state.storage.get<Record<string, unknown>>('session'))!;
        const withKey = { ...stored };
        delete stored.notRecorded;
        await state.storage.put('session', stored);

        // A join driven through a fresh instance's own methods, as in the
        // eviction test: real WS dispatch would reach the resident Room.
        const joinThroughFreshRoom = async (clientId: string) => {
          const fresh = new Room(state, env);
          await new Promise((r) => setTimeout(r, 50));
          const beforeSockets = new Set(state.getWebSockets());
          const res = await fresh.fetch(
            new Request(`https://test/ws/r/${slug}`, { headers: { Upgrade: 'websocket' } })
          );
          const clientWs = res.webSocket!;
          clientWs.accept();
          const serverWs = state.getWebSockets().find((s) => !beforeSockets.has(s));
          if (!serverWs) throw new Error('expected a newly accepted socket');

          const reply = new Promise<ServerMessage & { type: 'role-assigned' }>((resolve, reject) => {
            clientWs.addEventListener('message', (e: MessageEvent) => {
              try {
                const msg = JSON.parse(e.data as string) as ServerMessage;
                if (msg.type === 'role-assigned') resolve(msg as ServerMessage & { type: 'role-assigned' });
              } catch (err) {
                reject(err);
              }
            });
          });
          await fresh.webSocketMessage(
            serverWs,
            JSON.stringify({ type: 'join', displayName: 'Late', userAgent: 'ua', clientId })
          );
          return reply;
        };

        const older = await joinThroughFreshRoom('c-late-1');
        await state.storage.put('session', withKey);
        const remembered = await joinThroughFreshRoom('c-late-2');
        return { older, remembered };
      });

      expect(late.older.notRecorded).toBeUndefined();
      expect(late.older.peers.some((p) => p.notRecorded)).toBe(false);
      // With the key back, the same guest is flagged again: the empty snapshot
      // above is the missing key, not a field nothing ever sets.
      expect(late.remembered.peers.find((p) => p.peerId === a.me.peerId)?.notRecorded).toBe(true);

      [h.ws, a.ws].forEach((w) => w.close());
    }, 15_000);

    it('does not wipe the list when a join creates the session again', async () => {
      const slug = 'pnr-keep-aaa';
      await seedRoom(slug, 'tok-pnr-keep');
      const h = await enter(slug, 'H', { hostToken: 'tok-pnr-keep' });
      const a = await enter(slug, 'A', { clientId: 'tab-alpha' });
      h.ws.send(JSON.stringify({ type: 'peer-recorded', peerId: a.me.peerId, recorded: false }));
      await until(() => ofType(a.heard, 'peer-recorded').length > 0);

      const stub = env.ROOM_DO.get(env.ROOM_DO.idFromName(slug));
      const late = await runInDurableObject(stub, async (_instance, state) => {
        // The state a Room is left in when an earlier insertSession threw: the
        // choice is stored, no session is open, so the next join creates one.
        const stored = (await state.storage.get<Record<string, unknown>>('session'))!;
        await state.storage.put('session', { ...stored, sessionId: null });

        const fresh = new Room(state, env);
        await new Promise((r) => setTimeout(r, 50));
        const beforeSockets = new Set(state.getWebSockets());
        const res = await fresh.fetch(
          new Request(`https://test/ws/r/${slug}`, { headers: { Upgrade: 'websocket' } })
        );
        const clientWs = res.webSocket!;
        clientWs.accept();
        const serverWs = state.getWebSockets().find((s) => !beforeSockets.has(s));
        if (!serverWs) throw new Error('expected a newly accepted socket');

        const reply = new Promise<ServerMessage & { type: 'role-assigned' }>((resolve, reject) => {
          clientWs.addEventListener('message', (e: MessageEvent) => {
            try {
              const msg = JSON.parse(e.data as string) as ServerMessage;
              if (msg.type === 'role-assigned') resolve(msg as ServerMessage & { type: 'role-assigned' });
            } catch (err) {
              reject(err);
            }
          });
        });
        await fresh.webSocketMessage(
          serverWs,
          JSON.stringify({ type: 'join', displayName: 'Late', userAgent: 'ua', clientId: 'tab-late' })
        );
        return reply;
      });

      expect(late.peers.find((p) => p.peerId === a.me.peerId)?.notRecorded).toBe(true);

      [h.ws, a.ws].forEach((w) => w.close());
    }, 15_000);
  });

  describe('recording countdown', () => {
    it("passes on only the host's countdown, to everyone else in the room", async () => {
      const slug = 'rcd-host-aaa';
      await seedRoom(slug, 'tok-rcd-host');
      const h = await enter(slug, 'H', { hostToken: 'tok-rcd-host' });
      const a = await enter(slug, 'A');
      const p = await enter(slug, 'P', { producer: true });

      a.ws.send(JSON.stringify({ type: 'recording-countdown', seconds: 3 }));
      p.ws.send(JSON.stringify({ type: 'recording-countdown', seconds: 3 }));
      await settle();
      for (const w of [h, a, p]) expect(ofType(w.heard, 'recording-countdown')).toEqual([]);

      h.ws.send(JSON.stringify({ type: 'recording-countdown', seconds: 3 }));
      await until(() => [a, p].every((w) => ofType(w.heard, 'recording-countdown').length > 0));
      await settle();
      for (const w of [a, p]) {
        expect(ofType(w.heard, 'recording-countdown')).toEqual([{ type: 'recording-countdown', seconds: 3 }]);
      }
      expect(ofType(h.heard, 'recording-countdown')).toEqual([]);

      [h.ws, a.ws, p.ws].forEach((w) => w.close());
    });

    it('drops a countdown that carries no number, and leaves the room not recording', async () => {
      const slug = 'rcd-ignr-aaa';
      await seedRoom(slug, 'tok-rcd-ignore');
      const h = await enter(slug, 'H', { hostToken: 'tok-rcd-ignore' });
      const a = await enter(slug, 'A');

      for (const seconds of ['3', null, undefined, {}]) {
        h.ws.send(JSON.stringify({ type: 'recording-countdown', seconds }));
      }
      // Too large for a number: it parses to Infinity.
      h.ws.send('{"type":"recording-countdown","seconds":1e999}');
      h.ws.send(JSON.stringify({ type: 'recording-countdown', seconds: 2 }));
      await until(() => ofType(a.heard, 'recording-countdown').length > 0);
      await settle();
      expect(ofType(a.heard, 'recording-countdown')).toEqual([{ type: 'recording-countdown', seconds: 2 }]);
      for (const w of [h, a]) expect(ofType(w.heard, 'error')).toEqual([]);

      // A cue starts nothing: someone who joins after it is not told the room is recording.
      const late = await enter(slug, 'L');
      expect(late.me.recording).toBe(false);

      [h.ws, a.ws, late.ws].forEach((w) => w.close());
    });
  });

  describe('a take whose host dropped out', () => {
    const cookieOf = (slug: string) => `host_token__${slug}=tok-${slug}`;

    /** A host, a guest and a producer, with a take running unless `take` is false. */
    async function room(slug: string, take = true) {
      await seedRoom(slug, `tok-${slug}`);
      const h = await enter(slug, 'H', {}, cookieOf(slug));
      const a = await enter(slug, 'A');
      const p = await enter(slug, 'P', { producer: true });
      if (take) {
        h.ws.send(started('r-gone'));
        await until(() => [a, p].every((w) => ofType(w.heard, 'recording-started').length > 0));
      }
      return { h, a, p };
    }

    it('says with peer-left that the take ended, and sends no stop', async () => {
      const { h, a, p } = await room('hdr-last-aaa');
      h.ws.close();
      await until(() => [a, p].every((w) => ofType(w.heard, 'peer-left').length > 0));
      await settle();
      for (const w of [a, p]) {
        expect(ofType(w.heard, 'peer-left')).toEqual([
          expect.objectContaining({ role: 'host', peerId: h.me.peerId, recordingEnded: true }),
        ]);
        expect(ofType(w.heard, 'recording-stop')).toEqual([]);
      }
      [a.ws, p.ws].forEach((w) => w.close());
    });

    it('says nothing of it for a host that was replaced, while the new host socket is up', async () => {
      const slug = 'hdr-repl-aaa';
      const { h, a } = await room(slug);
      // The cookie proves the host at connect, and that replaces the old socket.
      const second = await openWs(slug, cookieOf(slug));
      await until(() => ofType(a.heard, 'peer-left').length > 0);
      expect(ofType(a.heard, 'peer-left').map((m) => m.peerId)).toEqual([h.me.peerId]);
      expect(ofType(a.heard, 'peer-left')[0]).not.toHaveProperty('recordingEnded');

      const assigned = waitForRoleAssigned(second);
      second.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua' }));
      expect((await assigned).recording).toBe(true);
      // The take is still the room's, so the drop of its last host ends it.
      second.close();
      await until(() => ofType(a.heard, 'peer-left').length > 1);
      expect(ofType(a.heard, 'peer-left')[1]).toHaveProperty('recordingEnded', true);
      a.ws.close();
    });

    it('says nothing of it when no take runs, or when a guest leaves during one', async () => {
      const idle = await room('hdr-idle-aaa', false);
      idle.h.ws.close();
      await until(() => ofType(idle.a.heard, 'peer-left').length > 0);
      expect(ofType(idle.a.heard, 'peer-left')[0]).not.toHaveProperty('recordingEnded');

      const running = await room('hdr-gues-aaa');
      running.a.ws.close();
      await until(() => ofType(running.p.heard, 'peer-left').length > 0);
      expect(ofType(running.p.heard, 'peer-left')[0]).not.toHaveProperty('recordingEnded');
      [idle.a, idle.p, running.h, running.p].forEach((w) => w.ws.close());
    });

    /** Connect with the host cookie, and wait until `watcher` has heard that the old host left. */
    async function replaceHost(slug: string, watcher: { heard: ServerMessage[] }) {
      const ws = await openWs(slug, cookieOf(slug));
      const heard = collect(ws);
      const gone = waitForClose(ws);
      await until(() => ofType(watcher.heard, 'peer-left').length > 0);
      expect(ofType(watcher.heard, 'peer-left')).toHaveLength(1);
      expect(ofType(watcher.heard, 'peer-left')[0]).not.toHaveProperty('recordingEnded');
      return { ws, heard, gone };
    }

    const sendJoin = (ws: WebSocket, extra: Record<string, unknown> = {}) =>
      ws.send(JSON.stringify({ type: 'join', displayName: 'H', userAgent: 'ua', ...extra }));

    const endings = (w: { heard: ServerMessage[] }) => ofType(w.heard, 'peer-left').filter((m) => m.recordingEnded);

    const sessionRow = (slug: string) =>
      env.DB.prepare('SELECT ended_at, end_reason FROM sessions WHERE room_slug = ?')
        .bind(slug)
        .first<{ ended_at: number | null; end_reason: string | null }>();

    /** Each was told once that the host is gone with its take, and nobody was sent a stop. */
    const toldTakeEnded = (people: Array<{ heard: ServerMessage[] }>) => {
      for (const w of people) {
        expect(endings(w)).toEqual([expect.objectContaining({ role: 'host', recordingEnded: true })]);
        expect(ofType(w.heard, 'recording-stop')).toEqual([]);
      }
    };

    it('ends the take when the socket that replaced the host is refused for an invalid join', async () => {
      const slug = 'hdr-invl-aaa';
      const { a, p } = await room(slug);
      const next = await replaceHost(slug, a);
      sendJoin(next.ws, { displayName: 7 });
      expect((await next.gone).code).toBe(4005);
      await settle();

      toldTakeEnded([a, p]);
      const late = await enter(slug, 'L');
      expect(late.me.recording).toBe(false);
      [a, p, late].forEach((w) => w.ws.close());
    });

    it('seats a host whose dropped connection lost its seat to a newcomer, as one person too many', async () => {
      const slug = 'hdr-back-aaa';
      const { h, a, p } = await room(slug);
      const b = await enter(slug, 'B');
      const c = await enter(slug, 'C');
      h.ws.close();
      await until(() => endings(a).length > 0);
      const d = await enter(slug, 'D');

      const back = await openWs(slug, cookieOf(slug));
      const answer = Promise.race([waitForRoleAssigned(back), waitForClose(back)]);
      sendJoin(back);
      expect(await answer).toMatchObject({ role: 'host' });

      // The extra seat is the host's alone.
      const late = await openWs(slug);
      const refused = waitForClose(late);
      sendJoin(late);
      expect(await refused).toEqual({ code: 4001, reason: 'room_full' });
      [a, b, c, d, p].forEach((w) => w.ws.close());
      back.close();
    });

    it('keeps the seat of a guest whose page reconnects while the host is one too many, and gives nobody another', async () => {
      const slug = 'hdr-keep-aaa';
      const { h, a, p } = await room(slug);
      const b = await enter(slug, 'B', { clientId: 'tab-b' });
      const c = await enter(slug, 'C');
      h.ws.close();
      await until(() => endings(a).length > 0);
      const d = await enter(slug, 'D');
      const comp = await enter(slug, 'S', { companion: true, clientId: 'tab-s' });
      const back = await enter(slug, 'H', {}, cookieOf(slug));

      const answerTo = async (clientId: string) => {
        const ws = await openWs(slug);
        const answer = Promise.race([waitForRoleAssigned(ws), waitForClose(ws)]);
        ws.send(JSON.stringify({ type: 'join', displayName: 'X', userAgent: 'ua', clientId }));
        return { ws, answer: await answer };
      };
      const again = await answerTo('tab-b');
      expect(again.answer).toMatchObject({ role: 'guest', peerCount: 7 });

      const full = { code: 4001, reason: 'room_full' };
      expect((await answerTo('tab-x')).answer).toEqual(full);
      // It held no recorded seat, so it brings none along.
      expect((await answerTo('tab-s')).answer).toEqual(full);
      [a, b, c, d, p, comp, back, again].forEach((w) => w.ws.close());
    });

    it('seats the socket that replaced the host when its seat was taken, and the take goes on', async () => {
      const slug = 'hdr-full-aaa';
      const { a, p } = await room(slug);
      const b = await enter(slug, 'B');
      const c = await enter(slug, 'C');
      const next = await replaceHost(slug, a);
      const d = await enter(slug, 'D');
      const answer = Promise.race([waitForRoleAssigned(next.ws), next.gone]);
      sendJoin(next.ws);
      expect(await answer).toMatchObject({ role: 'host', recording: true });
      await settle();

      expect([a, b, c, d, p].flatMap(endings)).toEqual([]);
      [a, b, c, d, p].forEach((w) => w.ws.close());
      next.ws.close();
    });

    it('ends the take when the socket that replaced the host joins as a producer', async () => {
      const slug = 'hdr-prod-aaa';
      const { a, p } = await room(slug);
      const next = await replaceHost(slug, a);
      const assigned = waitForRoleAssigned(next.ws);
      sendJoin(next.ws, { producer: true });
      expect(await assigned).toMatchObject({ role: 'producer', recording: false });
      await settle();

      toldTakeEnded([a, p]);
      const late = await enter(slug, 'L');
      expect(late.me.recording).toBe(false);
      [a, p, late].forEach((w) => w.ws.close());
      await until(() => ofType(next.heard, 'peer-left').length === 3);
      next.ws.close();
      await until(async () => (await sessionRow(slug))?.ended_at != null);
      expect((await sessionRow(slug))?.end_reason).toBe('guest-left');
    });

    it('says it once when that socket is also refused, because both unrecorded slots are taken', async () => {
      const slug = 'hdr-prod-bbb';
      const { a, p } = await room(slug);
      const q = await enter(slug, 'Q', { producer: true });
      const next = await replaceHost(slug, a);
      sendJoin(next.ws, { producer: true });
      expect((await next.gone).code).toBe(4001);
      await settle();

      toldTakeEnded([a, p, q]);
      expect((await sessionRow(slug))?.ended_at).toBeNull();
      const late = await enter(slug, 'L');
      expect(late.me.recording).toBe(false);
      [a, p, q, late].forEach((w) => w.ws.close());
    });

    it('ends the call when a host alone in a locked room is replaced by a socket that asks to be a producer', async () => {
      const slug = 'hdr-lock-aaa';
      await seedRoom(slug, `tok-${slug}`);
      const h = await enter(slug, 'H', {}, cookieOf(slug));
      h.ws.send(JSON.stringify({ type: 'room-access', locked: true }));
      await until(() => ofType(h.heard, 'room-access').some((m) => m.locked));
      const next = await openWs(slug, cookieOf(slug));
      const gone = waitForClose(next);
      await settle();
      sendJoin(next, { producer: true });
      expect(await gone).toEqual({ code: 4008, reason: 'locked' });
      await until(async () => (await sessionRow(slug))?.ended_at != null);
      await settle();

      expect((await sessionRow(slug))?.end_reason).toBe('host-left');
      expect(await storedSession(slug)).toMatchObject({ sessionId: null, locked: false });
    });

    // The first try made it a producer; that it held the host's place is kept until it is seated.
    it('ends the call when that socket is refused only after five wrong passcodes', async () => {
      const slug = 'hdr-pass-aaa';
      await seedRoom(slug, `tok-${slug}`);
      const h = await enter(slug, 'H', {}, cookieOf(slug));
      h.ws.send(JSON.stringify({ type: 'room-access', passcode: 'right-one' }));
      await until(() => ofType(h.heard, 'room-access').some((m) => m.passcode));
      const next = await openWs(slug, cookieOf(slug));
      const heard = collect(next);
      const gone = waitForClose(next);
      await settle();
      for (let i = 1; i <= 5; i++) {
        sendJoin(next, { producer: true, passcode: 'wrong-one' });
        if (i < 5) await until(() => ofType(heard, 'door').length === i);
      }
      expect(await gone).toEqual({ code: 4008, reason: 'passcode' });
      await until(async () => (await sessionRow(slug))?.ended_at != null);
      await settle();

      expect((await sessionRow(slug))?.end_reason).toBe('host-left');
      expect((await storedSession(slug))?.sessionId).toBeNull();
    });

    it('ends the take when the socket that replaced the host closes without joining', async () => {
      const slug = 'hdr-drop-aaa';
      const { a, p } = await room(slug);
      const next = await replaceHost(slug, a);
      next.ws.close();
      await until(() => ofType(a.heard, 'peer-left').length > 1);
      await settle();

      toldTakeEnded([a, p]);
      const late = await enter(slug, 'L');
      expect(late.me.recording).toBe(false);
      [a, p, late].forEach((w) => w.ws.close());
    });

    it.each([
      ['an invalid join', 'hdr-quie-aaa', { displayName: 7 }, 4005],
      ['a full room', 'hdr-quie-bbb', { producer: true }, 4001],
    ])('announces nobody twice when no take runs and the socket is refused for %s', async (_, slug, extra, code) => {
      const { h, a, p } = await room(slug, false);
      const q = await enter(slug, 'Q', { producer: true });
      const next = await replaceHost(slug, a);
      sendJoin(next.ws, extra);
      expect((await next.gone).code).toBe(code);
      await settle();

      for (const w of [a, p, q]) {
        expect(ofType(w.heard, 'peer-left')).toEqual([
          { type: 'peer-left', role: 'host', reason: 'disconnect', peerId: h.me.peerId },
        ]);
      }
      [a, p, q].forEach((w) => w.ws.close());
    });

    it('ends the call when a host alone in the room is replaced by a socket that is refused', async () => {
      const slug = 'hdr-lone-aaa';
      await seedRoom(slug, `tok-${slug}`);
      await enter(slug, 'H', {}, cookieOf(slug));
      const next = await openWs(slug, cookieOf(slug));
      const gone = waitForClose(next);
      await settle();
      expect((await sessionRow(slug))?.ended_at).toBeNull();
      sendJoin(next, { displayName: 7 });
      expect((await gone).code).toBe(4005);
      await until(async () => (await sessionRow(slug))?.ended_at != null);
      await settle();

      expect((await sessionRow(slug))?.end_reason).toBe('host-left');
      expect((await storedSession(slug))?.sessionId).toBeNull();
    });

    it('keeps the call open when the refused socket leaves two producers in the room', async () => {
      const slug = 'hdr-lone-bbb';
      await seedRoom(slug, `tok-${slug}`);
      await enter(slug, 'H', {}, cookieOf(slug));
      const p = await enter(slug, 'P', { producer: true });
      const q = await enter(slug, 'Q', { producer: true });
      const next = await replaceHost(slug, p);
      sendJoin(next.ws, { producer: true });
      expect((await next.gone).code).toBe(4001);
      await settle();

      expect((await sessionRow(slug))?.ended_at).toBeNull();
      expect((await storedSession(slug))?.sessionId).not.toBeNull();
      [p, q].forEach((w) => w.ws.close());
    });

    // The old host's own close is still being written while the new socket is refused.
    describe('while the old host is still being written out', () => {
      const held = 'UPDATE participants';
      const take = { type: 'recording-started', recordingId: 'r-slow', kind: 'camera', filename: 'host_slow.mp4' };

      async function lateProducer(slow: SlowRoom) {
        const late = await slow.open();
        await late.join({ producer: true });
        await until(() => ofType(late.heard, 'role-assigned').length > 0);
        return ofType(late.heard, 'role-assigned')[0]!;
      }

      it('keeps the take when a camera host is promoted into a microphone-only room of four guests', async () => {
        const slug = 'hds-toke-aaa';
        const hostToken = `tok-${slug}`;
        await seedRoom(slug, hostToken);
        await withSlowWrites(slug, held, async (slow) => {
          const h = await slow.open();
          await h.join({ hostToken, audioOnly: true });
          const guests: SlowSocket[] = [];
          for (let i = 0; i < 4; i++) {
            const g = await slow.open();
            await g.join({ audioOnly: true });
            guests.push(g);
          }
          await h.say(take);

          const next = await slow.open();
          const answered = next.join({ hostToken });
          await until(() => ofType(next.heard, 'role-assigned').length + next.codes.length > 0);
          expect(slow.done(held)).toBe(0);
          slow.release();
          await answered;
          await until(() => guests.every((g) => ofType(g.heard, 'peer-left').length > 0));
          await settle();

          expect(next.codes).toEqual([]);
          expect(ofType(next.heard, 'role-assigned')).toEqual([
            expect.objectContaining({ role: 'host', recording: true }),
          ]);
          expect(guests.flatMap(endings)).toEqual([]);
          expect((await lateProducer(slow)).recording).toBe(true);
        });
      });

      it.each([
        ['is refused for an invalid join', 'hds-cook-aaa', { displayName: 7 }],
        ['joins as a producer', 'hds-cook-bbb', { producer: true }],
      ])('ends the take once when the socket that came by cookie %s', async (_, slug, extra) => {
        await seedRoom(slug, `tok-${slug}`);
        await withSlowWrites(slug, held, async (slow) => {
          const h = await slow.open(cookieOf(slug));
          await h.join();
          const g = await slow.open();
          await g.join();
          await h.say(take);

          const next = await slow.open(cookieOf(slug));
          const answered = next.join(extra);
          await settle();
          expect(slow.begun(held)).toBe(1);
          expect(slow.done(held)).toBe(0);
          // Before the release: afterwards the old host's own close stores it too.
          expect((await slow.stored())?.recording).toBe(false);
          slow.release();
          await answered;
          await settle();

          toldTakeEnded([g]);
          expect((await lateProducer(slow)).recording).toBe(false);
        });
      });

      it('keeps the lock and the removed tab when a stranger is refused before the host is back', async () => {
        const slug = 'hds-lock-aaa';
        await seedRoom(slug, `tok-${slug}`);
        await withSlowWrites(slug, held, async (slow) => {
          const h = await slow.open(cookieOf(slug));
          await h.join();
          const b = await slow.open();
          await b.join({ clientId: 'tab-b' });
          await until(() => ofType(b.heard, 'role-assigned').length > 0);
          const removing = h.say({ type: 'peer-remove', peerId: ofType(b.heard, 'role-assigned')[0]!.peerId });
          await until(() => slow.begun(held) === 1);
          await h.say({ type: 'room-access', locked: true });
          const dropping = h.drop();
          await until(() => slow.begun(held) === 2);

          const stranger = await slow.open();
          const refused = stranger.join({ clientId: 'tab-x' });
          await until(() => stranger.codes.length > 0);
          expect(stranger.codes).toEqual([4008]);
          const back = await slow.open(cookieOf(slug));
          await back.join();
          expect(slow.done(held)).toBe(0);
          slow.release();
          await Promise.all([removing, dropping, refused]);
          await settle();

          expect(await slow.stored()).toMatchObject({ locked: true, removed: ['tab-b'] });
          const again = await slow.open();
          await again.join({ clientId: 'tab-b' });
          await until(() => again.codes.length > 0);
          expect(again.codes).toEqual([4007]);
          const rows = await env.DB.prepare('SELECT ended_at FROM sessions WHERE room_slug = ?').bind(slug).all();
          expect(rows.results).toEqual([{ ended_at: null }]);
          await back.drop();
        });
      });
    });

    it.each([
      ['is refused', 'hdr-wake-aaa', true],
      ['closes without a join', 'hdr-wake-bbb', false],
    ])('keeps the stored call after a restart when a stranger %s', async (_, slug, joins) => {
      await seedRoom(slug, `tok-${slug}`);
      const stored = {
        sessionId: `s-${slug}`,
        recording: false,
        recordingCount: 0,
        notRecorded: ['tab-n'],
        removed: ['tab-r'],
        locked: true,
        admitted: ['tab-n'],
      };
      await runInDurableObject(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)), (_instance, state) =>
        state.storage.put('session', stored)
      );
      // A Room made over that storage, with nobody connected; no write is held back.
      await withSlowWrites(slug, 'no write', async (slow) => {
        const stranger = await slow.open();
        if (joins) {
          await stranger.join({ clientId: 'tab-x' });
          await until(() => stranger.codes.length > 0);
          expect(stranger.codes).toEqual([4008]);
        } else {
          await stranger.drop();
        }
        expect(await slow.stored()).toEqual(stored);
      });
    });
  });

  describe('a person who joins while the last call is still being written as ended', () => {
    const held = 'UPDATE sessions SET ended_at';

    /** Guest A was alone and left, its call is not written as ended yet, and guest B is seated. */
    async function joinDuringTheEnd(slow: SlowRoom) {
      const a = await slow.open();
      await a.join({ clientId: 'tab-a' });
      const first = (await slow.stored())!.sessionId;
      expect(first).not.toBeNull();
      const ended = a.drop();
      await until(() => slow.begun(held) > 0);
      const b = await slow.open();
      await b.join({ clientId: 'tab-b' });
      await until(() => ofType(b.heard, 'role-assigned').length > 0);
      expect(slow.done(held)).toBe(0);
      slow.release();
      await ended;
      return { first, b };
    }

    it('is remembered, in a call of its own', async () => {
      const slug = 'end-join-aaa';
      await seedRoom(slug, `tok-${slug}`);
      await withSlowWrites(slug, held, async (slow) => {
        const { first } = await joinDuringTheEnd(slow);
        const stored = await slow.stored();
        expect(stored?.admitted).toEqual(['tab-b']);
        expect(stored?.sessionId).toEqual(expect.any(String));
        expect(stored?.sessionId).not.toBe(first);

        const rows = await env.DB.prepare('SELECT id, ended_at, end_reason FROM sessions WHERE room_slug = ?')
          .bind(slug)
          .all<{ id: string; ended_at: number | null; end_reason: string | null }>();
        expect(rows.results).toHaveLength(2);
        expect(rows.results.find((r) => r.id === first)).toMatchObject({
          ended_at: expect.any(Number),
          end_reason: 'guest-left',
        });
        expect(rows.results.find((r) => r.id === stored?.sessionId)?.ended_at).toBeNull();
      });
    });

    it('can come back after the host has locked the room', async () => {
      const slug = 'end-join-bbb';
      const hostToken = `tok-${slug}`;
      await seedRoom(slug, hostToken);
      await withSlowWrites(slug, held, async (slow) => {
        await joinDuringTheEnd(slow);
        const h = await slow.open();
        await h.join({ hostToken });
        await h.say({ type: 'room-access', locked: true });
        const back = await slow.open();
        await back.join({ clientId: 'tab-b' });
        await settle();
        expect(back.codes).toEqual([]);
        expect(ofType(back.heard, 'role-assigned')).toHaveLength(1);
      });
    });
  });

  describe('joins and closes while a call is being written', () => {
    const sessionsOf = async (slug: string) =>
      (
        await env.DB.prepare('SELECT id, ended_at FROM sessions WHERE room_slug = ?')
          .bind(slug)
          .all<{ id: string; ended_at: number | null }>()
      ).results;

    const participantsOf = async (slug: string) =>
      (
        await env.DB.prepare(
          'SELECT p.role, p.left_at FROM participants p JOIN sessions s ON s.id = p.session_id WHERE s.room_slug = ?'
        )
          .bind(slug)
          .all<{ role: string; left_at: number | null }>()
      ).results;

    const seated = (w: SlowSocket) => ofType(w.heard, 'role-assigned').length > 0;

    it('makes one call of four people who join an empty room together', async () => {
      const slug = 'one-call-aaa';
      const hostToken = `tok-${slug}`;
      await seedRoom(slug, hostToken);
      await withSlowWrites(slug, 'INSERT INTO sessions', async (slow) => {
        const people: SlowSocket[] = [];
        for (let i = 0; i < 4; i++) people.push(await slow.open());
        const joins = people.map((w, i) => w.join(i === 0 ? { hostToken } : {}));
        // Released only once all four are past it: earlier, they need not meet.
        await until(() => slow.done('UPDATE rooms SET expires_at') === 4);
        await settle();
        slow.release();
        await Promise.all(joins);
        await until(() => people.every(seated));

        expect(people.every(seated)).toBe(true);
        expect(await sessionsOf(slug)).toHaveLength(1);
        expect(await participantsOf(slug)).toHaveLength(4);
      });
    });

    it('ends the call of a lone person who closes while its row is written', async () => {
      const slug = 'one-gone-aaa';
      await seedRoom(slug, `tok-${slug}`);
      await withSlowWrites(slug, 'INSERT INTO sessions', async (slow) => {
        const a = await slow.open();
        const joining = a.join();
        await until(() => slow.begun('INSERT INTO sessions') > 0);
        await a.drop();
        slow.release();
        await joining;

        expect(await sessionsOf(slug)).toEqual([{ id: expect.any(String), ended_at: expect.any(Number) }]);
        expect((await slow.stored())?.sessionId).toBeNull();
        expect(await participantsOf(slug)).toEqual([]);
      });
    });

    it('keeps the call for a second person when the first closes while its row is written', async () => {
      const slug = 'one-scnd-aaa';
      await seedRoom(slug, `tok-${slug}`);
      await withSlowWrites(slug, 'INSERT INTO sessions', async (slow) => {
        const a = await slow.open();
        const b = await slow.open();
        const joins = [a.join(), b.join()];
        await until(() => slow.done('UPDATE rooms SET expires_at') === 2);
        await settle();
        await a.drop();
        slow.release();
        await Promise.all(joins);
        await until(() => seated(b));

        expect(ofType(b.heard, 'role-assigned')).toEqual([expect.objectContaining({ peerCount: 1, peers: [] })]);
        expect(await sessionsOf(slug)).toEqual([{ id: expect.any(String), ended_at: null }]);
        expect(await participantsOf(slug)).toEqual([{ role: 'guest', left_at: null }]);
      });
    });

    it('keeps the call for a host who has connected by cookie and not joined yet', async () => {
      const slug = 'one-cook-aaa';
      await seedRoom(slug, `tok-${slug}`);
      await withSlowWrites(slug, 'INSERT INTO sessions', async (slow) => {
        const a = await slow.open();
        const joining = a.join();
        await until(() => slow.begun('INSERT INTO sessions') > 0);
        const h = await slow.open(`host_token__${slug}=tok-${slug}`);
        await a.drop();
        slow.release();
        await joining;

        const [session, ...more] = await sessionsOf(slug);
        expect(more).toEqual([]);
        expect(session?.ended_at).toBeNull();
        expect((await slow.stored())?.sessionId).toBe(session?.id);
        await h.drop();
      });
    });

    it('ends the call of a lone person who closes while the room is marked as used', async () => {
      const slug = 'one-mark-aaa';
      await seedRoom(slug, `tok-${slug}`);
      await withSlowWrites(slug, 'UPDATE rooms SET consumed', async (slow) => {
        const a = await slow.open();
        const joining = a.join();
        await until(() => slow.begun('UPDATE rooms SET consumed') > 0);
        await a.drop();
        slow.release();
        await joining;

        expect(await sessionsOf(slug)).toEqual([{ id: expect.any(String), ended_at: expect.any(Number) }]);
        expect(await participantsOf(slug)).toEqual([]);
      });
    });

    it('seats a second person when the first closes while the room is marked as used', async () => {
      const slug = 'one-mark-bbb';
      await seedRoom(slug, `tok-${slug}`);
      await withSlowWrites(slug, 'UPDATE rooms SET consumed', async (slow) => {
        const a = await slow.open();
        const b = await slow.open();
        const joins = [a.join(), b.join()];
        await until(() => slow.begun('UPDATE rooms SET consumed') > 0);
        await settle();
        await a.drop();
        slow.release();
        await Promise.all(joins);
        await until(() => seated(b));

        expect(ofType(b.heard, 'role-assigned')).toHaveLength(1);
        expect((await sessionsOf(slug)).filter((row) => row.ended_at === null)).toHaveLength(1);
        expect((await participantsOf(slug)).filter((row) => row.left_at === null)).toHaveLength(1);
      });
    });

    it('writes when a person left who closed while their own row was written, and announces them to nobody', async () => {
      const slug = 'one-part-aaa';
      const hostToken = `tok-${slug}`;
      await seedRoom(slug, hostToken);
      const h = await enter(slug, 'H', { hostToken });
      await withSlowWrites(slug, 'INSERT INTO participants', async (slow) => {
        const a = await slow.open();
        const joining = a.join();
        await until(() => slow.begun('INSERT INTO participants') > 0);
        await a.drop();
        expect(slow.done('UPDATE participants')).toBe(1);
        slow.release();
        await joining;
      });
      await settle();

      expect((await participantsOf(slug)).find((row) => row.role === 'guest')).toEqual({
        role: 'guest',
        left_at: expect.any(Number),
      });
      expect(ofType(h.heard, 'peer-joined')).toEqual([]);
      h.ws.close();
    });

    it('starts no call for a person who closes before there is one', async () => {
      const slug = 'one-none-aaa';
      await seedRoom(slug, `tok-${slug}`);
      await withSlowWrites(slug, 'UPDATE rooms SET expires_at', async (slow) => {
        const a = await slow.open();
        const joining = a.join();
        await until(() => slow.begun('UPDATE rooms SET expires_at') > 0);
        await a.drop();
        slow.release();
        await joining;

        expect(await sessionsOf(slug)).toEqual([]);
      });
    });
  });

  describe('a Present-only page in the host\'s own browser', () => {
    const present = { companion: true, clientId: 'tab-p' };

    const closesOf = (ws: WebSocket) => {
      const codes: number[] = [];
      ws.addEventListener('close', (e) => codes.push(e.code));
      return codes;
    };

    /** A host with a take running and a guest. The host came by cookie, or with the token in its join. */
    async function recordingRoom(slug: string, by: 'cookie' | 'token') {
      const hostToken = `tok-${slug}`;
      const cookie = `host_token__${slug}=${hostToken}`;
      await seedRoom(slug, hostToken);
      const asHost = { clientId: 'tab-h', ...(by === 'token' ? { hostToken } : {}) };
      const h = await enter(slug, 'H', asHost, by === 'cookie' ? cookie : undefined);
      const closed = closesOf(h.ws);
      const g = await enter(slug, 'G', { clientId: 'tab-g' });
      h.ws.send(started(`r-${slug}`));
      await until(() => ofType(g.heard, 'recording-started').length > 0);
      return { h, g, closed, hostToken, cookie };
    }

    it.each([
      ['by cookie', 'prs-cook-aaa', 'cookie'],
      ['with the token', 'prs-toke-aaa', 'token'],
    ] as const)('leaves the recording host alone when the host came %s', async (_, slug, by) => {
      const { h, g, closed, hostToken, cookie } = await recordingRoom(slug, by);
      const s = await enter(slug, 'S', { ...present, hostToken }, by === 'cookie' ? cookie : undefined, '?present=1');
      await settle();

      expect(closed).toEqual([]);
      expect(s.me).toMatchObject({ role: 'guest', recording: true });
      expect(ofType(h.heard, 'peer-joined').at(-1)).toMatchObject({
        peerId: s.me.peerId,
        role: 'guest',
        companion: true,
      });
      expect(ofType(g.heard, 'peer-left')).toEqual([]);
      const late = await enter(slug, 'L');
      expect(late.me.recording).toBe(true);
      [h, g, s, late].forEach((w) => w.ws.close());
    });

    it('still replaces the host when the parameter is not exactly 1', async () => {
      const { closed, cookie } = await recordingRoom('prs-zero-aaa', 'cookie');
      const second = await openWs('prs-zero-aaa', cookie, '?present=0');
      await until(() => closed.length > 0);
      expect(closed).toEqual([4006]);
      second.close();
    });

    it('is a producer when it asks for both, and leaves the host alone', async () => {
      const slug = 'prs-both-aaa';
      const { h, g, closed, hostToken, cookie } = await recordingRoom(slug, 'cookie');
      const s = await enter(slug, 'S', { producer: true, companion: true, hostToken }, cookie, '?producer=1&present=1');
      await settle();
      expect(s.me.role).toBe('producer');
      expect(closed).toEqual([]);
      [h, g, s].forEach((w) => w.ws.close());
    });

    it('is the host when the room has no other, and its take reaches a later guest', async () => {
      const slug = 'prs-only-aaa';
      const hostToken = `tok-${slug}`;
      await seedRoom(slug, hostToken);
      const s = await enter(slug, 'S', { ...present, hostToken }, `host_token__${slug}=${hostToken}`, '?present=1');
      expect(s.me.role).toBe('host');
      s.ws.send(started('r-prs-only'));
      await until(async () => (await storedSession(slug))?.recording === true);
      const g = await enter(slug, 'G');
      expect(g.me.recording).toBe(true);
      [s, g].forEach((w) => w.ws.close());
    });

    it('comes back as the host of its own take while its old socket is still open', async () => {
      const slug = 'prs-back-aaa';
      const hostToken = `tok-${slug}`;
      await seedRoom(slug, hostToken);
      const old = await enter(slug, 'S', { ...present, hostToken }, undefined, '?present=1');
      const gone = waitForClose(old.ws);
      const g = await enter(slug, 'G');
      old.ws.send(started('r-prs-back'));
      await until(() => ofType(g.heard, 'recording-started').length > 0);

      const back = await enter(slug, 'S', { ...present, hostToken });
      expect((await gone).code).toBe(4006);
      expect(back.me).toMatchObject({ role: 'host', recording: true });
      await settle();
      expect(ofType(g.heard, 'peer-left').filter((m) => m.recordingEnded)).toEqual([]);
      [back, g].forEach((w) => w.ws.close());
    });

    it('leaves the recording host alone in a copy of the host\'s tab, also when either comes back', async () => {
      const slug = 'prs-copy-aaa';
      const { g, closed, hostToken, cookie } = await recordingRoom(slug, 'cookie');
      const asCopy = { companion: true, clientId: 'tab-h', hostToken };
      const copy = await enter(slug, 'S', asCopy, cookie, '?present=1');
      const copyClosed = closesOf(copy.ws);
      await settle();
      expect(closed).toEqual([]);
      expect(copy.me).toMatchObject({ role: 'guest', recording: true });

      const host = await enter(slug, 'H', { clientId: 'tab-h' }, cookie);
      const hostClosed = closesOf(host.ws);
      await settle();
      expect(host.me).toMatchObject({ role: 'host', recording: true });
      expect(closed).toEqual([4006]);
      expect(copyClosed).toEqual([]);

      const copyBack = await enter(slug, 'S', asCopy, cookie, '?present=1');
      await settle();
      expect(copyBack.me).toMatchObject({ role: 'guest', recording: true });
      expect(copyClosed).toEqual([4006]);
      expect(hostClosed).toEqual([]);
      expect(ofType(g.heard, 'peer-left').filter((m) => m.recordingEnded)).toEqual([]);
      [g, host, copyBack].forEach((w) => w.ws.close());
    });

    it.each([
      ['by cookie', 'prs-copy-bbb', 'cookie'],
      ['with the token', 'prs-copy-ccc', 'token'],
    ] as const)('keeps its own take beside a copy of itself, also when it comes back %s', async (_, slug, by) => {
      const hostToken = `tok-${slug}`;
      const cookie = by === 'cookie' ? `host_token__${slug}=${hostToken}` : undefined;
      await seedRoom(slug, hostToken);
      const s = await enter(slug, 'S', { ...present, hostToken }, cookie, '?present=1');
      const closed = closesOf(s.ws);
      const g = await enter(slug, 'G', { clientId: 'tab-g' });
      s.ws.send(started(`r-${slug}`));
      await until(() => ofType(g.heard, 'recording-started').length > 0);

      const copy = await enter(slug, 'S', { ...present, hostToken }, cookie, '?present=1');
      const copyClosed = closesOf(copy.ws);
      await settle();
      expect(closed).toEqual([]);
      expect(copy.me).toMatchObject({ role: 'guest', recording: true });

      const back = await enter(slug, 'S', { ...present, hostToken }, cookie);
      await settle();
      expect(back.me).toMatchObject({ role: 'host', recording: true });
      expect(closed).toEqual([4006]);
      expect(copyClosed).toEqual([]);
      expect(ofType(g.heard, 'peer-left').filter((m) => m.recordingEnded)).toEqual([]);
      [g, copy, back].forEach((w) => w.ws.close());
    });

    it.each([
      ['by cookie', 'prs-retu-aaa', 'cookie'],
      ['with the token', 'prs-retu-bbb', 'token'],
    ] as const)('is the host again after another host page joined while it was gone, back %s', async (_, slug, by) => {
      const hostToken = `tok-${slug}`;
      const cookie = `host_token__${slug}=${hostToken}`;
      await seedRoom(slug, hostToken);
      const s = await enter(slug, 'S', { ...present, hostToken }, cookie, '?present=1');
      const g = await enter(slug, 'G', { clientId: 'tab-g' });
      s.ws.send(started(`r-${slug}`));
      await until(() => ofType(g.heard, 'recording-started').length > 0);
      s.ws.close();
      await until(() => ofType(g.heard, 'peer-left').length > 0);
      const other = await enter(slug, 'H', { clientId: 'tab-h' }, cookie);
      const otherClosed = closesOf(other.ws);

      const back = await enter(slug, 'S', { ...present, hostToken }, by === 'cookie' ? cookie : undefined);
      await settle();
      expect(back.me.role).toBe('host');
      expect(otherClosed).toEqual([4006]);
      [g, back].forEach((w) => w.ws.close());
    });

    it.each([
      ['by cookie', 'prs-full-aaa', 'cookie'],
      ['with the token', 'prs-full-bbb', 'token'],
    ] as const)('is the host again when both unrecorded places are taken, back %s', async (_, slug, by) => {
      const hostToken = `tok-${slug}`;
      const cookie = `host_token__${slug}=${hostToken}`;
      await seedRoom(slug, hostToken);
      const s = await enter(slug, 'S', { ...present, hostToken }, cookie, '?present=1');
      const g = await enter(slug, 'G', { clientId: 'tab-g' });
      s.ws.close();
      await until(() => ofType(g.heard, 'peer-left').length > 0);
      const other = await enter(slug, 'H', { clientId: 'tab-h' }, cookie);
      const otherClosed = closesOf(other.ws);
      other.ws.send(started(`r-${slug}`));
      await until(() => ofType(g.heard, 'recording-started').length > 0);
      const prod = await enter(slug, 'P', { producer: true, clientId: 'tab-prod' }, undefined, '?producer=1');
      const comp = await enter(slug, 'C', { companion: true, clientId: 'tab-c' }, undefined, '?present=1');

      const back = await openWs(slug, by === 'cookie' ? cookie : undefined);
      const backClosed = closesOf(back);
      const backResult = waitForRoleOrClose(back);
      back.send(
        JSON.stringify({
          type: 'join',
          displayName: 'S',
          userAgent: 'ua',
          ...present,
          ...(by === 'token' ? { hostToken } : {}),
        })
      );
      const res = await backResult;
      await settle();
      expect(res.kind === 'role-assigned' ? res.msg.role : res).toBe('host');
      expect(otherClosed).toEqual([4006]);
      expect(backClosed).toEqual([]);
      if (res.kind === 'role-assigned') {
        expect(res.msg.peers.filter((peer) => peer.role === 'host')).toEqual([]);
      }
      const hosts = await runInDurableObject(env.ROOM_DO.get(env.ROOM_DO.idFromName(slug)), (_i, state) =>
        state.getWebSockets().filter((ws) => {
          const a = ws.deserializeAttachment() as { role: string; left?: boolean };
          return !a.left && a.role === 'host';
        }).length
      );
      expect(hosts).toBe(1);

      const third = await openWs(slug, undefined, by === 'cookie' ? '?producer=1' : '?present=1');
      const thirdResult = waitForRoleOrClose(third);
      third.send(
        JSON.stringify({
          type: 'join',
          displayName: 'Third',
          userAgent: 'ua',
          clientId: 'tab-third',
          ...(by === 'cookie' ? { producer: true } : { companion: true }),
        })
      );
      expect(await thirdResult).toEqual({ kind: 'close', code: 4001, reason: 'room_full' });
      [g.ws, prod.ws, comp.ws, back].forEach((w) => w.close());
    });

    it('stays a guest when it comes back from a network drop before the host does', async () => {
      const slug = 'prs-frst-aaa';
      const { h, g, hostToken, cookie } = await recordingRoom(slug, 'cookie');
      const s = await enter(slug, 'S', { ...present, hostToken }, cookie, '?present=1');
      h.ws.close();
      await until(() => ofType(g.heard, 'peer-left').length > 0);

      const back = await enter(slug, 'S', { ...present, hostToken }, cookie, '?present=1');
      let backClosed = false;
      back.ws.addEventListener('close', () => (backClosed = true));
      expect(back.me.role).toBe('guest');
      const host = await enter(slug, 'H', {}, cookie);
      await settle();
      expect(host.me.role).toBe('host');
      expect(backClosed).toBe(false);
      [g, s, back, host].forEach((w) => w.ws.close());
    });

    it.each([
      ['by cookie', 'prs-norm-aaa', 'cookie'],
      ['with the token', 'prs-norm-bbb', 'token'],
    ] as const)('does not stand in the way of the host coming back %s', async (_, slug, by) => {
      const { g, closed, hostToken, cookie } = await recordingRoom(slug, by);
      const s = await enter(slug, 'S', { ...present, hostToken }, cookie, '?present=1');
      let presentClosed = false;
      s.ws.addEventListener('close', () => (presentClosed = true));
      const back = await enter(slug, 'H', by === 'token' ? { hostToken } : {}, by === 'cookie' ? cookie : undefined);
      await until(() => closed.length > 0);
      await settle();
      expect(closed).toEqual([4006]);
      expect(back.me).toMatchObject({ role: 'host', recording: true });
      expect(presentClosed).toBe(false);
      expect(ofType(g.heard, 'peer-left').filter((m) => m.recordingEnded)).toEqual([]);
      [g, s, back].forEach((w) => w.ws.close());
    });
  });
});

describe('Room DO — a producer address never takes the host seat by cookie', () => {
  const hostJoin = { type: 'join', displayName: 'Host', userAgent: 'ua' };

  it('leaves the host socket open and joins the second socket as a producer', async () => {
    const slug = 'prd-addr-aaa';
    const hostToken = 'tok-prod-addr-a';
    await seedRoom(slug, hostToken);
    const cookie = `host_token__${slug}=${hostToken}`;

    const host = await openWs(slug, cookie);
    const heard = new Promise<ServerMessage | { code: number; reason: string }>((resolve) => {
      host.addEventListener('message', (e) => {
        const msg = JSON.parse((e as MessageEvent).data as string) as ServerMessage;
        if (msg.type === 'chat') resolve(msg);
      });
      host.addEventListener('close', (e) => resolve({ code: e.code, reason: e.reason }));
    });
    host.send(JSON.stringify(hostJoin));
    expect((await waitForRoleAssigned(host)).role).toBe('host');

    const viewer = await openWs(slug, cookie, '?producer=1');
    viewer.send(
      JSON.stringify({ type: 'join', displayName: 'View', userAgent: 'ua', producer: true })
    );
    expect((await waitForRoleAssigned(viewer)).role).toBe('producer');

    viewer.send(JSON.stringify({ type: 'chat', text: 'hello host', ts: 1 }));
    expect(await heard).toMatchObject({ type: 'chat', text: 'hello host', from: 'producer' });

    host.close();
    viewer.close();
  });

  it('still replaces the host when the same second socket has no producer parameter', async () => {
    const slug = 'prd-addr-bbb';
    const hostToken = 'tok-prod-addr-b';
    await seedRoom(slug, hostToken);
    const cookie = `host_token__${slug}=${hostToken}`;

    const host = await openWs(slug, cookie);
    const hostClosed = waitForClose(host);
    host.send(JSON.stringify(hostJoin));
    expect((await waitForRoleAssigned(host)).role).toBe('host');

    const second = await openWs(slug, cookie);
    second.send(
      JSON.stringify({ type: 'join', displayName: 'View', userAgent: 'ua', producer: true })
    );
    expect(await hostClosed).toEqual({ code: 4006, reason: 'replaced' });

    second.close();
  });

  it('reads only the exact value 1: another value keeps the host cookie in force', async () => {
    const slug = 'prd-addr-ccc';
    const hostToken = 'tok-prod-addr-c';
    await seedRoom(slug, hostToken);
    const cookie = `host_token__${slug}=${hostToken}`;

    const host = await openWs(slug, cookie);
    const hostClosed = waitForClose(host);
    host.send(JSON.stringify(hostJoin));
    expect((await waitForRoleAssigned(host)).role).toBe('host');

    const second = await openWs(slug, cookie, '?producer=0');
    second.send(JSON.stringify({ type: 'join', displayName: 'Two', userAgent: 'ua' }));
    expect(await hostClosed).toEqual({ code: 4006, reason: 'replaced' });

    second.close();
  });
});

describe('Room DO — role-assigned take field', () => {
  it('sends take during a take, ended after host stop, open after drop, and omits when none or cleared', async () => {
    const slug = 'tak-feld-aaa';
    const hostToken = 'tok-take-field-a';
    const rec = crypto.randomUUID();
    await seedRoom(slug, hostToken);
    const cookie = `host_token__${slug}=${hostToken}`;

    const enterRole = async (name: string, extraCookie?: string) => {
      const ws = await openWs(slug, extraCookie);
      const assigned = waitForRoleAssigned(ws);
      ws.send(JSON.stringify({ type: 'join', displayName: name, userAgent: 'ua' }));
      return { ws, me: await assigned };
    };

    const h = await enterRole('H', cookie);
    expect((h.me as { take?: unknown }).take).toBeUndefined();

    h.ws.send(JSON.stringify({ type: 'recording-started', recordingId: rec, kind: 'camera', filename: `host_${rec}.mp4` }));
    await new Promise((r) => setTimeout(r, 50));

    const g1 = await enterRole('G1');
    expect((g1.me as { take?: unknown }).take).toEqual({ id: rec, ended: false });

    // A guest's recording-stop never marks take.ended true.
    g1.ws.send(JSON.stringify({ type: 'recording-stop', recordingId: rec }));
    await new Promise((r) => setTimeout(r, 50));
    const g2 = await enterRole('G2');
    expect((g2.me as { take?: unknown }).take).toEqual({ id: rec, ended: false });

    // Everyone drops during the take: recording is false, take stays open.
    h.ws.close();
    g1.ws.close();
    g2.ws.close();
    await new Promise((r) => setTimeout(r, 200));

    const gBack = await enterRole('G-back');
    expect(gBack.me.recording).toBe(false);
    expect((gBack.me as { take?: unknown }).take).toEqual({ id: rec, ended: false });

    // Host comes back, ends the take: take.ended becomes true.
    const h2 = await enterRole('H2', cookie);
    h2.ws.send(JSON.stringify({ type: 'recording-stop', recordingId: rec }));
    await new Promise((r) => setTimeout(r, 50));
    const g3 = await enterRole('G3');
    expect((g3.me as { take?: unknown }).take).toEqual({ id: rec, ended: true });

    // Everyone leaves after the ended take: take is cleared.
    h2.ws.close();
    gBack.ws.close();
    g3.ws.close();
    await new Promise((r) => setTimeout(r, 200));

    const gAfter = await enterRole('G-after');
    expect((gAfter.me as { take?: unknown }).take).toBeUndefined();
    gAfter.ws.close();
  }, 15_000);
});
