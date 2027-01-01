# openMeet — Architecture and contributor guide

Open-source, self-hostable, studio-quality remote recording. Riverside.fm alternative for
**up to 4 recorded participants (8 when all of them joined with the microphone only) + 2 unrecorded producers** (full mesh, no SFU). Pure browser P2P WebRTC; each peer's local track is recorded
and the bytes are written to the **host's local disk** (File System Access API). Recording
bytes never touch any server — zero cloud-storage cost. Runs entirely on a free Cloudflare
account (Pages + Worker + Durable Object + D1). MIT licensed.


---

## Monorepo layout

pnpm workspace (`pnpm@9.12.0`, node ≥ 22.12). Workspaces: `apps/*`, `packages/*`.

| Package | What |
|---|---|
| `apps/worker` | Cloudflare Worker — Hono REST (`/api/*`) + `Room` Durable Object (WS signaling) + D1 |
| `apps/web` | Next.js 16 (App Router, React 19, Turbopack, Tailwind v4). Static export in **prod only** |
| `packages/protocol` | Shared TS: WS message unions, chunk header + DC control messages, all tuning constants. Consumed as **raw TS source** (no build step) via tsconfig `paths` + vitest `alias` |
| `migrations` | D1 SQL (`0001_init.sql`, `0002_recordings_ms.sql`) |

`tsconfig.base.json` is strict: `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
`verbatimModuleSyntax`, `isolatedModules`, `noFallthroughCasesInSwitch`.

### Commands
```bash
pnpm install
pnpm --filter @openmeet/worker db:migrate:local   # apply D1 migrations to local
pnpm --filter @openmeet/worker dev                 # wrangler dev -> :8787
pnpm --filter @openmeet/web dev                    # next dev --turbopack -> :3000
pnpm -r test                                       # all vitest suites
pnpm -r typecheck
pnpm --filter @openmeet/worker run deploy          # wrangler deploy (web is a static export; install.sh deploys it to Pages, or by hand per README Self-hosting)
pnpm --filter @openmeet/worker run deploy:demo     # wrangler deploy --env demo: the maintainers' public demo (openmeet.pages.dev); full steps in CONTRIBUTING
pnpm --filter @openmeet/worker run db:migrate:demo # D1 migrations on the demo database, before a deploy that adds one
```
`NEXT_PUBLIC_API_BASE` (default `http://localhost:8787`) points web at the Worker; `WS_BASE`
is derived by swapping `http`→`ws`. **No linter** (there is no `lint` script).

**Telemetry is opt-in per build.** `apps/web/instrumentation-client.ts` starts Sentry
(`@sentry/nextjs`: errors and tracing, client only, since production is a static export) when
`NEXT_PUBLIC_SENTRY_DSN` is set and PostHog (`posthog-js`: page views; no autocapture,
replay, heatmaps, feature flags, page-leave events, device model, cookies or local storage) when `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` is set.
Each is loaded with `import()` after the page, only when its key is set and only on `/` and
`/r/<slug>`. Without a key its file is never asked for, a load that fails stays silent, and an
error or a call to the API before Sentry has loaded is not reported. Any other address can hold
a room code typed in the wrong place, and reports nothing. Every outgoing event passes through
`scrub` in `lib/telemetry.ts`, which replaces everything after `r` or `rooms` with `[slug]` (except under
`/_next/static/`), drops query strings, turns any other path on this site other than `r/[slug]`,
`rooms/[slug]`, `api/rooms`, `api/rooms/[slug]`, `api/turn-cred`, `api/sponsors`, `api/health`,
`ws/r/[slug]` (each with an optional trailing `/`), and `_next/static/…` into
`<origin>/[page]` (the next page sends it to Sentry only, as the page the visitor came from), and
blanks the `aria-label`, `title`, `name` and `alt` values in the element descriptions that Sentry's
click breadcrumbs and web-vital spans carry. `TelemetryNotice` tells visitors in the lobby,
home footer, and 404 footer what is reported whenever either key is set, and otherwise renders
a `Privacy` link to the data map (`DeskPage` passes `privacyLink={false}` because its footer
already renders `Privacy`). `withSentryConfig` in `next.config.ts`
uploads source maps only when the build has `SENTRY_AUTH_TOKEN`. The Worker reports nowhere.

---

## Architecture (data flow)

```
GUEST browser  ──WebRTC PeerConnection (media tracks + recording and control DataChannels)──▶  HOST browser
   getUserMedia                                                                     getUserMedia
   MediaRecorder ──chunks──▶ DataChannel "recording" ──▶ ChunkReceiver ──▶ FileWriter ──▶ host disk
   BackupRecorder (OPFS chunk files, safety net)                                    (own track -> disk + own BackupRecorder)
        │                                                                                  │
        └──────────────── WS signaling (SDP/ICE/presence) ─────────────────────────────────┘
                                          │
                       Cloudflare Worker (REST) + Room Durable Object (WS hub, per slug) + D1 (metadata only)
```

- Worker = stateless REST. `Room` DO = per-slug WS hub; **dumb relay** (never inspects SDP/ICE;
  relays each msg to every other peer, up to an allowance for each person — SDP/ICE carrying `to`,
  and every `private-message`, go to that one peer only — stamped with `from: Role`, `fromPeerId`, and `fromName` on
  chat/presence/marker/private-message).
- D1 holds **metadata only** (rooms, sessions, participants, recordings) — never bytes.
- TURN bytes (symmetric NAT) are SRTP/SCTP-encrypted, opaque to operators.

---

## Wire protocol (`packages/protocol`)

**Two transports, two ack mechanisms — do not conflate:**
- **WS signaling** (`ws-messages.ts`): `ClientMessage` (24 variants) ↔ `ServerMessage` (26).
  Relay types `webrtc-offer|webrtc-answer|ice-candidate|chat|presence|marker|recording-started|
  recording-stop|recording-capability` exist in *both* unions; server adds `from: Role`, plus
  `fromPeerId` on all but `recording-started|stop`. `peer-recorded` is in both unions too, but it is
  **not a relay**: only the host's is acted on, and the Room sends its own to every joined peer with
  no `from`. `recording-countdown` (`seconds`) is in both unions as well: the Room passes on only
  the host's, to everyone else, with no `from`; it is a cue for the screen and starts nothing.
  `look` (`accent`, one of `LOOK_ACCENTS`, and `logo`) is in both unions as well: the Room passes
  on only the host's, to everyone else, with no `from`. A `logo` travels only when `isLogo` accepts
  it (see the `look` bullet below).
  `peer-mute` (`peerId`) is in both unions too: the Room hands only the host's to that one peer,
  as a bare `{type}`, and that peer's own page turns its microphone off. `peer-help` (`peerId`,
  `ask`, one of `HELP_ASKS`) is in both unions as well: the Room hands only the host's to that one
  peer as `{type, ask}`, and that peer's own page asks them. `peer-remove` (`peerId`)
  is client-only and host-only: the Room closes that socket with `4007` and announces `peer-left`.
  `room-access` (`locked`, `waitingRoom`, `passcode`) is in both unions, and is not a relay: the
  Room acts on it only from the host, each of the first two only when it is a boolean and
  `passcode` only when it is `null` or a string of 6 to 64 UTF-16 units
  (`MIN_PASSCODE_LENGTH`, `MAX_PASSCODE_LENGTH`), and answers every joined host with its own,
  carrying `locked`, `waitingRoom`, `passcode` (a boolean: whether one is set, never what it
  is) and `waiting` (the people at the door, at most eight) and no `from`; a guest is never
  sent one. `admit` (`peerId`, `admit`) is client-only and host-only. `door` (`state`) is
  server-only: the Room sends it to a person it is holding, with state `waiting`, or with state
  `passcode` (and `wrong: true` after a passcode that was not right) to one it asks for a
  passcode. `join` also carries `displayName`, `userAgent`, and optionally `hostToken`,
  `producer`, `companion`, `clientId` and `passcode`; the Room checks the type and length of
  each before it uses it.
  `private-message` (`to`, `text`) is in both unions and is addressed, not relayed to the room:
  the Room sends it to the one joined peer whose id is `to`, stamped `from`, `fromPeerId` and
  `fromName`, and to nobody else. It is a type of its own, not a `chat` with a `to`, so a Room
  that does not know it drops it instead of sending it to everyone.
  SDP/ICE take an optional `to` (peerId) so
  the DO can address one peer in a mesh. Type guards `isClientMessage`/`isServerMessage` validate **only the
  `type` discriminant**, not payload shape.
  `recording-capability` also carries the sender's lobby answer, `listening` (one of
  `LISTENING_CHOICES`: `headphones`, `speakers`, `speakers-ec`). The Room passes it on only
  when it is one of those codes, and the page that receives it checks again.
  `presence` carries `handRaised` only while a hand is up: the Room passes the field on only
  when it is exactly `true`, and a page reads nothing else as a raised hand. It also
  carries `title`, the sender's own text for their name tag: the Room passes it on, trimmed,
  only when `titleFrom` accepts it (a string of 1 to `MAX_TITLE_LENGTH` = 60 units once
  cleaned: line breaks and other control characters become spaces, and a text with no
  visible character is not a title), and a page checks it again.
  `reaction` (`reaction`: one of the codes in `REACTIONS`) is a relay type in both unions too,
  stamped `from` and `fromPeerId`; the Room drops one whose code is not on the list.
- **DataChannel control** (`chunk-header.ts`): `DataChannelControlMessage` = `ack` |
  `resume_query` | `resume_offset` | `recording-finalized` | `clock_ping` | `clock_pong` |
  `recording_meta` (last three = recording clock-sync) | `backup_offer` (opens a `backup#<name>`
  channel and carries the file size and the sender's key). Recording acks flow here, **not**
  over WS.
- **DataChannel `control`** (`lib/peer-chat.ts`): every connection has one, made by the joiner
  before its first offer. It carries chat and nothing else, as three JSON frames: `{"type":"hello"}`,
  sent once by each side when its channel is open and saying that page reads chat here;
  `{"type":"chat","text":…}` for everyone; and the same with `"private":true` for the one person
  at the other end. `readPeerChat` checks every frame before anything reads it (a string of at most
  `MAX_PEER_CHAT_FRAME` units, a known `type`, a `text` of at most `MAX_CHAT_MESSAGE_LENGTH`,
  `private` a boolean or absent) and copies out the known fields. The sender's role, id and name
  come from the connection, never from a frame. The Worker never sees these frames. A connection
  sends at most `MAX_CHAT_SENT` (20) lines in any ten seconds and takes at most `MAX_CHAT_TAKEN`
  (40): lines held up on the way arrive together, and one that the sender shows as delivered must
  not be dropped. Only lines are counted, not a hello and not a frame that is refused.
- `Role = 'host'|'guest'|'producer'`, `RecordingKind = 'camera'|'screen'`. A producer (≤2 per
  room, `?producer=1` → `join.producer`) is recvonly and never recorded; a companion (`?present=1`
  or lobby "Present only" → `join.companion`) joins to share its screen with no camera/mic, plays
  no remote audio, and shares the 2 unrecorded slots with producers (does not use a recorded seat;
  role is guest beside another host, host when it is the only one with the host token, producer when
  `producer=1` wins); `join.audioOnly` (a recorded seat that sends no camera for as long as
  the socket is in the room) lifts the recorded cap from 4 to 8 when every recorded seat claimed it;
  the DO enforces the per-role caps at `join`. "Present only" is never
  offered to a producer: `?producer=1` wins over `?present=1`. `role-assigned` (peers)
  and `peer-joined` echo `companion?: boolean`, `notRecorded?: boolean` (the host set that guest
  as not recorded; `role-assigned` carries it for the joining connection too),
  `take?: { id: string; ended: boolean }` (the last take the host announced and whether the host
  ended it; optional for wire compatibility) and
  `audioOnly?: boolean` (the Room admitted that seat as microphone only; present only when true,
  never on a producer or a companion, and `role-assigned` has no such field for the joining
  connection itself).

**Chunk wire format** — each chunk = **TWO ordered DataChannel sends**: (1) a JSON **string**
header `{idx,offset,size,ts}` (`encodeChunkHeader` = `JSON.stringify`), then (2) the binary
`ArrayBuffer` payload. It is **NOT a packed binary struct.** Channel `binaryType` must be
`'arraybuffer'`. `decodeChunkHeader` rejects `idx|offset|size` that aren't non-negative safe
integers and a `ts` that is negative or non-finite; returns a field-whitelisted copy.

**Constants** (`constants.ts`): `CHUNK_TIMESLICE_MS=2000`, `DC_BUFFERED_HIGH_WATERMARK=16MiB`,
`DC_BUFFERED_LOW_WATERMARK=8MiB`, `STREAM_BACKLOG_CAP_BYTES=256MiB` (un-acked bytes of one file
after which a guest stops streaming it), `ACK_EVERY_N_CHUNKS=5` (counted in 64 KiB fragments),
`ACK_EVERY_N_MS=10000`, `WS_HEARTBEAT_INTERVAL_MS=30000`, `DRAIN_HARD_CAP_MS=30000`,
`ROOM_TTL_MS=30d` (extended on every join), `TURN_CRED_TTL_S=43200` (12 h, **seconds**, unlike every `*_MS`; must outlast a session — the client never refreshes TURN credentials and Cloudflare drops a relayed call soon after its credential expires),
`RECORD_COUNTDOWN_S=3` (seconds counted down on screen before a take starts), `RECORDING_MIME='video/mp4;codecs=avc3.42E01F,mp4a.40.2'` (H.264 baseline 3.1 + AAC-LC, in-band params).
Recording quality: `RECORDING_VIDEO_WIDTH=1920`/`HEIGHT=1080`/`FRAME_RATE=30` (capture, `ideal`),
`RECORDING_VIDEO_BPS=5_000_000`, `RECORDING_AUDIO_BPS=160_000` (encode; the 1080p entry of
`lib/quality.ts` `QUALITY_PRESETS` (720p–4K), from which a screen segment's `ChunkRecorder` gets the
bitrate for the actual track via `presetForTrack`, and the camera `ChunkRecorder` and
`BackupRecorder` via `cameraVideoBps`: that preset at the level picked in the lobby (`BITRATE_LEVELS`:
Standard x1, High x1.5, Maximum x2, never past `MAX_VIDEO_BPS`), times 1.5 when the track delivers
more than 40 fps (`presetAt`), under the same ceiling; capture constraints in
`lib/media.ts` `RECORDING_CONSTRAINTS`; `cameraConstraints` takes `portrait` and then asks for the
preset's height and a width of 9/16 of it, rounded to an even number, as `ideal` values: 608 x 1080
at 1080p). `FRAME_RATE` is only the default: each person picks a
rate in the Lobby (`FRAME_RATES` in `lib/quality.ts`, kept in `localStorage` as `om_fps`) and
`cameraConstraints` asks the camera for it. The picker lists only the rates the camera's
capabilities reach (`supportedFrameRates`), so 50 and 60 appear on few cameras. The
lobby's size figures follow the rate the camera delivers through `presetAt`.
DC names: `recording` (camera MP4) and `recording-audio` (WAV master), each optionally keyed
`recording#<key>` / `recording-audio#<key>` (see gotchas); one channel per screen-share segment,
`recording-screen-<n>`, optionally keyed `recording-screen-<n>#<key>` (the host matches the prefix); `backup#<file name>` (one leftover backup
going back to the host); `backup#file-<uuid>` (one file a participant picked to send the
host: the same channel and messages, with the file's own name in its `backup_offer`).
WS close codes: `4001` capacity-full,
`4002` invalid slug, `4003` known-but-expired room (the DO distinguishes the two),
`4005` invalid message, `4006` replaced (another host connection took over), `4007` removed (the
host removed this participant, and the same tab is refused until the session ends), `4008` not
admitted (the host locked the room and this tab was not seated in this session, the host refused
it from the waiting room, eight people were already waiting, or the room's passcode was given
wrong five times on one socket or twenty times in the room, reason `passcode`).

---

## Worker (`apps/worker`)

### REST (`src/index.ts` Hono app, `src/api/*`)
- `POST /api/rooms` → 201 `{slug, host_token, expires_at}` + `Set-Cookie host_token__<slug>` (HttpOnly,
  SameSite=Lax, Path=/, Secure only over https). Generates 32-byte hex `host_token`, slug
  (3-4-3 lowercase, ~47 bits, 5-retry collision loop → 503 `slug_exhausted`). An optional JSON body
  `{name}` asks for that slug instead: 400 `invalid_name` when it is not a name (`isRoomName`), 409
  `name_taken` for any existing row, expired or not; the insert decides, so two requests for one
  name cannot both win. A missing or unreadable body is a request with no name. IP rate limit
  10/60s → 429 via the `ROOM_CREATE_LIMITER` rate-limit binding (per Cloudflare location, not
  global; fails open if the binding is missing), checked before the body is read.
- `GET /api/rooms/:slug` → 200 `{slug, expires_at, consumed}` | 404 `invalid_slug|not_found|expired`.
- `POST /api/turn-cred` `{slug}` → the operator's own `TURN_URLS` (+ `TURN_USERNAME`/
  `TURN_CREDENTIAL`) if set; else mints a Cloudflare Realtime TURN cred if `TURN_API_TOKEN`+
  `TURN_APP_ID` set; else STUN-only **stub** (`username/credential='stub'`). **No host auth on
  this route** — a valid room slug is the only credential, rate-limited to 20/60s per IP
  (`TURN_CRED_LIMITER`, same shape as `ROOM_CREATE_LIMITER`, and as approximate: it counts per
  Cloudflare location, and a burst of 60 on the demo got its first 429 at about the 47th). Mint failure → 502 (`turn_unavailable`).
- `GET|PATCH /api/recordings/:id` → host-token auth, cookie or `Authorization: Bearer` (does
  **not** check room expiry).
  PATCH validates field values (400 `invalid_field` on bad fields, 200 on no-op);
  setting status to `finalized` stamps `finalized_at` with server time.
- `GET /api/sponsors` → 200 JSON sponsor strip data read from Polar (`POLAR_ACCESS_TOKEN`,
  `POLAR_PRODUCT_ID`, `SPONSOR_CHECKOUT_URL`, optional `POLAR_API_BASE`). Filtered to customers
  with `metadata.sponsor_approved` (`true` or `"true"`) and total ≥ 2500 cents ($25). Returns only
  `checkoutUrl` and `sponsors` (`name`, `url`, `logo`), sorted highest total first (equal totals by
  `name`), and never an amount or a number made from one. Cached for 10 minutes
  (`caches.default`, `max-age=600`). Unconfigured or Polar errors degrade gracefully to 200
  empty shape (errors cache for 60s); never logs or returns tokens, emails, or amounts.
- `*  /ws/r/:slug` → 400 on a bad slug format; **403 when an `Origin` header is present and isn't
  `PAGES_ORIGIN`** (`isAllowedOrigin`, `lib/cors.ts` — CORS doesn't cover WebSocket handshakes;
  a missing Origin is non-browser tooling and the tests, so it's allowed) →
  `ROOM_DO.idFromName(slug)` → forwards raw request (cookie included) to DO.

### Room Durable Object (`src/do/Room.ts`)
One instance per slug. `fetch`: requires `/ws/r/` path (404) + `Upgrade: websocket` (426);
looks up room (missing → accept then close `4002`, expired → `4003`); host auth via cookie or token presented in WS `join` (a handshake whose address carries `producer=1` or `present=1` is not read for the cookie, so a producer or view link or a Present-only page opened in the host's own browser never replaces the host's tab; the token of a page with `present=1` counts only when no host is connected and the tab was not seated as a guest in this session; once the Room has made such a page the host, the page leaves `present=1` out and comes back like any host tab); capacity guard (4 recorded, or 8 when the joining seat and every recorded seat already in the room joined with `audioOnly: true`, + 2 unrecorded producers/companions; the peer past capacity is closed with `4001`, except a Present-only page that is the host: it is seated also when both unrecorded places are taken).
- **Uses the WebSocket Hibernation API** (`state.acceptWebSocket` + `webSocketMessage` /
  `webSocketClose` / `webSocketError`, not `server.accept()` + `addEventListener`) — the DO can be
  evicted from memory between messages and lose nothing. Per-peer state (`role`, `displayName`,
  `userAgent`, `joined`, `announced`, `peerId`, `ordinal`, `participantId`, `clientId`, `companion`,
  `audioOnly`, `waiting`, `admitted`, `wasHost`) lives in a `PeerAttachment` on each
  WebSocket (`serializeAttachment`/`deserializeAttachment`, re-saved after every mutation), not an
  instance `Map`; `allPeers()` derives the live socket list from `state.getWebSockets()` (skipping
  sockets flagged `left: true`) instead, and `joinedPeers()` narrows it to the sockets whose `join`
  was admitted — the room itself, which is all that relays, broadcasts and `peerCount` look at, and
  what session end counts. A socket that hasn't joined, or was refused at the cap, gets its own
  `join`/`ping` answered and nothing else; a socket can also be held before it is seated, by the
  waiting room (below), and is outside the room the same way; one flagged `left` (replaced, or after its own `leave`)
  has every message dropped. Every refusal in `join` (invalid, removed, locked,
  passcode, busy, full) flags the socket `left` before it closes it, so nothing the socket sent before or
  after is acted on. That flag also makes `onClose` skip the socket, so `refuse` runs the rest of the
  close itself (`settleClose`, below).
  `slug`/`hostToken`, `sessionId`/`recording`, and
  `nextOrdinal` are cached on the instance for convenience but persisted to DO storage (keys
  `room`, `session`, `access`, `passFails`, `nextOrdinal`; `access` holds whether the waiting room
  is on and, when the host set a passcode, `passcodeHash` (the lowercase hex SHA-256 of
  `<slug>:<passcode>`; the passcode itself is written to no storage, D1 row or log, and sent to
  no socket), and belongs to the room, not the session, so it stays when everyone has left;
  `passFails` is `{count, since}`, the wrong passcodes counted in the window that began at
  `since`; `session` also holds `take` (`{id, ended}`: the last take the host announced, and whether
  the host has ended it), the client ids of the guests the host set as not recorded, at most 16 (a
  seventeenth pushes out the oldest tab that is not there), emptied together with `take` when the
  session ends with no take left open or when the room expires, those of the tabs the host removed, kept until the session ends, whether the host locked
  the room, and the client ids of the tabs seated in this session that are not a host's, at most
  32, emptied with the rest) and reloaded in
  the constructor via
  `blockConcurrencyWhile`, so a woken instance picks up exactly where the evicted one left off.
  When the stored `hostToken` is not the one in the room row (the rows were deleted by hand and the
  name was created again), `fetch` empties the Room's storage, waits until that is stored
  (`storage.sync()`, inside `blockConcurrencyWhile`) and calls `state.abort` to restart the object,
  which closes leftover sockets and drops waiting handlers; the page connects again and finds a new
  Room.
  The client's `{"type":"ping"}` heartbeat is answered `{"type":"pong"}` by
  `setWebSocketAutoResponse` without waking the DO; the `ping` case in the message switch stays as
  a fallback.
- **Expiry is enforced mid-call by `alarm()`, not only at connect.** Every successful `join` arms
  `storage.setAlarm(expiresAt)` for the same `expiresAt` just passed to `touchRoom`. `alarm()`
  re-reads the room row: if it still exists and `expires_at > Date.now()` (a later join extended
  it), it re-arms for that new `expires_at` and returns; otherwise it closes every socket from
  `allPeers()` with `WS_CLOSE_EXPIRED_SLUG`/`'expired_slug'` and, if a session is open, ends it
  (`endSession(…, 'expired')`, best-effort `.catch`) and clears `sessionId`/`recording`. This is
  what stops a room that lapses mid-call from running on until everyone happens to leave —
  connect-time expiry alone only ever guards the *next* connection. With or without an open
  session it also empties `notRecorded` and `take`, and saves `session`.
- `join` replies `role-assigned` and sends `peer-joined`. Before that it writes the rows. The first
  join lazily creates `sessionId`, with `insertSession`. Joins that meet in an empty room share one
  row: the first keeps its write in `sessionStart` (in memory only) and the others await that. Once it
  is written, a session whose people have all closed meanwhile is ended at once, unless a host has
  connected and not joined yet. `markRoomConsumed` runs after that, for the first join alone and
  outside `sessionStart`, so nobody else waits for it. Then comes
  `insertParticipant`, per peer, with an empty `display_name` and no `user_agent`: neither is stored.
  A row that D1 refuses is logged and the join goes on. Without a `sessions` row `sessionId` stays
  null, and the next join tries again: everybody who waited for that row is seated without one, which
  touches no file. A socket that closes on the way stops its own join: it is
  looked at before `sessionStart` (no session is begun for it), before `insertParticipant` (no row is
  written) and after it (`left_at` is written then, because the close ran before the row existed).
  Several joins can be under way at once, and each pair is announced once. `announced` is false from
  `joined` until the socket's own `role-assigned` has gone out. `role-assigned` lists only peers for
  whom it is not false, and `peer-joined` reaches only those. `announced` is missing on a
  socket an older version seated, and such a socket counts as announced. Nothing is awaited between
  the two messages. A socket that closed while its join was being written is announced to nobody.
- **One person can send only so much.** Every message of a joined socket counts in one of five
  allowances, by its `type`, and one that no longer fits is dropped: no answer, no close, no log
  line. A dropped message uses up nothing. Each allowance covers ten seconds from the first message
  counted in it, and using up one takes nothing from another. Characters are the length of the whole
  raw message, so the Room still does not look into SDP or ICE.

  | Allowance | Types | Messages | Characters |
  |---|---|---|---|
  | Connecting | `webrtc-offer`, `webrtc-answer`, `ice-candidate` | 3,000 | 8,000,000 |
  | Look and script | `look`, `script` | 30 | 4,000,000 |
  | Chat | `chat` and `private-message` together | 20 | 200,000 |
  | Host's room controls | the host's `peer-remove`, `room-access`, `admit`, `peer-mute`, `peer-help`, `peer-recorded` | 200 | 200,000 |
  | Everything else | every other type, also one the Room does not know | 200 | 200,000 |

  Never counted: the host's `recording-started`, `recording-stop` and `recording-countdown` (from
  anyone else they count in "Everything else", as do the six room controls above), and `leave`,
  `join` and `ping` from anyone. Before any of this, a message longer than 1,000,000 characters
  (`MAX_MESSAGE_LENGTH`) is dropped unread, whatever its type; an openMeet page reaches that only
  after about 125 screen shares with sound on one unbroken connection. The
  counters live in the memory of the object, one record for each socket (`spent`, a `WeakMap`), not
  in the attachment and not in storage: the object sleeps after ten seconds without a message at the
  earliest, and by then every window has passed.
- Relays `webrtc-offer|answer` and `ice-candidate` to the peer named in `to` (everyone else when
  `to` is absent), and `chat`, `presence`, `marker`, `recording-capability` via `broadcastExcept`
  (every other peer), stamped `from`/`fromPeerId`. `ping`→`pong` (sender only).
  `leave`→broadcast `peer-left` + close 1000, with the reason cut to 64 characters
  (`disconnect` when it is not a string).
- Checked before they are passed on: a `chat` whose `text` is not a string of at most
  `MAX_CHAT_MESSAGE_LENGTH` (4,000) is dropped, and its `ts` is the Room's own time when it is not a
  finite number. A `marker` whose `label` is not a string of at most `MAX_MARKER_LABEL_LENGTH` (200)
  goes on with an empty label, so the moment is not lost. A `recordingId` that is not a string of at
  most 64 goes on empty in `recording-started` and `recording-stop`. `mp4` and `wav` of
  `recording-capability` go on as `true` only when they are exactly `true`, otherwise as `false`.
- `presence` is relayed with `micOn`, `camOn` and `screenSharing` as `true` only when they are exactly
  `true`, otherwise as `false`, and with `handRaised: true` only when the sender's field is exactly
  `true`; any other value is left out. `title` goes on, trimmed, only when `titleFrom`
  accepts it, and a presence with a bad title is still relayed without the field. Nothing
  is kept.
- `reaction` is relayed to every other joined peer (`broadcastExcept`, stamped
  `from`/`fromPeerId`) when its code is one of `REACTIONS`, and dropped otherwise; only
  `type`, the code and the stamp are passed on. Nothing is kept, and reactions count only in
  the allowance for everything else: each page that receives reactions takes one a second from one sender (`takeReaction` in
  `apps/web/lib/reactions.ts`), and `useRoom().sendReaction` sends no more than that.
- `private-message` goes to **one socket**: the joined peer whose id is `to`, never the sender and
  never the room. A `to` that names nobody else in the room (someone who left, the sender itself,
  a socket that has not joined, a value that is not an id) matches no peer and the message is
  dropped; it never falls back to `broadcastExcept`. Any joined peer may write to any other. The
  text is checked like that of `chat`; nothing is stored and the sender is not answered.
- `recording-started` is **relayed from every joined peer** (it is what starts every guest's capture,
  except one the host set as not recorded), but **persisted to D1 only by the host**
  (`insertRecording`, capped at 256 rows per session).
  A take announced again under its own id — a host resuming after a reload — keeps the row it
  already has, file name and start time from the first announcement, and spends no second slot.
  `recording-stop` is relayed for everyone, and the others wind down when they hear it. Only the
  host's stop also sets `recording` to false, marks `take` as ended, and saves `session`. `recording-completed`
  is **ignored** (kept in protocol for older tabs; the DO does not consume it). The DO tracks
  `recording: boolean` and `take` (the last take's id and whether the host ended it) and reports
  both in `role-assigned` so a peer joining mid-recording catches up and a returning peer sees
  whether the take ended or moved on.
  When the last host's socket closes during a take `recording` goes but `take` stays open, and that
  `peer-left` carries `recordingEnded: true`. It is never sent as `recording-stop`, which would end
  the recordings guests keep so that the host can resume. A host whose socket was replaced ends
  nothing. The socket that replaced it does, when it is refused in `join`, closes before it has
  joined, or joins with `producer: true` and so gives up the host role: the same `peer-left` goes
  out for it, with `role: 'host'`, although nobody was told that it joined. Only the host's
  `recording-stop` marks `take` as ended; the room's expiry, or the same name made again, clears it.
- `recording-countdown` is **passed on only from the host**, and only with a finite
  `seconds`, to every other joined peer. Nothing is kept and `recording` does not change:
  the take starts with `recording-started`.
- `script` (`text`, in both unions like `recording-countdown`) is the host's teleprompter
  script. It is **passed on only from the host**, to every other joined peer and with no
  `from`, and only when `text` is a string of at most `MAX_SCRIPT_LENGTH` (50,000) UTF-16
  units. Nothing is kept, so a peer that joins later is not sent it.
- `look` (`accent` and `logo`, in both unions like `script`) is the host's accent colour for
  the name tags and the host's logo. It is **passed on only from the host**, to every other
  joined peer and with no `from`, as `{type:'look'}` plus `accent` only when it is one of
  `LOOK_ACCENTS` and `logo` only when `isLogo` accepts it; no other field of the message
  travels. `isLogo` (used by the Room and by the page, and it never throws) holds three checks:
  the value is a string of at most `MAX_LOGO_LENGTH` (150,000) UTF-16 units; it starts with
  `data:image/png;base64,` and the rest is base64 characters only; and the first 24 decoded bytes
  are the PNG signature, a 13-byte `IHDR` chunk header and a width and a height that are each
  from 1 to `LOGO_MAX_PX` (160). The last check is what keeps a few kilobytes from decoding into
  a picture of a gigabyte in every participant's tab. Nothing is kept, so the host's page sends
  it again to each person who joins.
- `peer-recorded` is **acted on only from the host**, only while `recording` is false (which is
  also so after the host dropped or reloaded while `take` is still open) and only for a
  joined guest that sent a client id; the DO remembers the guest by that id — until the host
  changes its mind, the session ends with no take left open, or the room expires — and flags it to
  later joiners and on a reconnect, then sends `peer-recorded` to every joined peer, the host
  included.
- `peer-mute` is **passed on only from the host**, to the one joined peer it names and never back
  to the sender, as `{type:'peer-mute'}`. Nothing is kept, a take changes nothing about it, and
  the Room turns no microphone on or off: the page that receives it does, and can turn it back on.
- `peer-help` is **passed on only from the host**, when `peerId` is a string and `ask` is one of
  `HELP_ASKS`, to the one joined peer it names and never back to the sender, as
  `{type:'peer-help', ask}` and nothing else of what was sent. Anything else is dropped and no
  socket is closed. Nothing is kept, a take changes nothing about it, and no answer comes back:
  the page that receives it asks its person and acts only on their press.
- `peer-remove` is **acted on only from the host**, for a joined peer that is not a host, during
  a take as outside one: the DO remembers that peer's client id (`session.removed`, the newest 16),
  closes the socket with `WS_CLOSE_REMOVED`/`'removed'` and runs `onClose(ws, 'removed')`, so
  everyone else gets `peer-left` with that reason. A later `join` that presents a remembered id is
  closed with the same code before it is seated; one that proves the host token is never refused.
- `room-access` is **acted on only from the host**, and only when `locked` is exactly a boolean;
  anything else is dropped without an answer. The Room keeps it in `session.locked` and sends
  `{type:'room-access', locked}` to every joined host, and to a host right after its own
  `role-assigned`. Locking closes nobody. While the room is locked, a `join` that is not a host
  and whose client id is not in `session.admitted` (every id a non-host `join` was seated with in
  this session, the newest 32, a tab that has left forgotten before one still here) is closed with
  `WS_CLOSE_NOT_ADMITTED`/`'locked'` after the removed check and before the caps, and is never
  seated. A guest, a producer link and a Present-only link are treated alike, and a `join` with no
  client id has nothing to be admitted by. The lock and the list end with the session.
- **The waiting room** (`access.waitingRoom`, set by a host's `room-access` with a boolean
  `waitingRoom`) holds a newcomer at the door. After the lock gate and the passcode gate, a `join` that is not a
  host's, whose client id is not in `session.admitted` and whose attachment does not say `admitted`
  is not seated: with eight sockets already waiting (`MAX_WAITING`) it is closed with
  `WS_CLOSE_NOT_ADMITTED`/`'busy'`; otherwise its attachment gets `waiting: true`, it is sent
  `{type:'door', state:'waiting'}` and every joined host is sent `room-access`. It extends no
  expiry and creates no session or participant row, and a further `join` from it is ignored, so
  the name the host was shown cannot change. Every `room-access` the Room sends carries `locked`,
  `waitingRoom` and `waiting`: the waiting sockets, in ordinal order, as `{peerId, displayName,
  role, companion?}`. A waiting socket that closes, and a socket the host answers, leave the list
  and the hosts are told. A room whose slug is a name starts with the waiting room on, until the
  host turns it off: `fetch` sets it when the room has never stored `access`.
- **The passcode** (`access.passcodeHash`, set by a host's `room-access` with a string `passcode`
  of 6 to 64 units, removed by `null`; either change empties `passFails`, closes nobody and is
  answered to every joined host) is the gate between the lock gate and the waiting-room gate. A
  `join` that is not a host's, whose client id is not in `session.admitted` and whose attachment
  does not say `admitted` is not seated while a digest is stored: with no `passcode`, or one that is
  not a string of 1 to 64 units, the socket is sent `{type:'door', state:'passcode'}` and nothing is
  counted; with one the Room hashes and compares with `timingSafeEqualHex`, and a wrong one is
  counted in the socket's attachment (`passFails`) and in the room's `passFails`, and is answered
  `{type:'door', state:'passcode', wrong:true}`; the fifth wrong one on a socket closes it with
  `WS_CLOSE_NOT_ADMITTED`/`'passcode'`, and a socket that has reached five is refused the same way before
  anything is compared. While the room has counted 20 wrong passcodes in the ten
  minutes after the first, a `join` that carries a passcode is closed the same way without being
  compared and adds nothing; the window starts afresh ten minutes after `since`. The socket stays
  unseated and may send `join` again; a right passcode goes on to the waiting-room gate and the
  caps. A host is never asked, a seated tab's reconnect is not asked, and a producer link and a
  Present-only link are asked like a guest.
- `admit` is **acted on only from the host**, with a boolean `admit` and a `peerId` that names a
  waiting socket. Let in: the attachment gets `waiting: false, admitted: true` and the Room runs
  its own `join` path for that socket again, from the name and user agent the attachment holds, so
  the caps, the session and participant rows, `role-assigned` (with `recording` as it stands) and
  `peer-joined` are the code every join runs; `admitted` passes the lock gate too. Refuse: the
  socket is closed with `WS_CLOSE_NOT_ADMITTED`/`'refused'` and `onClose` runs for it. Turning the
  waiting room off lets in everyone who waits, the same way. The room's expiry `alarm()` closes a
  waiting socket like any other.
- `webSocketClose`/`webSocketError` share one `onClose(ws)` helper, idempotent via the
  attachment's `left` flag: `markParticipantLeft`, then `settleClose`, which `refuse` shares. That
  tells the room (`peer-left`, and the take that ended with its last host) and, if the socket was
  seated or was the last to hold the host's place (`wasHost` keeps that for one that then asked to be
  a producer, until it is seated) and `joinedPeers().length===0 && !anyHostPresent()`, runs
  `endEmptySession`. A stranger who is refused, or who closes without a `join`, ends nothing.
  `endEmptySession` always clears `sessionId`, `recording`, `recordingCount`, `removed`, `locked`
  and `admitted`, and clears `notRecorded` and `take` only when no take is open
  (`take?.ended !== false`). It saves the `session` row before it awaits `endSession`
  (`host-left`/`guest-left`), so a person who joins meanwhile starts a session of their own and is
  remembered in it. It does the clearing without a `sessionId` too: a call has none when
  D1 refused its row or `alarm()` has ended it. The host check keeps
  the session and its `recording` flag across a cookie-path host reconnect, which replaces the old
  socket before the new one has joined. Rooms are reusable (TTL is extended on join, not
  one-shot; each gathering starts a new session).

### lib + db
- `lib/token.ts`: `generateHostToken` (256-bit hex), `timingSafeEqualHex` (custom constant-time;
  length-check early-return is acceptable — token length is public).
- `lib/cookie.ts`: cookie name `host_token__<slug>` (per-room), Max-Age = `ROOM_TTL_MS/1000`.
- `lib/cors.ts`: **strict single-origin** — headers only when `Origin === PAGES_ORIGIN`
  (`isAllowedOrigin`, also the `/ws/r/:slug` Origin check).
  `handlePreflight` 204s with method/header hints. Change `PAGES_ORIGIN` per deploy.
- `lib/slug.ts`: random slugs from `generateSlug`: `crypto.getRandomValues`, `bytes%26` (minor modulo
  bias, non-security-critical). What counts as a slug is `isRoomSlug` in `@openmeet/protocol`
  `room-slug.ts`, which the Worker and the browser share.
- `db/queries.ts`: parameterized D1 CRUD; `updateRecordingProgress` builds SET from a fixed
  allowlist (injection-safe), early-returns if no fields. `markRoomConsumed`/`endSession`/
  `markParticipantLeft` idempotent-guarded.
- **Schema** (`migrations/0001_init.sql`): `rooms`(PK slug, host_token, expires_at, consumed) →
  `sessions`(FK room_slug) → `participants`(FK session_id) → `recordings`(FK session_id +
  participant_id). D1 timestamps are uniformly ms (TURN TTL stays seconds).
- `wrangler.toml`: D1 `DB` (db `openmeet_db`, top level ships placeholders, not a prod UUID), DO `ROOM_DO`→`Room`
  (`new_sqlite_classes`), rate-limit bindings `ROOM_CREATE_LIMITER` (10/60s) / `TURN_CRED_LIMITER`
  (20/60s), `PAGES_ORIGIN` var, secrets `TURN_API_TOKEN`/`TURN_APP_ID` (or, for self-hosted TURN,
  `TURN_URLS`/`TURN_USERNAME`/`TURN_CREDENTIAL`).
  `[env.demo]` is the maintainers' public demo (openmeet.pages.dev): same script name
  `openmeet-worker`, real D1 `openmeet` id, demo `PAGES_ORIGIN` and Polar vars — public
  identifiers only; its secrets are set with `wrangler secret put --env demo`. wrangler does not
  inherit `vars`/`d1_databases`/`durable_objects`/`unsafe` into an env, so the section repeats them
  (`[[migrations]]` and `[observability]` are inherited). `install.sh`'s sed rewrites only lines
  before the first `[env.` header, so self-host installs never touch it.

---

## Web (`apps/web`)

### Routes / UI (all components are `'use client'`; layouts are server)
- `/` → `app/page.tsx` (Landing). On load, and on a page restored by Back, `look()` replaces both
  buttons with a callout when there is no folder picker or `canStoreHostToken()` is false.
  `create(name?)` is the only caller of `createRoom`; it opens `/r/${slug}/` (**trailing slash
  required** for static export) only after `storeHostToken` returned true. `createProblem` puts
  409 and 400 for a chosen name on the field and everything else in a callout with **Try again**.
  When `getSponsors()` returns a `checkoutUrl`, `Landing` passes `SponsorStrip` to `DeskPage`'s
  `strip` slot, between `<main>` and the footer. `storeHostToken` also keeps the slug of the
  newest room as `om_last_host`, in its own `try`. When that room's token is still here, `look()`
  asks `getRoom` once: found shows **Back to your room** and makes **New Room** secondary, a 404
  removes the pointer (never the token), an error only hides the card. Its place is laid out with
  `invisible` while the answer is out.
- `/r/[slug]` → `RoomPage` unwraps `params: Promise` via React `use()` → `<RoomView>`.
  `app/r/[slug]/layout.tsx` is **server** (hosts `generateStaticParams` placeholder shell;
  real slug resolved client-side and lowercased; `public/_redirects` rewrites every `/r/*` to that
  shell on Pages).
- Unknown paths → `app/not-found.tsx` (exported as `out/404.html`).
- Uncaught render errors → `app/r/[slug]/error.tsx` (the shared `CrashScreen` on `StatusScreen`,
  `role="alert"` on the two paragraphs only so focusing `<h1>` does not read it twice, a closed
  native `<details>` **Details** holding the error message and optional `digest` in monospace,
  `window.location.reload()` instead of Next's `retry` because the old Room is still closing its
  files, and guarded `Sentry.captureException`) and `app/global-error.tsx` (renders its own
  `<html lang="en">` with Geist font variables, `globals.css`, and
  `<title>Something went wrong · openMeet</title>`, mounts no `<Announcer />`, and catches errors
  in `app/page.tsx`, `app/not-found.tsx`, `app/layout.tsx`, and `app/r/[slug]/layout.tsx`).
- **The announcer** (`lib/announce.ts`, `components/Announcer.tsx`): `app/layout.tsx`, which stays a
  server component, renders `<Announcer />` inside `<body>` after `{children}`: two empty live
  regions that are always mounted, `#om-announce-polite` (`role="status"`) and
  `#om-announce-assertive` (`role="alert"`), both `aria-atomic` and `sr-only`. A live region that
  is inserted together with its text is not reliably spoken, so the page speaks by writing into
  these two. `announce(text, politeness = 'polite')` sets the text of one of them; a second text in the
  same tick is added after the first, a later one replaces it. A text identical
  to the last one that region held gets a trailing U+00A0, because VoiceOver skips an identical
  repeat, also after the region was emptied; a region is emptied 5 s after its last announcement
  (one restartable timer per region); with no region in the document it does nothing. **Contract:
  `announce()` is called by the code that learns the fact, never from render** (an effect that
  diffs a list, a click's `.then`). **A visible element drops its live role only where it was
  inserted together with its text**: every `Notice`, the chat pop-up, the People
  panel's "Asked …" line and the copy lines of `CopyCheckResult` and of a summary's command row. One
  that stays mounted while its text changes keeps its role (the status bar).
  **Failures are assertive**, and so is the line that a take started; everything else is polite. `useCopy` says "Copied" or "Couldn’t copy" (or
  the `say` words it is given) after the state is set; `say: false` is for a button inside a live
  region, the in-call invite button. `ChatPanel`'s list of messages is `role="log"`. Tests render
  `<Announcer />` beside the component and read the two regions by id.
- `next.config.ts`: `output:'export'` **only when `NODE_ENV==='production'`** — dev intentionally
  skips it so `/r/[slug]` resolves at runtime. **Don't unconditionally enable export.**
- `public/_headers` (copied into `out/` like `_redirects`): Pages security headers on `/*` — CSP
  (`script-src 'self' 'unsafe-inline'` for the export's inline bootstrap scripts; `connect-src
  'self' https: wss:` stays generic because each deploy's Worker URL differs), `X-Frame-Options:
  DENY`, `Referrer-Policy`, `nosniff`, `Permissions-Policy` (camera/mic/display-capture/fullscreen
  self only). A new external script/font/frame, or a `blob:` worker or AudioWorklet, needs a CSP change. The
  PDF renderer's worker is a script served from the site itself, which `script-src 'self'` allows,
  and it evaluates no code, so the policy needs no `'unsafe-eval'`.
- `RoomView` switches on `state.phase` → Lobby / WaitingRoom (also for `connecting`, with a spinner
  named "Loading", the heading "Connecting to <room>…" and one line: "Joining the call. This usually takes a few
  seconds." (a present-only device that shares reads what it presents), or "Still trying. This is taking longer than usual." while there is any `connectionWarning`, whose own
  text is not drawn there; and for `peer-left`; while `state.door` is `'waiting'` it reads
  "Waiting for the host to let you in", without a spinner, in `connecting`, `waiting` and
  `peer-left`, and after 45 s adds a Callout "Still waiting?" with **Copy a message for the host**
  (`lib/host-message.ts`: a name and the room link, never a passcode); while it is `'passcode'` or
  `'wrong-passcode'` it reads "Enter the room passcode" with `PasscodeForm` as the `extra`, in the same
  three phases; a guest whose host has not arrived reads "The host hasn’t started the call yet"; the
  waiting screen is on `.theme-dark` and a guest's top bar carries RecBadge guest-idle, or the REC badge without a clock while
  `state.peerRecording` is set (a guest's Backup starts before any connection), in a live region, the role being
  taken from the link until the Room gives one; while it connects, a page that is neither present-only nor
  at the door and whose browser holds the host's key to the room is drawn as the host's) / CallStage, plus dark
  status screens
  (`components/StatusScreen.tsx`, on `.theme-dark`: its own header with the logo linking home, the message
  with its h1 focused as it appears, an icon over it, the next step as `Button`s) `not-found` ("This room link doesn’t
  work", with Go to openMeet), `full` (4001, "The room is full right now"),
  `replaced` (4006: another tab/device took the host seat, "This call is open in another tab or device"; Back to
  home + Use this tab instead), `refused` (4008; `REFUSALS` holds the words, the icon and the kind of message by
  reason: `locked` "This room is locked", `refused` "The host didn’t let you
  in" with the name the person asked with, `busy` "Too many people are waiting", `passcode` "Too many wrong tries";
  a reason other than these reads "You
  can’t join this room right now"). `full` and every refusal draw `DoorActions`: **Copy a message for the host**
  (`hostMessage` with the room link without its query, so no producer or view link is handed on), Try again and Leave;
  a view link, which runs in OBS, gets no message, and then Try again leads. `removed` (4007: the host removed
  this participant; Back to the lobby + Back to home; when this tab holds files, the first one is the primary button
  **Download my copy** and the others are links under it: the backup of a recording it saved, its WAV, and the links
  to its shared screens and to earlier takes that `components/guest-backup-links.ts` makes for the
  call's status bar too (for a host it makes the links to its own shared screens, also in the summary);
  `tabFiles` collects them and `FileLinks` draws them, as on the `left`
  screen, also on `not-found`, `full`, `replaced` and `refused` when the tab holds any, under a line that
  says whether one of them may be only in this tab), `left` ("You left the waiting room" with Join again + Back to
  home for somebody other than a host whose page never reached `in-call`, `recording`, `finalizing` or `done`
  (`wasInCall`) and holds no file, which Join again, a reload, would drop; everyone else gets
  `components/LeftScreen.tsx`, where `leftView` takes the first that fits. A host: a take that is not marked as
  discarded failed, or lacks something no guest has sent since (`copyAdded`; of two screens of one person it cannot tell
  which copy came, and relies on the lobby of the sharer, which marks the whole one **Delivered**): what is wrong with it and what to do,
  in red; `heldInTab`: "Download your files before you close this tab"; any take that did not fail: "Your recording is
  saved" with the folders, where a failed take is in no count. Both the first and the last list "Takes this session".
  Anybody else: not `reachedHost`: "Part of your recording may not have reached <host>", which turns into "Your
  recording reached <host>" when the host's word comes later; `recordedHere`: that one; else "You left the call".
  All have Rejoin + Back to home and the files of `tabFiles`. The files that are needed are large buttons, the last
  take's Backup and WAV with their sizes (`backupBytes`, `wavBackupBytes`), the rest are links, and each press is told to
  `markBackupDownloaded`. The tab's Backup belongs to the last take: for an earlier one the host is sent to the lobby,
  unless `earlierTakeBackups` holds a `tabOnly` file of that take, which no lobby lists: that file then leads. A guest is
  led to the files that are `notArrived` and not saved since, as in the call; where the tab holds none of them, the words
  name only an older copy whose sending did not finish, or nothing. A guest who was removed during the take
  (`recordingReason`, which the save takes back, so `RoomView` remembers it) gets no Rejoin and is not told to send.
  Closing or reloading the tab asks first while `heldInTab` is true, as it does during a take, since Rejoin
  reloads), `error` ("Can’t reach openMeet" with Try again; with `connectFailed` it reads "We couldn’t connect you to
  the call", with `DoorActions` without a message and a closed Disclosure "Details" that holds `state.error`, which the
  plain one does not draw). The paragraphs of `removed`, `replaced` and the plain `error` are one `role="alert"`,
  without the h1, which takes the focus and is read already; the terminal ones
  release the shared screen, camera and mic unless a take is live. `peer-left` (the mesh emptied, or `room-closed`) renders
  WaitingRoom ("Everyone else left"): the tab stays in the room, camera on, and resumes when someone
  joins. A host whose browser can record gets **Continue alone** in the waiting room, alone or
  after everyone left (never while connecting, never on a present-only device). `RoomView`
  keeps that choice while the tab stays in the room (`alone`) and from then on renders
  `CallStage` for `waiting`, `connecting` and `peer-left` too, drawn as `in-call`, so
  Record, the countdown, the teleprompter and the media board are there with nobody else in
  the room. The hook's phase is not changed by it.
  **The tab title and the link preview.** `RoomView` is the one writer of `document.title`:
  `useDocumentTitle` (`hooks/use-document-title.ts`) sets `roomTitle(phase, slug)` while the page
  is visible and `hiddenTitle(...)` while it is hidden, on every change and on `visibilitychange`,
  and puts back the title it found when it unmounts. `roomTitle` reads "Get ready · <room> ·
  openMeet" in the lobby, "Waiting · <room> · openMeet" in `waiting`, `connecting` and
  `peer-left`, "In <room> · openMeet" in the call and plain "openMeet" on every status screen;
  `<room>` is the slug only when `isRoomName` says a host chose it, so a random slug gives "Get
  ready · openMeet", "Waiting · openMeet" and "In a call · openMeet". `hiddenTitle` puts `● REC `
  in front during a take (`recording` or `finalizing`), then `(n) ` for the unread chat messages
  (`CallStage` reports them through `onUnread`, and 0 when it unmounts) plus the host's people at
  the door, then the base, or "<name> wants to join" for one knock and "<n> people want to join"
  for several. An ended screen (`ENDED_PHASES`) names no knock. A knock in a hidden tab also plays
  one 660 Hz chime (`useChime`, below). The title names the room, and in a host's hidden tab a
  guest at the door, so both reach the browser's history and tab strip, and PostHog's `before_send`
  deletes `properties.title` from every event before `scrub`. The link preview is static:
  `app/r/[slug]/layout.tsx`, a Server Component (the page is `'use client'`, and `metadata` works
  only in a Server Component), exports `metadata` with the title "Join the call · openMeet" and
  the description "You’ve been invited to a call on openMeet. The host may record it.", the same
  pair as Open Graph, no image. The export serves one `/r/placeholder/` shell for every room, so
  every room's preview shows the same words and names no room.
  `Lobby` keeps the hand-off, and the capture lives in `useLobbyCapture` (`hooks/use-lobby-capture.ts`),
  which runs in `Lobby` above every early return and opens nothing for a producer or a Present only
  device. Its `handedOffRef`, which the hand-off sets, keeps unmount from stopping the MediaStream
  handed to `useRoom` (ownership transfer — load-bearing).
  A capture that `reacquire` was still opening when the stream was handed over is stopped as
  it arrives and the handed-over stream is left alone, and Join hands over the capture the
  `MediaManager` holds at that moment, so the call never gets a stream the lobby stops and no
  capture stays open behind it. A capture that the first preview, Try again or `reacquire` was
  still opening is stopped as it arrives after any hand-over (Join or Present only), and so is
  one that arrives for a run of the mount effect that was cleaned up (`mmRef` is cleared then).
  Join is off for as long as `reacquire` is opening a capture (the `reopening` state draws the
  button disabled and the line under it reads as it does with the preview down; the form's
  submit checks `reopeningRef`, so Enter does nothing either), so a person who presses
  Microphone only, or presses it again for the camera, and then Join joins with the capture that
  arrives, or with the earlier preview when it is refused. Join also does nothing when the seat
  question is answered while the echo-cancellation answer has stopped the microphone and its
  replacement has not arrived (`micStoppedRef`), and the person presses Join again once the
  preview is back; Try again asks for the microphone alone when Microphone only is on.
  `Lobby` **requires a name**: one that is empty once trimmed never joins, and the name field is in a
  form, so Enter joins. In `HostLobby` and `GuestLobby` Join is `aria-disabled` only while there is no stream or
  `reopening`; with a blank name it stays on, a line under it says "Add your name to join.", and a
  press turns those words into the field's error (`aria-invalid`), puts the focus in the field and
  does not join, until a name with a non-space character is typed. Only `ProducerLobby` and
  `PresentLobby` keep their submit button disabled while the name is
  blank. Which page it is comes from the host token: `isHost` starts from
  `getHostToken(slug, { promote: false })`, a read that writes nothing, so the first paint is
  already the host's; the effect after it copies a token that an old version left in session storage
  into local storage (`lib/host-token.ts`). All six lobbies (`HostLobby`, `GuestLobby`, `CheckLobby`,
  `SoloLobby`, `ProducerLobby`, `PresentLobby`) are `theme-dark` and share `LobbyHeader`; the parts they share (`PreviewTile`,
  `DevicePickers`, `TroubleRow`, `BrowserNote`, `NameField`, `RecordingDisclosure`, `InviteLinks`) take their colours from that scope. The name is kept for the tab in session storage (`lib/join-name.ts`,
  `om_name`), so Try again, Rejoin and Back to the lobby, which reload the page, find it again;
  another tab or browser starts with an empty field. Directly under it the main join form has an optional **title** field
  (`maxLength` `MAX_TITLE_LENGTH`; not on the producer, Present-only or check screens; on a phone `GuestLobby` renders it right after **Join now** linked with
  `form="join"`); Join does not depend on it. It also has mic/camera device pickers (`changeDevice` re-acquires with the chosen
  `deviceId`, new-stream-before-stop-old). Under the name the join panel has one checkbox, **I’m on speakers (reduce echo)**
  (`ListeningField`). Ticked is the answer `speakers-ec`, unticked is no answer: no `listening` field is
  sent. The answer is kept in `localStorage` as `om_listening`, and only a stored `speakers-ec` is read
  back, so an old `headphones` or `speakers` leaves the box unticked. Ticking it opens the microphone
  again with `echoCancellation: true` (`micConstraints`), and unticking it opens it without; noise
  suppression and gain control stay off either way. For that one
  change the microphone is stopped before it is asked for, because a browser can give a second capture of
  an open microphone the processing of the first; the preview is taken down with it, so Join is off until
  the new one is open (the box is `aria-disabled` meanwhile, so it keeps the focus), and stays down
  with Try again when it cannot be opened. The camera, microphone,
  quality and frame-rate pickers are off for as long as the preview is down, so only Try again and
  **Use microphone only** open a capture then (in the preview callout **Use microphone only** and **Use
  camera**). **Use microphone only** is off while a preview is being
  opened and none has failed (`!stream && !previewError`), and it is `aria-disabled` while another
  capture is being opened, so it keeps the focus after its own press. Try again does nothing while
  `reopeningRef` is set and sets it itself (`retryPreview`; the first preview, which nobody
  pressed for, does not), so neither asks for a capture beside one on its way. The callout stays up,
  with Try again `aria-disabled` and still focused, until the answer is there; when it is the same
  refusal again the words do not change, so its title goes through `announce`, as does the line under
  the preview when a change fails twice in the same words. A change of camera,
  microphone, quality, frame rate or echo cancellation made while another is being opened is not
  taken (`reopeningRef`), so a second capture is never asked for meanwhile. In **Recording
  settings** and **Trouble with camera or mic?** the focus then goes back to the choice in force once
  the camera is open (`ui/Segmented`). Under **Frame rate**, **Shape** (`om_portrait` in `localStorage`,
  `'1'` for portrait and anything else landscape) opens the camera again like a change of quality and
  is passed to every capture the lobby opens. It is not on a phone, which ignores a stored `'1'`, and
  it is absent while Microphone only is on. While portrait is chosen the Framing guide is not drawn,
  and a line says so when the camera's track is not taller than wide. When the microphone does not report the echo
  cancellation it was asked for (`getSettings().echoCancellation` `false` or missing), the box stays
  ticked, its hint says the microphone will pick up the others, and the answer sent is `speakers`
  (`shownListening`), so the host's name tag never claims processing the microphone did not get. The
  line under the box also tells a guest that the host sees the answer, ticked or not; a host is not
  told so, because the host's own answer is shown to nobody. A blocked/missing/busy camera or mic shows in the preview
  as a warn `Callout` with Try again and **Use microphone only** (or **Use camera** when the
  microphone alone was asked for) on every lobby page; the words come from `previewProblem`,
  which says "Microphone is blocked" when only that was asked for. The callout and the tile share one
  grid cell, so the box is as high as the callout needs, never lower than the tile, and a phone shows
  every button without scrolling inside it. A producer's lobby opens no camera or mic and joins with a zero-track stream.
  **Use microphone only** opens the microphone alone
  (`chooseMicOnly` calls `reacquire` with the camera choice `NO_CAMERA`, for which
  `cameraConstraints` returns `false`), so a person with no camera, or with one that is
  blocked or busy, joins as a recorded participant; **Use camera** on the tile opens the first listed
  camera as well. While the preview holds no video track it shows the person's initial, and
  the camera toggle, the framing guide and the camera, quality, bitrate, shape and frame-rate
  controls are absent. With no preview at all (the microphone is being opened again) the mode
  is the choice, `camId === NO_CAMERA`: the controls stay hidden and the placeholder reads "Allow
  microphone". On the Guest lobby and the Guest check page (`!isHost && !solo`), the permission overlay reads
  "Allow camera and microphone" (or "Allow microphone") and explains why access is asked, ending
  "Nothing is sent to the host before you join.", while Host and Solo keep "Allow camera and mic" /
  "Allow microphone" and "Choose Allow if your browser asks." Every lobby `PreviewTile` draws the
  **Microphone only** chip with **Use camera** beside it and the mode sentence under the tile while
  `micOnly && stream` (below `20rem`, a phone with large text, the chip and **Use camera** stand under the
  tile in a grid row of their own, as **Framing guide** does with the camera on), and moves focus after `micOnly` or `previewError` transitions when focus fell
  back to `document.body` (to **Use camera**, to the host's quiet **Use microphone only** or the
  guest/check/solo camera toggle button via `camButtonRef`, or to the mic toggle after **Try again**).
  `HostLobby` also passes `hostLobby` to `PreviewTile` for its gear and quiet **Use microphone only**
  under a working preview. `BrowserNote` (`components/lobby/BrowserNote.tsx`), backed by
  `guestGuidance(canRecord, customUa?, customTouchPoints?)` in `lib/browser-guidance.ts`, replaces
  `guestRecordingGuidance` and `PreviewTile`'s old `recordingNotice`: `GuestLobby` renders it right
  after `RecordingDisclosure` (with **Copy link to open in Chrome** when the browser cannot record or is desktop
  Safari, copying `location.href`, and no button on phones that can record), and `CheckLobby` renders it in
  the right column below `PreflightPanel` (giving hosts the Chromium/Brave warning when `!isRecordingSupported() || !isFsAccessSupported()`).
  `GuestLobby` reads `isPhone()` once on render (no CSS `order`, no duplicate copy, no `useNarrow`); because
  `app/r/[slug]/page.tsx` mounts `RoomView` only inside `useEffect`, `navigator.userAgent` is already settled on
  first render with no mismatch or layout jump. On a phone (`iPhone`, `iPad` in UA, `iPod`, or `Android`, including
  Android tablets) the join column puts **Join now** near the top with `gap-4 lg:gap-x-10` on the outer grid:
  `UnsavedRecordings` above `BackupsPanel`, `form#join` (**Your name**, **I’m on speakers (reduce echo)**, **Join now**,
  quiet line, and the `#preflight` jump link without `lg:hidden`), the optional title field (`form="join"`), the early
  line, `RecordingDisclosure` once, `BrowserNote`, `TroubleRow` + `PreflightPanel`, `MoreWaysToJoin`, the two-line
  **Before you join** section (omitting `"Use Chrome or Edge on a computer."`), the host-browser hint, and
  `InviteLinks` + `SingleKeysSwitch`. Computers, narrow computer windows, phones in desktop-site mode, and iPads
  reporting as Macs (`isPhone() === false`) keep the stricter order with consent above **Your name**.
  Where the host's browser cannot record MP4 or has no folder access
  (`hostLobby.canSave` is false) `HostLobby` is headed "Get ready to join": a danger `Callout` says
  where recording works, with **Copy openMeet address** (its title and first sentence are said once through `announce`, and
  it is in no live region, which would read it again when the button's words change); **Join without recording** takes the place of
  **Join now**; **Recording settings**, the "Ready to record" badge and the line about where recordings
  go are left out. A browser in which only the folder access is missing also reads which Brave flag to
  turn on, because Brave does not say that it is Brave.
  The strip along the preview's bottom edge says whether the microphone is heard (`MicStatus`, an
  `AnalyserNode` in `PreviewTile`): "Waiting for permission", "Say something to check your mic", then
  "Mic OK" from the first frame that peaks at `MIC_SILENT_PEAK` until the stream changes or 10 s of
  digital silence have passed (`MIC_DEAD_PEAK` and `MIC_SILENT_AFTER_MS`, the numbers of the watch in a
  call), which bring "No sound from your mic yet" until the next sound, "Too loud.
  Turn your microphone down." from a frame above `MIC_CLIP_PEAK` until 3 s have passed without one, or "No sound
  from your mic yet" after 8 s of running analysis without one, and at once while the microphone is
  switched off, muted or ended. A suspended `AudioContext` says nothing and a hidden tab counts no silence. The
  strip is high enough for the longest of these lines, so a change of the line moves nothing on the
  page. While waiting for permission below a `16rem` container width (for example a narrow phone at doubled
  browser font size), the waiting message and this strip stack in two grid rows with `VideoTile` spanning both
  so every line can be read by scrolling; at the normal font size a phone from 320 px wide on keeps at least `18rem`, so
  nothing jumps when the camera opens. With large text over a working preview it grows over the buttons on the picture:
  it lies above them (`z-1`), so its words stay readable, and lets a press through to them. It is not drawn under a preview error.
  The lobby's readiness panel (`PreflightPanel`) shows a `Callout` for each check that warns or
  fails (the MP4 recorder, the WAV master, browser storage, the connection), in a `role="status"` that stays
  mounted while it is empty; a check that passes is not drawn. With `recording={false}` (a host who
  cannot save, or a guest whose browser cannot record) only the connection is checked on screen, while
  a failing MP4 check is still appended to **Copy result**. **Copy result** (`CopyCheckResult`) copies every check, the
  passing ones too, headed by the microphone's line from the preview: each lobby page keeps the
  `MicStatus` that `PreviewTile` reports and hands it to the panel, which neither draws it nor counts it in
  `onLevel`. `PreflightPanel` no longer renders **Test mic** or **Wear headphones.**: `HostLobby`
  and `SoloLobby` render **Wear headphones.** under the panel inside `{stream && (...)}`, and `CheckLobby`
  renders it under `TroubleRow` inside `{stream && (...)}`,
  while `GuestLobby` already shows it in **Before you join**. `DevicePickers` holds only Camera,
  Microphone, Speaker and the optional `micTest` slot, wrapping by available width (`flex-wrap`,
  `grow basis-44`) so three lists do not squeeze into a phone's 400 px column on wide screens; on `GuestLobby`, `CheckLobby` and `SoloLobby`,
  `TroubleRow` (`components/lobby/TroubleRow.tsx`) folds `DevicePickers`, **Test mic** (gated on an
  audio track, with its 2-line hint), **Camera settings** (when the camera offers controls, returning
  focus on close), **Use microphone only** (with its 2-line hint) and `RecordingControls` into one
  closed **Trouble with camera or mic?** row. On `GuestLobby`, **Present only** sits inside the
  closed **More ways to join** row (after the host-browser hint on a computer, and between `TroubleRow` +
  `PreflightPanel` and **Before you join** on a phone). **Test mic**
  (`components/MicTest.tsx`, `lib/mic-test.ts`) is an audio-only `MediaRecorder` on the previewed
  microphone for five seconds, played back from an object URL that is revoked when the clip
  ends; a green check then stands beside the line that says so. Leaving the lobby aborts it, so that recorder never runs into the call. The call's
  microphone menu (**Test your mic**) opens the same test in a modal `Dialog` that `CallStage` mounts beside the
  control bar. The dialog says that everyone in the call can hear you while you test and ends with "Test deleted.";
  the lobby keeps its own sentence. The clip plays out of the speakers, where a person being recorded would record it
  again, so it is offered only while nobody is: `blocked` is this page's own take (being saved
  too), `roomRecording` or a countdown. While it is true the row is `aria-disabled` and reads
  "Available between takes", and an open dialog closes as it turns true, which unmounts
  `MicTest` and aborts the recorder.
  Leftover backups are listed in the join panel, beside Join: for a host and on the record-alone page under
  **Backups on this device** (`BackupsPanel`, Download and Delete), for a guest in `SafetyCopies`. A guest's
  copies of the newest take of this room that are not marked `delivered` (`lastUndelivered`; never a take
  recorded alone, and never shared screens by themselves; a shared screen only when it began before the last piece
  of the take's camera or audio copy was written, so not one of a later take that the host has, and not one shared after
  those copies had stopped early: it stays in the list) stand in a warn `Callout`, **Part of your last
  recording may not have reached the host**, with a box that starts ticked. **Safety copies in this browser**
  opens a dialog with every copy, each **Delivered** or **Not confirmed**, or neither when it is marked `finalized`: that one is this person's
  own as the host, and has no **Send to host**. One that is not confirmed and is of
  this room can be chosen there with **Send to host**, eight at most; the choice is handed to the hook on join.
  Only the ordinary guest lobby chooses by itself: Present only sends a choice too, but shows none.
  A row goes only when its files are gone: `deleteBackup` rejects when storage is unavailable or refuses, and
  the row then stays, with an alert. **Delete delivered copies** deletes only those marked `delivered`.
  Both lists say "openMeet or the browser can delete them, so download what you need soon." when one of the
  copies is marked `finalized` (`markFinalized()`, below), and name the browser alone when none is.
  The record-alone page says so too, and says how to send a copy only when the list has one that can be sent (`sendable`).
  A host's interrupted takes of this room are listed there in a warn `Callout` headed **Your last recording wasn’t saved**
  ("2 recordings weren’t saved" for more), first in the column on `HostLobby`, and announced once. Each has a line
  "Take 3 · <time> · <size>" (no take number when its notes cannot be read) with Save
  to folder and Delete; both are `aria-disabled` while a save runs, and a save that left something out
  says so in an alert and keeps the row. When the host's own file is among what was left out and its backup is
  listed on the page, the alert ends "Your own backup is under “Backups on this device”."
  The host's lobby copies the room link alone (**Copy**, **Copy link only**) and as a message to paste
  (**Copy invite message**, `inviteMessage`: the calendar entry's text under "Join here:", ending
  "and a red REC badge shows while recording.").
  `?check=1` on the room link (`isCheckLink` in `RoomView`; the host's **Copy check link** inside
  **More ways to join** in the lobby, `CheckLinkCopy`, builds it) renders `Lobby` with `checkOnly`, which draws `CheckLobby`:
  a dark page with `LobbyHeader` (no badge), the **Check your setup** chip beside **Nothing is recorded on this page**,
  a `verdict()` summary in an always-mounted `role="status"` region, `BrowserNote`, closed `TroubleRow` (with `rowRef`),
  `PreflightPanel` (`copyResult={false}`, memoized checks reported via `useEffectEvent`), **Wear headphones.** under `TroubleRow`,
  **Go to the room**, `InviteLinks` at the bottom (keeping **Copy check link** for hosts), and `TelemetryNotice short` in the footer.
  It waits for the connection check to answer and a sound to be heard before saying **You’re all set** (a connection `warn` counts as
  a problem while other warnings stay under the verdict), updates when a camera track ends, renders microphone problem callouts outside
  the verdict live region (with **Choose another microphone** opening `TroubleRow` and focusing `Microphone`, also when the mic is off
  while its button stays on), and copies a one-sentence summary with no device names, room slug, or display name (using
  `PreviewError.refused` for blocked errors and the tile callout title for other preview errors). The hidden join form,
  `RecordingDisclosure`, and the backup and unsaved-recording lists are absent; it never calls `join`. A link that also carries
  `producer=1` or `present=1` is that link, and `check` is ignored. `?audio=1` (`isAudioLink`)
  is handed to the lobby as `audio`: the first preview opens the microphone alone, as it does
  when `localStorage` holds `'1'` under `om_mic_only_<slug>` (a storage that throws, or holds
  anything else, is "not set"). Either way `camId` is `NO_CAMERA` before the capture answers, so
  Try again asks for the microphone alone. The link preselects and does not lock: **Microphone
  only** can still be pressed for the camera, and the Room's seat rule answers that. The join form
  writes the key when it hands a stream to `onJoin` (`'1'` if the stream has no video track, the
  key removed otherwise, inside a `try`); a producer's and a Present-only join do not write it,
  and the check page only reads it. A link that also carries `producer=1` or `present=1` is that
  link and opens no capture.
  `?view=host` and `?view=guest&name=<name>` (`parseViewLink` in `lib/view-link.ts`) make the page a
  view of one person, for an OBS browser source or a second screen. `RoomView` never renders `Lobby`
  for it, ignores `producer`, `present`, `check` and `audio`, and from an effect guarded by a ref
  (StrictMode runs effects twice) calls `join(new MediaStream(), viewName(link), true)` with no
  click: a producer with no camera or microphone, listed as "View of <name>". It renders `CleanView`
  in every phase except the ending ones (`not-found`, `full`, `replaced`, `removed`, `refused`,
  `error`, `left`), which keep their `StatusScreen`. `CleanView` is one `<video>` on black with no
  name tag and no controls; `findViewed` picks the person from `remotePeers`, and when their camera
  is off (`viewCamOff`, the rule `useStageFeeds` uses) their initial is drawn and the sound plays on. The
  person is named by role (the host) or by display name (a guest) because a peer id changes on every
  socket and a client id is never shared. A guest is never found by name when they are the host, a
  producer or a Present-only device. A browser that refuses sound to a page nobody clicked
  (`NotAllowedError` from `play()`) gets the element muted so the picture runs, and a **Turn on
  sound** button; any other refusal is ignored. A view with no `name`, or any other `view` value,
  joins nothing and reads "This view link is incomplete" and "The host can copy it again in the call."
  While it waits, the page is a heading and a second line (`Message`), with no logo and no focus of its own: it runs inside a stream.
  `?view=stage` makes the page the stage view: `stageCells` draws one cell per presented screen
  (`remoteScreens` order), then one per person `isStagePeer` accepts (`remotePeers` order), in an
  equal grid that fills the page (one column for one cell, two for two to four, three for five or
  more), each cell black with its picture `object-contain`, the initial for a person whose camera is
  off, and no name or ring. It joins as "Stage view". Every cell's sound plays: the page holds one
  sound state, so when any cell's `play()` is refused with `NotAllowedError` every cell is muted
  and played and one **Turn on sound** button shows, and pressing it unmutes and plays them all; a
  cell added later plays with sound. A guest the host set as not recorded (`notRecorded` exactly
  `true`) is left out, and so is a screen they present. With no cell it reads "Waiting for someone
  to join".
  `?solo=1` (`isSoloLink`) renders `Lobby` with `checkOnly` and `solo`, which draws `SoloLobby`, so a guest
  records themselves alone: the heading reads "Record on your own", there is no join form, the lobby draws closed
  `TroubleRow` (`solo`), **Wear headphones.** below `PreflightPanel`, no `RecordingDisclosure`, no
  recording notice and no **Audio** picker, and nothing joins
  the room and no socket opens beyond the room lookup. `SoloTake`, drawn beside the preview, owns
  the recording: **Start recording** begins a `RECORD_COUNTDOWN_S` count (`CountdownLeft`, **Cancel** to stop it), then two
  `BackupRecorder`s on the preview stream, a camera one in the directory
  `openmeet-backup-solo-<ts>-<slug>` and, where PCM capture is supported and the stream has a
  microphone track, a WAV one in `openmeet-backup-solo-audio-<ts>-<slug>`. Nothing leaves the
  browser. **Stop** lists the take as `Take <n>` with its length and **Download** links named
  `openmeet-solo-<slug>-take<n>_<UTC start>.mp4` and `.wav` (take numbers begin at 1 on every visit, so the
  start time keeps a later visit from replacing a file), and a callout says whether it was kept in browser
  storage. Where `isFsAccessSupported()`, **Save to folder** asks for a folder on every press and writes the
  take's blobs there with one `FileWriter` per file; the row then names the folder. A cancelled picker changes
  nothing. Any other error says "Couldn’t save to that folder. Download the files instead." and leaves the row,
  and `discard` removes the file that was open only if it is still empty. Any warning from a recorder shows an
  alert for the take, and a `beforeunload` prompt guards a running take and any take with files that is neither
  kept nor in a folder.
  `useTakeGuard` holds the wake lock while a take runs. `onPhase` reports `idle`, `counting`, `recording` or
  `saving` with the take number to `SoloLobby`, which draws them in the header's `RecBadge` (no badge for the
  host, in a browser that cannot record, or without a preview) and the red ring on the preview. From the
  **Start recording** press until both recorders have answered the stop, `Lobby` takes no capture
  change: `SoloLobby` calls `capture.markLive`, which writes a ref that `reacquire` checks first, and the camera, microphone,
  quality, shape, bitrate and frame-rate controls, **Use microphone only** and **Use camera** are disabled.
  The browser that holds the room's host token is told to use the room, and a browser that
  cannot record is told so, in both cases with no **Start recording**. The take reaches the host
  from the room's ordinary lobby: a guest finds it in **Safety copies in this browser** as "Recorded
  alone" with **Send to host**, and the host's `BackupIntake` saves it as a returned backup. The
  solo page lists the takes already kept in the browser under **Backups on this device**, read once when the
  page opens, with **Download** and **Delete** and no **Send to host**; a take recorded during the
  visit is listed under the record button until the page is opened again. The page has the
  teleprompter, the same script per room as the call's: **Teleprompter** opens one panel in a `fixed
  inset-0` wrapper over the page, with the editor or, while it is read, the text in its place
  (`Teleprompter`), and opening it asks nothing of the capture.
  `WaitingRoom` (post-join, alone, connecting, or after the peer left): self-cam (initial avatar when
  the camera is off) with mic/cam toggles (the lobby's `round` keys, from `PreviewTile`) + role-aware copy + Leave. A host sees `InviteOptions`
  (`components/Invite.tsx`) in a card there: the plain link, **Copy invite message**, **Copy link
  only**, **Who can join** (`RoomAccess`, once the Room has sent `room-access`) and **More ways to
  join**; under it `FolderRow` where this browser can save. A `KnockNotice` for each person at the
  door is drawn in a row between the header and the page (`notices`). `RoomView` passes all of it
  in `waiting`, `connecting` and `peer-left`; a guest gets none.
  In the call `InvitePopover` is the key **Invite** in CallStage's status bar, for a host in every phase,
  except while a count runs. It opens the same `InviteOptions` in a dialog that is not modal and
  hangs from the bar's bottom edge. The dialog is never higher than what the window has under the bar,
  which it measures while it is open, and scrolls inside itself, but it keeps at least 160 px.
  A press outside is told by `composedPath()`, because some buttons in it are gone by the
  time the press reaches the window. `MoreWaysToJoin` with `links` copies the producer link, the
  Present-only link, the microphone-only link, the host view link, the stage view link and
  the record-alone link (the plain link plus `?producer=1`, `?present=1`, `?audio=1`,
  `?view=host`, `?view=stage` or `?solo=1`, the flags `RoomView` reads) and says what each is.
  The lobby preview and the
  local camera tile (WaitingRoom and call) are mirrored via `VideoTile` `mirror` — display only, the
  recordings are not; a rear camera, a screen or a remote tile never is. **Mirror my picture** in
  the call's camera menu turns it off for the own tile in the call, not for the lobby:
  `lib/mirror.ts` keeps one choice per browser in `localStorage` as `om_mirror`, where `'0'` is
  off and anything else, or a storage that refuses, is on. Only `useStageFeeds` reads it, so no
  recorder, capture or message ever does. Producers get no mic/cam
  controls and no media board in the call.
  `components/PeoplePanel.tsx` is the list of the people in the call, for the host and, to read, for a producer, opened by
  **People** in the control bar as a tab of the `Drawer` (on a phone, in a `Sheet`; below), either
  of which gives it its title and its close button. From the top: "Waiting · n" while somebody
  waits at the door, each with **Let in** and **Refuse**; "In the call · n", the number in the
  status bar, which lists a present-only device and does not count it; and **Room access**. A row
  is a group whose name says all that the row draws: the name, **Host**, **Guest n**,
  **Producer n** or **Present only** (the number is `personTag`'s, the one in chat), microphone,
  camera, and whether a take records them. The host's own row (`self`) is first and has no menu.
  Without `actions` the list has no menus at all and never says that somebody is recorded, only who is not (a producer, and who the
  host set so): that page cannot know. A producer gets it so, with no row of their own, no one waiting and no **Room access**,
  while somebody else is in the call. A person the host muted sees their own mic button off
  and a notice that says so, and during their own capture that their recording
  has no sound until they turn it back on. The button is there while someone else is in the
  call and also, with nobody else, once the Room has sent the host `room-access`. While someone waits at
  the door the key carries the number and is named "People, N waiting to join".
  **Room access** (`components/RoomAccess.tsx`) is one closed row that names the current choice. Its list,
  "Who can join", sends one `room-access` per choice: **Anyone with the link** (no lock, no waiting room),
  **Ask me first** (no lock, waiting room) or **Nobody new** (lock). The Room lets in everyone who waits when
  the waiting room goes off, so with somebody at the door **Anyone with the link** first asks "Let everyone
  in?", with **Cancel** focused. Under **Advanced** a switch opens the passcode field and sends nothing by
  itself: until the Room says that a passcode is set, the line under it says that guests are not asked yet.
  What is typed stays in that component. A control that goes away with the focus in it gives the focus to the
  marked choice or to the switch, never to the page, where one letter switches the microphone.
  Each other person's row has one button, **•••** ("More for <name>"), and one menu (`ui/Menu`, under the
  row, scrolled into view), and one menu or question is open at a time. **Message privately** puts the
  person in chat's To field and shows Chat, not through `openPanel`, which would put the newest private
  sender there. **Mute** and **Remove from call** can cost a recording, so they ask in a `Callout` under
  the row (a blocking dialog would stall the tab that writes the take) with **Cancel** focused and
  last. **Remove** always asks; **Mute** asks only while that person's recording runs: during a take, or
  while an interrupted one can still be resumed, for somebody who is recorded. The same test
  decides whether the question about removing says that their recording here ends. The Mute question goes
  when the take ends, and the question's action ignores the second press of a double-click, which would
  land on it from the menu. **Ask to switch microphone**, **Ask to switch camera** and **Ask to restart
  connection** go out through `askPeer`; a producer's and a present-only device's menu has the last one
  alone, and neither has **Mute**. A present-only device gets no private message. **Copy view link** is
  there for a guest who has a camera tile and a name: it copies the plain link plus `?view=guest&name=`
  and the name through `encodeURIComponent`.
  A line below the list then says "Asked <name>. They answer on their own screen.", "Could not ask <name>.
  Try again.", "View link for <name> copied." or "Couldn’t copy the view link for <name>." It has no live
  role: an effect on it speaks it once through `announce()`, politely, or assertively when it is a
  failure, and it goes after eight seconds (`ASKED_LINE_MS`): it says what happened, not what is
  true from now on.
  The focus goes from a question back to **•••**, and from a row that goes away to the selected tab, or to
  the sheet: on the page itself one letter switches the microphone.
  `components/HelpAsk.tsx` is the question on the asked person's own screen, a `Notice` (below) in
  `CallStage`'s tray unless the take is being finished, with **Restart** and
  **Not now**, titled "Maya asks you to restart your connection" (`hostName`, or "The host"), and
  "Your recording goes on." during their own capture. It takes no focus, and is
  spoken politely, once. For
  `microphone` and `camera` its title is "Maya asks you to switch microphone" or "…camera"
  and the first button is **Choose microphone** or **Choose camera**: it clears the ask, closes
  the open panel, which hides the control bar on a phone, opens the asked person's own menu for that device (the
  other menus closed), and moves focus to its arrow button, or to the first row of the microphone's menu in a five-key bar (below), which has no arrow for it. The box is a `data-picker-container`,
  so the press that opens the menu is not read as a click outside it. Nothing is switched by the
  ask or by **Choose…**: a device changes only when the person presses an item of their own menu,
  through the existing `handleSwitchMic` / `handleSwitchCamera`, and no device list leaves their
  browser.
- **`components/Stage.tsx`** — the people in the call, in tiles of one size, other people first and
  you last. One container (key `tiles`) holds them however many there are, so somebody who joins or
  leaves never remounts a `<video>`. `tileWidth(count)` gives the widest 16:9 tile of which that many fit the
  container, 12 px apart, as one CSS value in container units (`cqw`, `cqh`): the browser works out
  the rows, with no breakpoint and no measuring in script. Below 640 px two people alone, with no share and no card, have sizes of their own (`PAIR`):
  over each other at the full width, 62 % and 38 % of the height, while the container is taller than wide, else two
  upright tiles side by side. They are classes on the same elements, so no picture is mounted again. `card` is drawn in the same container before the tiles (key `card`) and
  counts as one of them: at least a tile's size and never under 20rem wide, so large text makes it taller, and then the stage's outer
  box scrolls. `CallStage` passes one, "Everyone else left", while a host's take runs, nobody is in `remotePeers` and
  `state.leftInTake` is not empty: **End & save** is `onEnd`, and **Keep recording alone** hides it until somebody has joined and
  left again, with the focus on `stage-main`, where it also goes when the card goes by itself
  with the focus on one of its keys. The alarm (`useProblemAlert`) has the sentence while the card shows. The condition itself, also after
  **Keep recording alone**, feeds one assertive `announce()` and "Recording alone" in the status bar, which a bad track of the host's own replaces. A Present-only device has a tile for
  itself only while nobody else has one and it shares nothing. While a screen is shared the tree stays the same: an
  area with the key `screens` comes before the container, which only gets other classes, so a share that starts or ends
  mounts no camera `<video>` again and each person has one. From 768 px, and from 640 px in landscape (a phone held sideways), the container is a column beside the screens, 40 %
  of the width and at most 345 px; elsewhere it is one row 96 px high under them. Every shared screen is drawn, the first in `remoteScreen` and the rest in
  `otherScreens`, each keyed by its stream, side by side where the people are a column and stacked elsewhere. Over the
  first one, in the `presence` slot of its tile, `sharingNote` says whose it is ("Sam is sharing their screen"; `useStageFeeds` makes the text).
  On the host's page, while a take runs, `screenChip` and `otherScreens[].chip` go in the `laneChip` slot of those tiles: `LaneChip` with
  `screen`, "Screen recorded", for the `peerId` of that entry in `remoteScreens` and never by a role or a guessed name. It shows only while
  that person has a screen file and every one of them is `ok`, and only while `links` says that the connection to them is up. The sentence leaves it room; under 24rem of width the chip is its icon.
  Somebody who shares
  their computer's screen sees a card, "You’re sharing your screen", with **Stop sharing** and no
  picture of it ("Everyone in the call can see your screen." shows
  only when `hasViewers` is true, which `CallStage` passes as `remotePeers.length > 0`); while somebody else shares too there is no card. With
  `companion` the card says "from this device" and that the device has no camera or microphone.
  Whoever presents slides, a rear camera or a photo/video gets that
  feed back as a viewfinder via `localScreenStream`, alone or, as the `own` entry of `otherScreens`, beside other people's
  screens, with `SlideControls` in a strip under slides. Both the card and that picture carry `ownNote`, the sentence
  that says whether what you share is saved. `shareNote` (`lib/share-note.ts`) is the only place that writes it, from the role, the
  host's first name and three facts of `CallStage`: this share goes into a take, a take runs and has it (not while `SCREEN_NOT_SAVED` or the reason `screen-not-reaching` shows), and the guest sends the recording later. With `presentOnly` (a guest's Present-only device)
  it says in a take that the share "is recorded and saved on the host’s computer, not on a server". In a take the last two come from
  the recorder: `CallStage` asks `readOwnShare` of `useRoom` at once and then every second. It answers `saved`, `later` or null: null when no screen
  recorder runs, when the host's file falls more than 16 MiB behind the recorder, and on a guest's page when the host left the take, the share's channel
  is not open or its sender gave up. The red dot beside the sentence (`ownNoteLive`)
  shows only while the share is being saved on the host's computer. When the recorder says that the running take does not have the share, there is no sentence:
  the alert says it. `CallStage` renders `<Stage>` and
  keeps optimistic mic/cam local state; tiles show `localName (you)` / `peerName`
  (role fallback). Before the name the host's tile has a **Host** pill, and after it a person whose
  microphone is off has the muted mark (`micOff`), except on your own tile, where the **Mic** key says it.
  At the top right a guest the host set as not recorded has **Not recorded**, unless the feed brings a
  `laneChip`, which takes that place: on the host's page, while a take runs, the size of a recorded person's camera file, or what is wrong with their files. In a tile under 320 px wide (one of many on a phone, the
  column beside a presentation) a container query leaves out the words of the marks; their accessible
  names stay. The `laneChip` keeps its words down to 9rem. A tile is keyed by `StageFeed.id` (`local`, or the peer id), so a `<video>` stays its person's own and goes on playing when somebody else leaves. `reconnecting` lays "Reconnecting…" over that `<video>` while the link of that person is lost; somebody who dropped out of the host's take has such a tile too, with no stream and the chip "Stopped". While one other person is on the stage, their tile is drawn once their own camera
  stream has arrived (only yours until then); with two or more, every person listed has a tile, an
  initial until their stream arrives. Responsive: `h-[100dvh]`, which scrolls up and down
  only when the bars do not fit, as with the browser's text at 200 %, where the stage keeps a height that grows with
  the text, while somebody shares, when it is never under 14rem, or 18rem when you share, so that the shared picture is never squeezed
  away, while the drawer is open, when it is never under 15rem, so that the message field is in view, or in a very low window (400 % zoom): there the stage keeps room for its notices, 24rem while somebody shares,
  and the chat sheet may use all the height above the keyboard. `CallStage` draws `<Stage>` in one box at every width. It fills `stage-main`, and
  over a sheet, of a panel or of a menu (`sheetOpen`), it ends at the sheet's top edge (`ABOVE_SHEET`, from `NoticeTray`, which ends there too), so both people stay in view above it.
  The control bar is `flex-wrap` + safe-area,
  a full-width row under the stage and the panel beside it. A guest who is not a present-only device has five keys in a narrow window (`five`): **Mic**, **Camera** with its
  arrow, **Chat**, **More** and **Leave**, each with its word, in one row that wraps only with large text. The toolbar then has `data-five`, and the keys
  follow it through `group-data-five/bar:` classes. Sharing and the microphone's menu are rows of **More** there, and **Stop and save my recording** has a
  line of its own above the keys, before them in the page too: the groups of keys are one keyed list, so `RecordKeys` moves without mounting again.
  **More**, the camera's and the microphone's menu are a `MenuSheet` each there: a `Menu` in a `Sheet` with `above`, which stands on the toolbar and
  takes the focus rules of `Menu`. `five` waits only while the rows for a file are in the page (More's **Share** step, the Share menu), so turning the phone never takes away the
  field that a chosen file comes to; otherwise the change closes every menu. When it changes and the key with the focus goes, the focus goes to **More**. That panel is one: `panel` in `CallStage` is `chat`, `people`,
  `show`, `take` or null, and `shown` is null too while the tab of `panel` is not offered. `take` is **Tracks** on the host's page while a take runs,
  and **Take** after it; the start and the end of a take close it, so neither opens in the place of the other by itself.
  The key of both is the host's line in the status bar. `components/Drawer.tsx` draws it as a 360 px column with a tab for each: Left, Right, Home and End
  change the tab, Escape closes it and the focus goes to the key of that tab. A key of the bar moves the focus into the
  panel, to the message field where there is a mouse and to its tab otherwise; a drawer that opens by itself, as at the end of a take, takes none,
  and a take that ends while the host is in chat or has put the focus in a panel leaves that panel open. On a phone
  there is no drawer: chat, People, Show, Tracks and Take are a sheet each, and the control bar is hidden while
  one is open. `CallStage` mounts one
  `ChatPanel`, never two: `useNarrow()` (`(max-width: 639px)`, false where the browser has no
  `matchMedia` change events) puts it in the drawer or, as `variant="sheet"`, in
  `components/ui/Sheet.tsx`. The sheet is a `dialog` that is not modal, takes the focus itself so
  that the keyboard stays down, and is at most half of the height the keyboard leaves, and never
  over the status bar. `useKeyboardInset` writes the keyboard's height as `--kb` on the sheet, from
  `visualViewport`, less what lies under the sheet's box, as the bar does under the **Show** tab; the sheet sits that far above the bottom, so the message box is above the
  keyboard. **To**, the line under it, the chip that names the person chosen and the message box are one block that stays at the sheet's
  end while the rest scrolls; where even the block has no room, **To** scrolls away inside it. A
  field that has the focus, in chat or outside it, keeps it when the window's width puts chat in the
  other place, as long as it is still shown: the marker's note hides while a panel covers the bar. The
  teleprompter's text on the stage stays while a panel is open, and so does the bar under a phone's sheet of the
  **Show** tab, because somebody who reads a script needs the Mic key. Chat says "Chat is saved
  with the recording while a take runs.", in the drawer also "Private messages aren’t saved.", only while **To** is on Everyone, and not to a person the
  host set as not recorded: `chat_<id>.txt` leaves out private lines and that person's lines. The bar's wrapper (`relative z-35`) is a
  stacking context, and a menu's own level counts only inside it: the wrapper's level is what draws
  an open menu over the tiles and over a waiting notice (`z-30`), and under an alert or the
  recording-start line (`z-50`). A key's accessible name starts with the word on it, and the word
  says its state (**Mic** or **Muted**, **Share** or **Stop**), so a person who speaks to their
  computer can say what they see. A key that is off is `aria-disabled`, not `disabled`: it keeps
  the keyboard's place and `ControlButton` drops the press. `VideoTile` takes `fit` (cover/contain) +
  `className` for its size: the width of the stage’s tiles, or filling the place of a shared screen. A picture taller than wide (a phone held
  upright) is always drawn whole, as `contain` does, whatever `fit` says: the tile reads the
  shape on the video element's `loadedmetadata` and `resize` events and starts again as not
  tall when its stream changes. During a take, `useTakeGuard` holds a screen
  wake lock and surfaces calm notices if the tab was backgrounded (on a phone, by `isPhone()`, `CallNotices` says
  that in words of its own, and only while the page records) or the battery drops to 10%;
  the tab title's `● REC ` while hidden is `RoomView`'s, which composes the whole title (above).
  `useOverloadWatch` polls `useRoom().readLoad`
  every 5 s while a take records (audio the WAV recorder had to pad, and whether the browser
  reports a live encoder as limited by the CPU) and shows a notice for the rest of the take once
  the device is not keeping up; the notice offers low-power mode (`useRoom().setLowPower`), which
  makes `sendEncoding` send a quarter-size camera picture at the floor bitrate and a shared screen
  at 4 fps on every connection, leaves every recorder alone, and stays on until turned off.
  Switching the mode starts the readings over, and while it is on only lost audio counts.
  The More menu's **Stop incoming video** (`useRoom().setIncomingVideoOff`,
  `state.incomingVideoOff`) is the other mode a tab keeps for itself: every connection stops
  taking the other side's video, and `useStageFeeds` shows the other people as initials (`camOff`)
  while it is on. The call's sound, what this tab sends and every recorder are left alone.
  While it is on, a notice says so with **Show video**, and `Stage` (`onShowVideo`)
  lays a note with the same button over a screen someone else presents: over the tile, not in
  its place, because that tile plays the shared sound.
  **Notices float over the stage and never move it.** `components/CallNotices.tsx` is the place every
  notice of the call is drawn: it holds the tray and decides from `CallStage`'s values which notices
  exist and of what kind. What it reads stays with its owner (`CallStage`'s `micDismissed`,
  `useTakeGuard`, `useOverloadWatch`, `useRoom`). A notice of something that is still true has no
  `fadeMs`, so it stays while it is true; the line after an interrupted take was saved is always a
  warning, because it also carries what was not saved. A host whose browser cannot record or save
  reads where to start a room instead, with a button that copies openMeet's own address, not the
  room's. `components/ui/Notice.tsx` is one message:
  `alert` (red, stays), `knock` and `offer` (a question), `warn` (amber) or `toast` (neutral, a
  green check when something worked), with at most two actions. Long words scroll inside
  it, so its buttons stay in view. It has no live role: an effect says
  its title and text through `announce()` when it appears and when those words change, leaving out
  what is `aria-hidden`, so a percentage ticks in silence. Its owner decides whether it exists and
  what a dismiss does; the only thing a `Notice` times is its own fade (`fadeMs`), which waits
  while it is hovered or holds the focus. `components/ui/NoticeTray.tsx`, inside `stage-main`, only
  lays them out by kind: alerts, knocks and offers, and warnings from the top, toasts above the
  control bar, or at the top on a phone while a panel hides that bar. In a window under 640 px without
  a sheet the warnings stand above the bar too, over the person's own tile and not over the other one,
  and the preview of a new chat message stands in the same box, right over them.
  When they are taller than the stage they scroll inside it; "Recording started." stands under the box that
  scrolls, so it is never clipped. An alert is seen whole the moment it comes: the tray measures its
  alerts and that box stays as high as they need, up to a limit, so on a stage lower than that they lie
  over the control bar (never over a sheet), and an alert that is new or has new words is scrolled
  into view, the page too where it scrolls; words that are `aria-hidden` do not count. So is that preview. Focus stays where it is, and nothing else moves the box.
  A lost connection is drawn from `state.links` and `state.leftInTake`, by `CallStage`. Everybody but the host reads of the link to the host
  only: a warning at once, an alert after 60 s (`useLongerThan`), and nothing while the page says that the host or the room is gone. What the alert
  says of the recording depends on whether this browser records now, on `safeCopy` and on whether anything is still being sent (not with "send later", nor once a file's sending has stopped). A `blocked` link is an
  alert on every page, and one to somebody who is not the host stands in a notice of its own beside the host's.
  The host reads who dropped out of the take (`lost` and `recorded`), and one list feeds that alert, the line "Sam disconnected" and one tile
  each, so **Dismiss** takes all three away. A guest's camera or WAV that is `quiet` in `useTrackHealth` gives the host an alert with
  **Ask Sam to restart** (`askPeer`). The alarm gets the titles of the alerts, never a warning and never the seconds.
  Over a sheet (`covered`) they start at the very top and end at its top edge (`ABOVE_SHEET`), as the pictures do,
  also while the keyboard is up; `chatSheet` of `CallNotices` is `sheetOpen`, so a menu's sheet on the five keys counts as well. The tray has
  no `z-index`: a `Notice` is `z-30`, over the sheets (`z-20`) and under the open menus of the control
  bar (`z-35`), or `z-50`, over those menus, when it is spoken assertively (an alert, the line that a
  take started).
  `components/RecordingNotice.tsx` is the first toast: the consent text. It is drawn in the render
  that learns a take runs, assertively spoken, 16 px, for 8 s, and again for the next take. It says
  what of this viewer's is saved and where, the first that is true: set as not recorded, a browser
  that cannot record, a Present-only device, a producer, the host (the folder's name), a guest who
  sends the recording later (the host saves their call audio during the take), any other guest. The host's first name comes from `CallStage`
  (`hostName`), and "the host" stands in for a missing one. A viewer set as not recorded also reads
  a toast of its own, 16 px too, for as long as that is true.
  `components/BackupNotice.tsx` shows returned backups as notices in that tray: the
  host's Save to folder / Not now on an offer, the percent and a Stop while bytes move, a stalled
  transfer's own amber line with its **×**, and the saved or failed verdict on both sides, with offers
  held back while a take records or saves. A saved verdict goes by itself when a take starts or
  an offer arrives after it, so its count is never read as part of the next offer; an offer
  that was already there when it was saved leaves it on screen. A guest reads that the backup may be
  deleted only when the latest send of every backup is saved, dismissed rows included, and
  `state.backupUnsent` is false. The failed row names whose safety copy it is and whom to ask (`sendersOf`), and has
  **Dismiss** on both sides; the host's press tells the engine (`onDismiss`), which frees the file's name. A guest reads
  that the copy is still on this device while every failed file is whole in browser storage; one that is only in this tab
  (`tabOnlyIds`) is to be downloaded, or, while the bar shows no links (`downloadsHidden`: a take runs
  or is being saved), after the take. **Download my copy** there is the failed file itself, which `CallStage`'s `copyOf`
  finds by its transfer id among the files of this tab: a copy sent from the lobby has no link, and no other file stands in.
  `components/KnockNotice.tsx` is the host's knock for each person at the door of a room with a
  waiting room: their initials (`components/ui/Avatar.tsx`), "<name> wants to join" ("Guest" when
  the name is empty, with " (Producer)" or " · Present only"), **Let
  in** and **Refuse**, at most three and then a toast "and N more waiting". It is drawn in a take
  too, and for no one but a host. While the People panel is shown it lists the same people, so then the
  notice draws nothing (`listed`, from `CallNotices`' `knocksListed`) and still speaks and chimes. The two buttons answer with `admitPeer`. Its notices are silent
  (`speak={false}`): an effect on `waiting` makes one `announce()` of the people whose peer id is
  not yet in the set of ids it has spoken ("Ana, Bo want to join"), then adds them, for a host only.
  While the tab is hidden the same effect plays one chime for such a run of new knocks, never
  again for a person already in the set (`useChime` in `hooks/use-problem-alert.ts`: one 660 Hz
  tone of a quarter second at the recording alarm's gain, through the alarm's `playTones`, on an
  `AudioContext` of the notice's own, made on first use and closed on unmount; without
  `AudioContext` it does nothing, and it never throws).
  The waiting screen, which has no tray, and the call each mount a `KnockNotice`, so `RoomView` holds that set
  (`heardKnocks`, beside `chatNumbers`) and gives it to both (`heard`, and `CallStage`'s
  `heardKnocks`): a guest still at the door is not spoken again when the call replaces the screen.
  Without a set given, a notice keeps one of its own.
  `components/FileNotice.tsx` does the same for a file a participant picked to send the host
  (`kind: 'file'`), in words of its own: the host's question names the senders (one sender with
  their initials), and under it each file as
  it will be called in the folder and the total size. Its **Save to <folder>** (`saveTo` in
  `BackupNotice.tsx`: a long folder name is cut on screen and whole in the button's name) and **Not now**
  answer only the files that notice shows. The sender's notices say waiting, with a spinner in the icon's
  place (`Notice`'s `waiting`) and that a running take comes first, sending, paused while
  its own take records, saved, or, in amber, not saved. For a file that was not saved the host reads whose it is, that nothing of it was
  kept or that the disk is full, and whom to ask again. `BackupNotice` skips those items.
  `components/SendFile.tsx` is **Send a file to the host**, above the message box in
  `ChatPanel` on every page but the host's: it picks one file and refuses, with the reason
  under the button, a type that is not on the list, an empty file and one over 100 MB
  (`sharedFileProblem` in `lib/shared-file.ts`), in a `role="alert"` line. The host's page makes the same checks again
  when the offer arrives.
- **Speaker** (`lib/speaker.ts`, `hooks/use-speaker.ts`): one output device per browser plays
  the call, kept in `localStorage` as `om_speaker`; `''` is the system default. The call's
  microphone menu has a **Speaker** section under the microphones (`components/SpeakerRow.tsx`):
  one `menuitemradio` row for the system default and one per output the browser names
  (`speakersIn`: none where `setSinkId` is missing, which hides the section). `setSpeaker` stores
  the choice, and the menu stays open so the next one can be tried. The lobby has the same choice as a row under its
  microphone picker, filled once when the preview starts (`listSpeakers`). Every `VideoTile`
  that is not muted follows it (`followSpeaker` calls `setSinkId` on its `<video>`), so the
  other people's cameras and a presented screen move together, and a tile mounted later starts
  on it. A chosen device that the browser refuses, or that is not listed any more after a
  `devicechange` (`dropIfGone`, listening while a tile follows the choice or a picker shows
  it), puts the choice back on the system default: the browser plays nothing through an
  output that has gone away and does not move the sound by itself. An empty list changes
  nothing, because without microphone permission the browser names no output.
  `playLocally(stream)` plays a stream on this device through an `<audio>` element that
  follows the choice: the media board's pads and a presented video's monitor use it and
  connect nothing to their graph's own output, because the browser suspends a graph whose
  output device goes away, and those graphs also feed the call and the recordings. Nothing in
  `hooks/` or `lib/` that records reads a media element, so no file depends on the choice.
- **The More menu** (`components/bar/MoreMenu.tsx`) — the last key before Leave holds the show
  tools and the rarer switches, by role. A host has **Show tools** (Teleprompter, Rundown, Sounds,
  Volume), **In the call** (Raise hand, the reactions), **View** (Pop out, Stop incoming video),
  then **Use in OBS** and **Keyboard shortcuts**. A guest has **In the call** (Raise hand, the
  reactions, Teleprompter, Volume, Sounds), **Connection and view** (Send my recording later, Stop
  incoming video, Pop out) and Keyboard shortcuts, and while their own recording runs **Mark this moment**
  and **Mark with a note** come first; a producer has **Share** (the rows of the
  Share menu, `PresentRows`, or **Stop sharing** alone while something is shared), Teleprompter, Volume and Keyboard
  shortcuts, and no Share key in the bar. With a guest's five-key bar the menu is a `MenuSheet` without the group titles, in the order Raise hand, the reactions, the marker rows, Teleprompter, Volume, Sounds, Send my recording later, Stop incoming video, Share, Microphone options, Pop out, Keyboard shortcuts. **Share** there is a second step in the same sheet, with the rows of the Share menu, and **Stop sharing** takes its place while something is shared; **Microphone options** closes the menu and opens the microphone's own. **Teleprompter**, **Rundown**, **Sounds** and **Volume** open the **Show** tab on that tool and close the panel when
  the tool is on screen (`toggleShow`). A present-only device has no More key. A row whose prop is `null` is not drawn, so
  `CallStage` decides what there is. A row keeps one name and carries its state in
  `aria-checked`; the line under it is its description. Every row closes the menu, which hands focus
  back to the key, except **Use in OBS**, which copies the room's address with
  `?view=stage` alone, never `location.href` (a host's own address can hold the host token), and
  says in its own line whether it worked. The key's name says what waits: "More, 1 script waiting"
  with a **1**, else "More, someone is turned down" with a dot.
- **`components/LevelsPanel.tsx`** — the **Volume** tool of the **Show** tab (not on a present-only device,
  which plays nobody): a slider for each person who has a tile. `useStageFeeds` keeps the values (`volumes`, 0 to 1 by `peerId`) and gives each to
  that person's `StageFeed.volume`; `VideoTile` sets it as the `volume` of its `<video>`. It is
  this tab's playback only: nothing is sent, and no recorder, backup or call-audio copy reads a
  tile's element. While someone is below full volume the More key carries a dot and its row says so.
  Each row also has a meter of what arrives from that person, read before the slider: while the
  tool is on screen one `AudioContext` of its own holds a `MediaStreamAudioSourceNode` and an
  `AnalyserNode` per stream, connected to nothing else, and a 100 ms timer writes each bar
  straight to the DOM. Another tool or a closed panel closes the context.
- **Raise hand** — a row of the More menu at every width, ticked while the hand is up (not for a
  producer or a present-only device, which have no tile). `useRoom().setHandRaised` keeps the choice
  in a ref and in `state.handRaised` and sends it with `presence` as `handRaised: true`; the field
  is left out while the hand is down. Presence is sent again to everyone who joins and after a
  reconnect, so a late joiner sees a hand that is already up. `PresenceBadge` draws the
  mark at the top left of that person's tile, a white pill, and `useStageFeeds` gives the
  person's own tile the same mark. It also names a camera that is off and a shared screen, for a
  screen reader only. `CallNotices` gets the names of the people who have a tile and a raised hand
  (`raisedNames`, never this person's own) and shows each a toast, "Ana raised a hand", for 8 seconds or until the
  hand goes down. The toast speaks it; the status bar's live region does not. Two people of one name are told apart by
  counting.
  Nothing of it reaches a recorder, a file or the crash copy.
- **Name tag title** — the text from the lobby's title field. `Lobby` hands it to
  `chooseTitle` (`lib/name-tag.ts`, held in a module value like `lib/listening.ts` and typed
  per visit, kept nowhere); `joinedTitle()` gives `useStageFeeds` the text for the person's own
  tile, and `titleField()` is spread into the `presence` that `sendPresence` sends, so it
  goes again to everyone who joins and after a reconnect. A page keeps what it receives on
  that person's `RemotePeer.title`, read through `titleFrom` by `applyRemotePeerPresence` on
  every presence, so a presence without a valid title leaves the person with none.
  `titleFrom` turns each run of control characters and line breaks into one space, so a
  title is one line, and a title with no visible character (only zero-width or direction
  marks, say) is not a title.
  `useStageFeeds` gives each camera feed its title (`StageFeed.title`, passed on by `feedProps`);
  a screen tile has none. `VideoTile` draws it as a second line of its own inside the name
  tag, smaller and lighter in weight, and the tile is a CSS container: below 320 px wide (one of many tiles
  on a phone, the low row of small tiles under a shared screen) the line is hidden by a
  container query, with no measuring in script. The tag's tooltip holds the name and the
  title. The title is drawn only as text, and reaches no file, the People panel, chat or the
  waiting room.
- **Show look** — the colour of the name tags and a logo. `ShowLook`, a **Name tag colour**
  group of seven round radio swatches inside **Room options** in the host's lobby (not on the
  check page), saves the choice at once with `saveLook`
  (`lib/look.ts`) under `om_look_<slug>` in `localStorage` and in a module value, for a
  browser that blocks storage. The host's call page reads it with `readLook` and sends it as
  `look` from its `role-assigned` and `peer-joined` handlers beside `sendPresence()`, also
  when it is plain, so a colour the host took away is taken away for everyone. Every other
  page keeps what arrives in `RoomState.look`, read through `lookFrom`. `RoomView` hands it to
  `CallStage`, which sets the custom property `--om-tag-bar` on its root element from
  `ACCENT_HEX` (the colour is the page's own constant, never the sender's text), and
  `VideoTile`'s name tag draws a left bar from it. No file holds the look.
  The logo is picked with **Add a logo** (**Change logo** and **Remove logo** once there is
  one) under the swatches, in the same `ShowLook` inside **Room options**. `logoFrom` decodes the picked file with
  `createImageBitmap`, redraws it on a canvas so that neither side is over `LOGO_MAX_PX`
  (never scaled up) and keeps `toDataURL('image/png')` only when `isLogo` accepts it; the
  file's own bytes are never stored or sent, and a picture that cannot be used shows a line
  with `role="alert"` and leaves the saved logo as it was. `lookFrom` keeps a `logo` only
  when `isLogo` accepts it, so one logo is held per page and each new `look` replaces it.
  `CallStage` draws it as an `<img alt="">` inside `stage-main`: top left, 32 px high below
  the `sm` width and 40 px from it up, at most 96 px wide, `pointer-events-none`, at `z-10`
  so the notices (`z-30`) are drawn over it. It is only ever an image source, never CSS or
  markup. It can lie over the top left corner of the first tile, where a raised hand and a reaction
  are drawn, so while there is a logo `CallStage` also sets `--om-marks-top` on its root element and the
  marks and the status of every tile, and the sentence over a shared screen, start below the logo. It does the same while the rundown's line is on the stage. Without either they take `VideoTile`'s own distance.
- **Send my recording later** — a ticked item in a guest's More menu, first under
  **Connection and view** (not for the host, whose files are written directly, and
  not for a guest the host set as not recorded or whose browser cannot record, who have
  nothing of their own to hold back). It calls `useRoom().setSendLater`; while
  `state.sendLater` is on, a toast says that the recording
  stays on this device during a take and goes to the host after it. The item is disabled
  while a take is being saved, and while a take records once it is ticked, because that take
  cannot be streamed again; unticked it can be ticked during a take. What a deferred take
  does is under `setSendLater` in "Call orchestration" and under `defer()` in the
  `chunk-sender.ts` bullet; it reaches the host afterwards as a returned backup, offered by
  the guest's page when the host ends the take.
- **Reactions** (`components/ReactionMenu.tsx`, `components/ReactionBadge.tsx`,
  `lib/reactions.ts`) — a row of four in the More menu, under Raise hand (`REACTIONS` in the
  protocol: thumbs up, clap, laugh, heart). `ReactionMenu` draws the four as items of the
  menu it sits in, which owns their keys; the caller's `onReact` closes it. The row is there at
  every width: four small buttons, and below the `sm` width four that share the row.
  `useRoom().sendReaction` puts the choice in `state.reactions` under `OWN_REACTION` and sends `reaction`; one that arrives is put
  there under its sender's peer id. `takeReaction` is the one gate for both: a code this build
  knows, one a second from one sender, the rest dropped before any state changes. `CallStage` draws
  an entry on that person's tile as `ReactionBadge` (`key` = the time it was taken), which removes
  itself `REACTION_SHOWN_MS` (3 s) after that time with a timer of its own, so a tile drawn again
  shows what is left of a reaction or nothing. The pictures are elements of the page: no
  recorder, file or crash copy holds one.
- **The control bar's keyboard** (`components/ui/Menu.tsx`) — the row of keys is a
  `role="toolbar"` named "Call controls" (not the wrapper above it, so the camera
  settings strip stays outside). Every bar button stays a Tab stop, with no
  roving tabindex; `toolbarKeyDown` adds Left, Right, Home and End over the row's enabled, visible
  buttons in DOM order, wrapping, and lets every other key pass, so **A**, **V**, **C**, **T**,
  **M** and **N** still work on a focused button. It is off while a deck is shown, because
  `SlideControls` owns the arrows then (except from inside a dialog, and while a phone's sheet covers the slides), and it ignores keys from inside a menu or a sheet. The microphone,
  camera, present, record and More menus are each a `Menu`: the caller keeps the open state, the
  trigger and the `data-picker-container` around both, and its close-the-others rule. While open, a
  `Menu` closes on a click outside every `data-picker-container` (HelpAsk's box is one, so the
  press that opens a menu is not read as a click outside it), and on Escape, or Tab from an item,
  after it has put focus on the trigger (the container's `aria-haspopup` button, never another
  key, which the next Space would press) when focus was in the container; Tab is not prevented,
  so it goes on from the trigger.
  Opened from the keyboard (Enter or Space on its focused trigger, which leaves the trigger
  `:focus-visible`) it focuses its first enabled item (or first reachable item when none is enabled); a click or tap keeps focus on the trigger,
  so no ring shows and the single keys still work. Opened with nothing in its container focused,
  as **Choose microphone** does, it leaves focus to `CallStage`, which puts it on the arrow, or on the first row of the
  microphone's menu where the bar has no arrow for it. That menu gives the focus to **More** when it closes there, and so does the microphone test.
  `menuKeyDown` moves among the
  reachable `menuitem*` entries with Up and Down (wrapping), Home and End, and typeahead (letters
  typed without Ctrl, Cmd or Alt and less than 500 ms apart make one prefix, and focus goes to the
  next entry after the current one whose name starts with it; Space is left to the entry), and
  stops and cancels every printable key there, so no
  single-key shortcut fires from inside a menu and Firefox opens no Quick Find. An entry that is
  `aria-disabled` stays reachable (pressing it does nothing) so screen readers hear why it is off;
  a natively `disabled` entry, or one hidden at this width, is skipped. Down on the trigger of a menu that a pointer
  opened enters it. Choosing an entry that closes its menu puts focus back on the trigger, unless
  the entry put it somewhere itself: the Share menu's rows put it on the Share key, because sharing
  disables the arrow and a button disabled while it has focus drops the keyboard's place. The Share
  menu's two file rows are buttons that click a hidden file input in the same press, so the browser
  opens its file window.
- **`components/MarkerNote.tsx`** — a chapter marker with a typed note. A press of the Marker key,
  **M**, or a guest's **Mark this moment** goes through `mark` in `CallStage`, which calls `onMark` and shows
  what became of it as a toast in the notice tray (`CallNotices`'s `marked`, a new `seq` for each press):
  "Marker at 12:31" with **Add note** on the host's page, "Marker added" on a guest's, or "Marker
  not added: the host can’t be reached." when `onMark` answers `null`. A pad of the media board and a
  segment of the rundown call `onMark` themselves and show no toast. `useMarkerNote` holds the note
  that is open in the take that is running, with the marker it is for, and listens for **N** (ignored
  while typing, as **M** is); **Add note** opens it for the marker of the toast, and a guest's **Mark with a
  note** opens it for none. **Save** on a marker calls `useRoom().noteMarker`, which finds it by identity (two
  can share a second) and changes its label in the take's list and in the crash copy's notes, so the
  chapters file has one line for it. **Save** without one calls `mark` with the moment the field
  opened, and until then there is no marker. The toast and the field go when the take ends.
  `MarkerNote` is the field: it sits at the bottom of the stage from 640 px up, above the teleprompter's text when that is there
  (`--dock`), where the notices end above it (`peer-data-note` in `ui/NoticeTray.tsx`), and at the top on a phone, under a text or
  the rundown's line at the top (`--over`), where the keyboard covers
  the bottom and where it hides with the control bar while chat is open; opening the field there closes the open panel. A note is the marker's label in `chapters_<id>.txt`,
  `sync_<id>.json`, the summary and the crash copy's `take.json`. The field takes at most
  `MAX_MARKER_LABEL_LENGTH` characters (`packages/protocol/src/constants.ts`): the length the Room and
  the host accept from another participant, and the length the crash copy reads back.
  `useRoom().addMarker(label, at)` cuts every label this page makes to that length (a media
  board pad's file name can be longer) and places the host's own note at `at`, the moment its
  field opened, because typing takes seconds; nothing of `at` is sent, so a guest's note is
  placed when it reaches the host, like every relayed marker.
- **`components/Shortcuts.tsx`** is the call's keyboard and the list of its keys, mounted once by
  `CallStage`. A key is not wired to an action: a bare letter typed outside a field
  presses the button that carries it in `aria-keyshortcuts` (`ControlButton`'s `shortcut`: **A**
  microphone, **V** camera, **C** chat), so a button that is disabled or not on
  screen has no key; one that is in the document but not displayed is skipped (`checkVisibility`). A
  letter that no visible button carries runs its entry in `actions`, while the toolbar is on
  screen: that is **T**, which opens and closes the teleprompter's editor, because it is a row of a closed menu; a present-only device
  is given no `actions`. A held key, and a letter pressed with Shift, Ctrl or Cmd, is left alone.
  **Keyboard shortcuts** in the More menu and the **?** key open the list: `CallStage` holds `open`,
  and no button is drawn. A present-only device has no More key, so its `Shortcuts` is mounted
  without `open`, keeps a **?** button of its own (from `sm` up) and sits last in the status bar
  (`StatusBar`'s `shortcuts` slot), where the button opens the list with the single keys off too.
  The list is a modal `Dialog` ("Keyboard shortcuts", with a **Close** button): 640 px and two
  columns ("In the call", "For the host") for the host, 480 px and one column, with the two marker
  keys, for everyone else. While it is open the page behind it is inert and A, V, C, T, M, N, Alt+R
  and Alt+S press nothing (`modalOpen()`), and **?** closes it again, from its switch only while the
  single keys are on. While another modal is open (a confirm), **?** opens nothing, so the list
  never stacks on it. A count starting (`counting`) closes the list, and so does a Take starting
  (`recording`), for a list opened during the count, so the count and the line that says recording
  started are seen and spoken. **M**
  (marker) keeps its own handler in `CallStage` and **N** (marker with a note) its own in
  `useMarkerNote`; both are only listed. **Alt+R** is carried by Record and **Alt+S** by the host's
  End & save: two chords, so the key that starts a take can never end one, each under whatever keeps
  its button off or away. With Alt held the letter is read from `keyCode`, because Option+R types ®
  on a Mac: `keyCode` is the letter the layout has on that key, or the key's place on a layout
  without Latin letters. `code` is the place alone, and Colemak has R where QWERTY has S. The single
  keys (A, V, C, T, M, N and **?**) can be turned off, for a person whose speech input types
  letters. `hooks/use-single-keys.ts` keeps one choice per browser in `localStorage` as
  `om_single_keys`: `'0'` is off, and anything else, nothing stored or a storage that refuses is on.
  Each of the three listeners (`Shortcuts`, the **M** effect in `CallStage`, `useMarkerNote`) asks
  `singleKeysOn()` as a key arrives, so a change is in force for the next key. Escape, the focus
  trap and handing focus back are the native dialog's: focus returns to what held it before the list
  opened, which is the More key when its row opened it. The list holds the switch (`useSingleKeys`,
  `setSingleKeys`) with a hint that says what it does on and off. The lobbies of the host (inside
  **Room options**), a guest, a producer and Present only have `SingleKeysSwitch`
  (`components/ui/Switch.tsx`, with the hint "A, V, C, T, M, N and ? work on their own. Turn this
  off if you use voice control or dictation."), so the keys can be off before the call starts. The
  check page (`checkOnly`), which joins no call, and Record alone do not have it. While the keys are
  off, `ControlButton` leaves a one-character `shortcut` out of `aria-keyshortcuts` and of the tooltip,
  the Marker key and a guest's two marker rows drop the key they name, and the list's hint says they are off. Alt+R
  and Alt+S are chords and stay on. The four slide keys (**Right** and **Page Down**, **Left** and
  **Page Up**) are `SlideControls`' own listener and are only listed, as one row whose key caps
  (`ui/Kbd.tsx`) read "Left arrow" and "Right arrow"; they are not single letters, so they stay on
  while the single keys are off.
- **The Show tab** (`components/ShowTab.tsx`) — the tools a show is run with, one at a time, in the panel beside the
  stage: `CallStage` holds which (`showTool`) and gives the list, Prompter and Volume for everyone but a present-only device, Rundown for a
  host who can record and Sounds for a host or a guest. With one tool there is no choice to draw; without any there is no tab. `openShow` and `toggleShow` are the one
  way in, from the More menu, **T** and a present-only host's **Show rundown** key, and closing the panel gives the focus back to that
  key. `chooseTool` is the one place where a tool is chosen, by those and by **Show tools**, and the only one that calls
  `onOpenMediaBoard`: for Sounds, while there is no board. Making the board puts another audio track on every connection and
  gives the next take two channels, so the tab as it opens, the other tools and an effect never do it. On a phone the tab is a `Sheet` named after its tool. What lies on the stage for these tools is one column in `stage-main`,
  beside `Stage` and never around it, so no `<video>` moves: the teleprompter's text and the rundown's line. The column lets presses
  through and starts under the red alerts, whose height `ui/NoticeTray.tsx` writes as `--alerts` on `stage-main`. `CallStage` measures the
  column and writes `--least`, what every key of the text and two of its lines need, on the box around the stage and the panel, so that a
  window too low for them scrolls; `--dock`, the height of a text at the bottom, above which the notices, the note field and the chat pop-up stay, and
  `--over`, where the last thing at the top ends.
- **`components/Rundown.tsx`** — the host's running order for a show. `useRundown` is called by `CallStage`
  (`hasRundown`: only for a host who can record), so the place in the show outlives the panel, which is mounted only
  while it is on screen; the place is dropped when the take ends. `RundownPanel` is an editor outside a take: one segment per line
  (`parseRundown`, `lib/rundown.ts`), saved on every
  change to `localStorage` under `om_rundown_<slug>` and never sent. During a take it lists the segments with the
  running one marked, says which is next (a `status`, so that a press is heard) and has one button, **Start segment**.
  Starting a segment calls `onMark` with its name, the entry the marker button
  uses, so a segment has no path of its own: it is a chapter marker in `chapters_<id>.txt`,
  `sync_<id>.json`, the summary and the crash copy. Nothing starts by itself when a take
  does. `RundownChip` is the running segment in one line on the stage: a long name is cut short there, the time never.
  A line may end in a planned length in minutes and seconds (`Interview 20:00`), which
  `parseRundown` takes off the name, so the marker carries the name alone and the length is
  in no file. The running segment has a clock in the list and one on the stage, each a component of its own that draws once a second
  on the segment's whole seconds, counted from its start (`since`), against
  that length, and says by how much the segment is over.
  The list above the button chooses another segment to start next (`picked`). Choosing
  starts nothing, because a keyboard moves through a list one row at a time and a row passed
  on the way must not become a marker; the choice is dropped when a segment starts and when
  the take ends.
- **Pop out** (`hooks/use-pop-out.ts`) — the More menu lists **Pop out <name>** for each
  other person who has a camera tile. `popOut(stream, onEnd)` gives the stream to a muted
  `<video>` of its own, which is never put in the page, and asks the browser for its floating
  (Picture-in-Picture) window once the first frame has come. The person's tile is not
  involved: it keeps playing the sound, so the chosen speaker and the Volume fader apply as
  before, the window survives a change of layout, and nothing that records reads either
  element. `usePopOut` holds the stream that floats; popping out someone else moves the
  window, and leaving the call screen closes it. `CallStage` hands it the streams of the
  people on camera, and none while incoming video is stopped; once the stream that floats is
  not among them (that person left, or a connection was rebuilt) the window is closed and is
  not opened again without a click. A window that did not open, because the browser refused
  it or no first frame came within 3 s (`FIRST_FRAME_MS`), shows as the `deviceError` notice: a title and
  what to do, in amber, as for a device that did not switch and a file that cannot be presented. The browser's own words are not shown.
  The items are not offered on a phone (`isPhone()`: the lens is beside the picture there),
  where `document.pictureInPictureEnabled` is false, while incoming video is stopped, or for
  a person whose stream has not arrived, nor to a producer or a present-only device.
  `public/_headers` needs nothing for it: `Permissions-Policy` does not name
  `picture-in-picture`, which is therefore allowed, and no new document is opened.
- **Camera settings** (`components/CameraSettings.tsx`, `lib/camera-controls.ts`) — the camera menu
  lists **Camera settings…** when the camera behind the call's video track lists any of background
  blur, exposure mode, exposure compensation (shown as **Brightness**), exposure time, white-balance mode, colour
  temperature, zoom, pan, tilt or focus mode in `getCapabilities()`; the list is read only while the menu is open. `cameraControls(track)`
  turns the capabilities and `getSettings()` into the rows (a missing, non-finite or inverted range
  draws none; a value is held inside its range). A moved slider sends ONE `applyCameraSetting` call:
  `applyConstraints` replaces everything the track was asked before, so the request is the track's
  own `getConstraints()` (size, frame rate, device, earlier sliders) with only the `advanced` set
  for that key replaced. The panel keeps one request in flight and sends the newest value that
  arrived meanwhile; a refusal shows a line and re-reads the controls from the track. The stable
  video track's `getConstraints()` and `applyConstraints()` are delegated to the real camera
  track, so the panel works on the track the call holds and a camera switch needs no change.
  The panel is a non-modal `role="dialog"` named by its heading, on its own `.theme-dark` (the page rule in
  `app/globals.css` skips a dialog, so it never darkens a light page behind it). Each slider shows its value
  beside it and in `aria-valuetext` (Brightness signed, "+0.5"; Zoom as "1.4×"); Exposure time and Colour
  temperature stay disabled while their Auto switch is on. Background blur, **Auto exposure**, **Auto white
  balance** and **Auto focus** (`focusMode`, `continuous` or `manual`) are `Switch`es
  (`components/ui/Switch.tsx`, a native checkbox with `role="switch"`).
  **Background blur** is shown only when `backgroundBlur` lists both `true` and `false`,
  and it sends the boolean itself. The blur is made by the computer before the browser gets the
  frame, so the call, the camera file and the backup all carry it.
  Nothing is stored, sent to anyone or written to a file. The lobby and the check page mount the same
  component, for a host from a gear on the preview (`hostLobby`, also for a camera that lists no
  controls) and on the other pages from a button under it, on the previewed video track and keyed by its `id`; that track is the
  one handed to the call, so what is set there is what the call and the recording get.
- **Native controls on the tokens** (`app/globals.css`, `ds` layer) — `ds-range`, `ds-switch`, `ds-check`, `ds-radio`,
  `ds-select` and `ds-seg` draw the browser's own range, checkbox, radio, select and radio group with
  `appearance: none` on the scope's tokens, 24 px minimum targets and borders that survive forced colours. A control
  is restyled only when it carries its class. The range fill reads
  `--p`, the value as a percentage that React sets inline (no `accent-color`, `progress()` or typed `attr()`).
  A colour in `components/` and `app/` is a role (`bg-surface`, `text-fg`): `tests/ratchet.test.ts` fails on a bracketed hex
  class and on `outline-none`, which would hide the focus ring, and names the file.
- **`components/FramingGuide.tsx`** — on a computer the lobby preview carries **Framing
  guide**: a button that lays a rule-of-thirds grid over the preview while the camera is on. For a
  host there is no button: the guide is a switch in Camera settings (`framingGuide`), and the
  component, given `on`, draws the lines alone.
  The page draws the lines over the tile and the component is given no stream, so nothing of
  them reaches a recording or another participant. Not rendered on a phone (`isPhone()`),
  where the preview draws a tall picture whole inside the wide box, so thirds of the box are
  not thirds of the picture.
- **`components/CalendarInvite.tsx`** — sits inside the closed **Room options** row in the host's
  lobby (`Lobby`'s `isHost`), and not on the check page (`checkOnly`), which joins no call. It has
  no inner toggle: when **Session start** (`<input type="datetime-local">`, read on that computer's
  clock) gets focus, it asks `getRoom` for the room's `expires_at` (and asks again on date change
  after a failure), taking it as no later than `ROOM_TTL_MS` from now, and says it in an
  always-mounted `role="status"` line. With a valid time it builds three links in the page from
  `lib/calendar-invite.ts`: **Add to Google Calendar** (`googleCalendarUrl`), **Add to Outlook**
  (`outlookCalendarUrl`), and **Download .ics** (a `data:` address for `openmeet-<slug>.ics`,
  `buildIcs`: one event of `SESSION_MS`, one hour, in UTC, its lines folded at 75 octets). All hold
  the plain invite link and `inviteText`: a short checklist for the guest and a line about
  recording that ends "and a red REC badge shows while recording." Nothing is stored and nothing about the entry is sent to the Worker: the room
  knows no date. A session whose hour would end after `expires_at` gets a line saying so and no
  links, and so does an answer that is not a time.
  In the host's lobby, **Recording settings** (`components/lobby/RecordingSettings.tsx`, built on
  `ui/Disclosure` and `ui/Segmented`) folds Quality, Frame rate, Shape, Audio and a flat **Advanced**
  row (Recording bitrate) behind one closed row whose summary reflects the delivered rate and size
  per hour; `DevicePickers` holds only Camera, Microphone, Speaker and its `micTest` slot. `HostLobby`'s **Title or
  company** field also sits inside **Room options** and stays tied to the join form (`form="join"`).
  It has no `required`: a browser hides the message for a field in a closed row. **Present only**
  and **Copy check link** sit inside the closed **More ways to join** row (`components/MoreWaysToJoin.tsx`).
- **The recording keys** (`components/bar/RecordKeys.tsx`) — between takes the host has the **Record**
  pill, and its arrow while there is a guest to choose. The arrow's menu, "Who is recorded", ticks the
  guests, names the folder with **Change** or **Choose folder** (`chooseFolder`), and says that the
  countdown comes first. The host can also pick the folder in the lobby before joining, and alone on the
  waiting screen (`lobby/FolderRow.tsx`, given a `LobbyFolder` by `RoomView`); `RecordKeys` keeps the in-call **Change** /
  **Choose folder** control. The arrow and the folder action are off during a count and a recovery, so the
  folder never moves under a take. In a take the host has **Marker** and the **End & save**
  pill. A Present-only device has **Marker** too; every other recorded guest marks from **More**. **Leave** asks first
  while this tab's own recording runs (`handleLeave` in `CallStage`; on a guest's Present-only device only while its
  screen is shared). The question closes when the take ends behind it, and the phase is read again after the
  answer, because leaving during the save would start a second one. While the take is saved (`finalizing`)
  both host keys stay mounted and off, the pill reading "Saving…" at the same width, so the focus stays on it;
  **Leave** is off with its reason in a tooltip (`LeaveKey`). The badge reads "Saving Take 2…", for a guest
  "Saving…", the status bar's line "Keep this tab open", and `finalizingCopy` in `CallStage` says who sends
  what to whom. A layout effect there hands the focus from the pill or **Marker** to Record, or to Chat, as the save ends. Record stays off for one second after a save (`justSaved`),
  because it takes the place of End & save and a double press would start the next take. A break is
  End & save, then **Record another take**: a new take with a new id, whose files end in `_take<n>`.

### Call orchestration (`hooks/useRoom.ts`)
State machine `RoomPhase`: `checking→lobby→waiting→connecting→in-call→recording→finalizing→done`
(+ `not-found|peer-left|left|full|replaced|removed|refused|error`). **`waiting`** = joined but alone; → `connecting` when the peer is
present (`role-assigned` peerCount≥2 or `peer-joined`); → `in-call` on remote media. Transitions are
guarded on `s.phase==='waiting'` so a reconnect can't downgrade `in-call`. **`connecting` can end in `error`**
(`connectFailed`), and only for a guest with a host in the room (`waitsForFirstConnection`): `CONNECT_GIVE_UP_MS` (25 s)
after that wait began the page lets go of the room, the camera, the microphone and the shared screen (`release`), and
only then changes phase, so a take that starts in between makes no recorder. It never does so once anybody was connected
to the page, nor while the page has a recorder: a guest who joins during a take is recorded into their own browser while
the page still connects, and stays in `connecting` until the take ends. A take that is about to begin, a running count
included, is asked about again every 5 s, since a count can be cancelled. The wait is kept in a ref, so a reconnect does
not start it again. Waiting at the door does not count: a guest whom a reconnect holds there (`state.door`) is not given
up, and the 25 s begin anew once they are let in. A host, a producer and a view link go on trying. `RoomState` also holds
`localName`, `remotePeers` (per peer: name from `peer-joined`, stream, presence, role,
`notRecorded`, `audioOnly`: true only when the Room's field is exactly `true`), `notRecorded`
(this peer: the host set it as not recorded, so its capture never
starts), `capabilities` (per-peer MP4/WAV from `recording-capability`), `backupTransfers` (a guest's returned
backups, shown as offers on the host), `remoteScreens` (one screen per presenter, oldest
first), `remoteScreenStream` (the first one's stream, or null), `screenSharing`,
`micWarning` (this participant's own mic, from `SwitchableMedia`'s `onMicWarning`: `'silent'`, `'clipping'` or
null; `CallNotices` shows `'silent'` in red with **Choose microphone**, `'clipping'` in amber, and each can be dismissed until the next take starts),
`countdownEndsAt` (when the countdown before a take ends, on this tab's clock, else null),
`leftInTake` (host only: who left while this take ran and is not back, in order, without Present-only devices; an entry goes when
somebody of that name joins or is listed by `role-assigned`, because a new connection has a new id, and all go as the take ends or the Room closes this tab for good; `lost` is the Room's
reason `disconnect`),
`links` (one `PeerLink` for each person in `remotePeers`, by peer id, and none once the Room closes this tab for good: whether the live connection is `up`, when it was first
lost (`lostAt`, kept over `disconnected`, `failed`, a restart and a rebuild, and null until it has been up once), and why it
cannot be made (`blocked`, after a second `failed` in a row or a negotiation that failed: the call screen draws one red notice for each such
person, with **Try again**, which is `restartConnection` and runs only on that press). `connectionWarning` stays beside it: one sentence for the whole page (`CANNOT_CONNECT` in `lib/problem.ts` has the ones by cause), which any connection that connects
clears. The connecting screen and the trouble of a take read that one, the call screen draws `links`),
`heldInTab` (a file lives only in this tab: in memory only, never sent, false at join).
The writers are `beginGuestRecording`, the three `endRecording` setStates, `newTake`, and for a guest also
`sendBackups` (a send changed), `markBackupDownloaded` (a download was pressed) and `onScreenArrived`. A host's take that ended well
sets it when `sync.json` or the chapters did not reach the folder (`!sidecarFiles`), or when trouble in the take
or an empty host file leaves a Backup as the only complete copy and one exists; a save that threw keeps an
earlier true and adds a Backup that exists; `newTake` drops the Backups and leaves it true only while the
last take's sidecars are unsaved, or while a save that failed without an offer (no crash copy, or one that had stopped),
or whose offer was left for later (`leftOnlyHereRef`), left files whole only in this tab: those move into `earlierTakeBackups`
and stay on offer. A **Save what was recorded** that puts the whole take into a folder works it out the same way, and gives the take that folder's name. A host's shared screens count
as Backups here; their links are the host's `lastTakeBackups`. A Present-only page with the host's key can be a guest first and the host after it reconnects to
an empty room: what is still at risk of its takes as a guest then moves into `earlierTakeBackups` too (`offerBackups`)
and keeps `heldInTab` true. A guest's is worked out from two lists of `GuestBackupFile`,
`lastTakeBackups` and `earlierTakeBackups`: it is true while one of them has a file that did not all reach
the host (`notArrived`), that is not whole in OPFS (`tabOnly`, from `BackupRecorder.wholeOnDisk`: every
chunk reached OPFS and none stayed in memory), that the host has not saved, and whose download was not
pressed. A Backup that only has its first chunks in OPFS, because storage filled part way, counts: its
complete copy is the one in the tab. When a take ends, `keepBackups` lists its camera, its WAV and each
shared screen that did not arrive, or that is not whole in OPFS and is offered to the host; moves what
did not arrive of the takes before, and the host has not saved, into `earlierTakeBackups`, a downloaded file too, since a press does
not say that it was saved, and also a file that is only in the tab and that the host was offered and has
not saved, since the notice about it says to download it here; and revokes every other link. A shared
screen's finished Backup comes from `screenStops`, so a stretch that stopped just before the take is
waited for and is whole. A saved earlier file is no longer drawn. `takeTroubleRef` is sticky: it keeps a host's Backups
unmarked, so the lobby lists them, but it holds the tab only when some file is not checked as complete, a Backup has no
file of its own in the folder (`backupFiles`), or one of the host's own recorders failed in the take (`hostRecorder`, `hostPcm`,
`screenRecorders`): its file then ends early and still reads "Complete", and such a failure alone keeps the Backups and holds
the tab too. A host whose Backup sits safely in OPFS beside such a file, or whose save
threw, is asked once more than needed.
`beginGuestRecording` sets it as soon as the guest's local Backup starts, because `phase` becomes `recording` only once the recording channel to the
host opens, and that channel may never open: the connection dropped before Record, or the guest joined
mid-take and had not connected yet. It stays true through the take, and End & save sets it again by the
rule above. With no sender, `endGuestRecording` reports a guest that recorded a Backup as not drained (the
same for the WAV with `wavBackup`), so "Your recording reached …" does not show and its Backup is offered to the
host. With no OPFS (Safari 15.2 to 25, a private window) the Backup has no name to be offered under, so it
stays in the tab as a download and `heldInTab` stays true. A guest whose camera arrived in full but whose
WAV channel never opened offers both files again; the host's intake writes under a free name, so nothing
is overwritten.
`RoomView` calls `useLeaveGuard`
(`hooks/use-leave-guard.ts`) with `phase` being `recording` or `finalizing`, or `heldInTab`, in every
role, and for anyone but the host also while a backup in `backupTransfers` is `offered`, `active` or
`stalled`: closing the tab takes the offer back. `backupQueued` says nothing here, because it stays true
after the save. The hook holds a `beforeunload` listener that calls `preventDefault()` while that is true, so
closing or reloading the tab asks "Leave site?" first and, after a clean save, asks nothing unless a file
of an earlier take is still only here or waits for the host. `SoloTake`
uses the same hook for its own take. iPhone Safari may ignore `beforeunload` (unverified).
The lobby's speakers box reaches the hook through `chooseListening`
(`lib/listening.ts`), the way the bitrate level does through `chooseBitrate`, and rides on
every `recording-capability` this tab sends (`listeningField`); `capabilities` keeps each
peer's, and the host's name tags show it (`LISTENING_TAG`): "on speakers, echo cancelled", "on
speakers" when the browser gave no echo cancellation, nothing for an unticked box, and
"headphones" only from a tab on an older build.
`hostMuted` is true from the moment a host's `peer-mute` turned this participant's microphone
off until they turn it back on: the handler does what `setMic(false)` does (track off,
`presence` sent), writes `micOnRef` itself, and does nothing for a host or a microphone that is
already off; `setMic(true)` clears the flag. `mutePeer(peerId)` is the host's side: it only
sends `peer-mute`, and the panel follows that person's `presence`.
`helpAsk` holds the one ask a host's `peer-help` left on this page (nothing for a host or an ask
`isHelpAsk` refuses, and nothing for a `microphone` or `camera` ask on a page with no
`SwitchableMedia`, which is read from `switchableMediaRef` when the ask arrives; a newer ask
replaces it). `askPeer(peerId, ask)` is the host's side: it sends
`peer-help` and returns whether the send went out. `dismissHelpAsk()` clears `helpAsk` and nothing
else; `restartConnection()` clears it, starts the cooldown of the automatic rebuild
(`lastIceReconnectRef`), and calls `signal.reconnect()`, the path a second `failed`
connection takes, which does nothing after a terminal close. A `reconnect` ask is also taken
down when `role-assigned` arrives again on a socket the page opened again by itself; a
`microphone` or `camera` ask stays.
`removePeer(peerId)` only sends `peer-remove`; the host's state follows the Room's `peer-left`.
`setRoomAccess(change)` only sends `room-access`; `state.access` (null until the Room sends one and
again after a terminal close, kept only in a host tab, read through `readRoomAccess`) follows the Room's answer, so a choice the Room did
not get never shows; it also takes `waitingRoom` and `passcode` (a string, or `null` to remove it),
and `state.access` holds `waitingRoom`, `passcode` (true only for `true`) and the
people at the door, read by `readRoomAccess` (the first eight with a usable `peerId`, names cut
to 64). `admitPeer(peerId, admit)` only sends `admit`. `state.door` is `'waiting'` from the Room's
`door` message until `role-assigned` or a terminal close; it is also `'passcode'`, or
`'wrong-passcode'` when the message says `wrong: true`, while the Room asks for a passcode, and
`sendPasscode(code)` calls `SignalClient.rejoin`. `phaseOnFatalClose` turns `4008` into
`refused`, and `state.refusal` is `'locked'`, `'refused'`, `'busy'` or `'passcode'` for those close
reasons and null for any other.
On the removed side `phaseOnFatalClose` turns `4007` into the `removed` phase, or holds a take
that is running, as it does for every terminal close, with a notice that names the host. A held
`4007` also clears `remotePeers`, `remoteStream`, and `remoteScreens` via `withRemoteScreens`, because the
guest is no longer in the call with them, and the handler closes this page's connections, so nobody
goes on receiving its camera, microphone or screen. A held
close also sets `peerRecording` to false: the host's `recording-stop` cannot reach a closed tab, so
the "Recording" label follows this tab's own `phase` from there and a guest's saved take draws its
backup links. If saving fails after `4007`, `endTake` keeps `phase: 'done'` (so the error and backup
links stay visible) while calling `release()` and clearing the presenting state. A guest's capture that has started but not reached `recording` (its channel to the
host has not opened) cannot be held, having no call screen: on any terminal close it is ended
first through `endRecording({ internal: true })`, its backup kept, and the terminal screen follows.
On a removal (`4007`) the close handler also tells the take's camera, WAV and screen senders to
`giveUp()`: every other page closes its side of the connection on `peer-left`, this page closes its
own, and it has no socket to make a new one, so nothing queued can reach the host. **Stop and save**
therefore waits for no drain, and the track readout shows those tracks as stopped. The handler also writes
`removedRef` itself, and the guest branch of `endRecording` reads it to let go of the camera and the
microphone as soon as they are recorded, as on Leave (a removal that comes while the save already runs
lets go of them when it ends), and to end on `removed` instead of `done`: the removed screen shows with
the backup links, and the effect that lets go on a terminal screen closes the connections and releases
camera and microphone.
`remoteStream` is the camera stream of the first other person who has a tile (`isStagePeer` in `lib/stage-peers.ts`:
not a producer and not a Present-only device, which send no camera) and of nobody else: null until that stream arrives,
and null again from this tab's reconnect until a camera arrives on a rebuilt connection. `newTake` goes back to
`in-call` while such a person is listed and to `waiting` otherwise.
Holds all subsystem singletons in refs. `join`: `getTurnCred` → `buildIceServers` → `SignalClient` →
register handlers → `connect`. Wires signal→`peer.handleSignal`, chat/presence/peer-left, host
channel rebind. `toggleScreenShare`: adds the screen track on its **own** stream id (not the camera
stream); stop = `removeTrack` + renegotiate, idempotent. A host can present with nobody connected:
its screen file is written to the folder, so only a guest needs the connection to the host.
`onDataChannel` routes a `backup` channel to
`BackupIntake` before the camera fall-through; accepting reuses or sets the session's recording folder.
`acceptBackups` saves the offered backups, or, handed the picked files a row showed, those
files; `declineBackups` turns down the backups and `declineFiles` the files it is handed, so
one answer never covers the other kind. When the folder is gone or refuses the write, `acceptBackups` clears it
and asks for another one, once per press; when that gives no folder, the offers stay and `sayFolder` says why.
`sendBackups` queues one `BackupSend` per leftover backup file the lobby handed over and `startPeer` attaches every
unfinished send to each new connection to the host.
A guest's `endRecording` calls it too, with the backups of the take that just ended
(`takeBackupFiles` in `hooks/backup-return.ts`: the camera's, the WAV master's and each screen
stretch's, only those whose directory opened in browser storage, eight at most), when the host's
`recording-stop` ended a take whose streams did not all drain and the host has not set this
guest as not recorded. `state.backupQueued` says so,
and the guest reads that the offer waits for the host. `state.backupUnsent` turns true when a take
that did not all arrive has a file that was not offered: one with no backup, one kept in memory only, a
ninth one, or all of them when the take ended another way. A shared screen counts by itself,
whatever became of the camera: `stopScreenRecording` keeps a stretch in `screenUnsent` from the moment
it stops until the host has confirmed its last piece, and a stretch left there
that is not among the offered files turns `backupUnsent` true, and so does a share that this browser did not
record at all (`screenMissed`), which has no copy to offer: after its own take and on the page after leaving, and not again
after a later take that arrived (`missedShareRef`). The host's word can come after the take
has ended. `backupUnsent` is then false again, unless something else of that take or another take of
this visit (`unsentTakesRef`) still keeps it true. A camera or WAV file counts the same way while the
host has not confirmed its last piece (`unconfirmed` from `endGuestRecording`). When that word can no longer
come, or nothing new was confirmed for 30 s, or two minutes have passed, that file's Backup is offered,
unless the guest has left, was removed or is set as not recorded by then, or the take ended another way than
by the host's stop. `drained` speaks of the camera and
the WAV master only, and of what left this device, so `reachedHost` decides for the guest's line, the toast and the notice after a take: `backupUnsent` is false
and the latest send of every backup is saved (`latestBackupStatuses`). Then a guest reads "Your recording reached
<host>", else "Your recording may not have reached <host>"; the line opens a dialog with the downloads. The amber
notice names a copy and has **Download my copy** only when the tab holds one of a file that did not arrive. It does
not follow a line about a copy that the host put off or that failed, once that line is dismissed. The name is the last
host's that `RoomView` saw, so it stays when the host leaves. With nothing unconfirmed, a
Present-only device that recorded no screen in the take (`lastTakeRecorded`) reads neither line, and no more does a
guest after a take it was left out of, also once it is ticked again: `lastTakeRecorded` turns false as such a
take starts. `recordedHere` says that some take of this visit recorded on this device, and never turns back.
`sendFile` queues one for a file picked in chat (`shared`), on the same list and held by the
same `hold`, but with no `after`: a picked file does not wait behind a backup the host has not
answered. It does nothing on the host's own page.
`setSendLater(on)` is a guest's choice to defer its takes (`state.sendLater`, and
`sendLaterRef`, which the callback writes itself). A take that starts while it is on is
deferred as soon as its streams exist (`deferGuestStreams`, after the camera and WAV backups'
`whenOpen()`); turned on during a take it defers that take at once. It cannot be turned off
while a take it deferred still records, and neither way while a take is being saved; a host
or a present-only device is not given it. When the camera backup has no directory in browser
storage the take is streamed, the choice is taken back and an alert says why.
The host's folder is chosen before the count, so guests never wait through one while the host
looks for a folder. While `state.folderName` is null, `CallStage`'s `handleRecord` opens a dialog
("Choose where to save this recording"); its **Choose folder** calls `chooseFolder`, which runs
`pickRecordingDirectory`, and Cancel or Escape starts nothing and sends nothing. `chooseFolder` never throws and opens no picker while another picker (`choosingRef`, cleared in `finally`), a count, a start, a take, a resume or a
recovery save runs. `join()` clears `recordingError` and keeps the folder, so a lobby refusal never carries
into the call. The host lobby draws `FolderRow` where the browser can save, and hides "Ready to record"
while `folder.refused` is true, also when an earlier folder is kept. That is `state.folderRefused`: true once a pick
fails, except when the prompt is only closed; false after a good pick, also one for returned backups, and at a join.
A pick that resolves after a take has started (or while `startHostRecording`
holds the folder it captured as `dir`) leaves the take's folder untouched and tells the host via
`sayFolder` (`takeHadStarted`); a pick that resolves during the countdown becomes the folder the
take starts in. Failing to pick a new folder keeps the old one, and appends `Still using <old>.`
through `folderErrorMessage(e, next)` only for a refused or missing folder (`NotAllowedError`,
`SecurityError`, `NotFoundError`, `InvalidStateError`). `folderAlertRef` remembers the last folder
alert and the alert it replaced, so `clearFolderAlert` puts the replaced one back after a good pick
and never clears an unrelated alert (a second folder alert in a row keeps the first replaced one).
A folder alert matching `folderAlertRef` does not set `takeTroubleRef`.
`setFolder` is the one writer of `dirRef` and `folderName` (the folder's own name, or "your folder"
when it has none); a resume and an accepted backup set the folder through it too. Each finished
take stores the folder it wrote to (`takes[].folder`), and an incomplete-save message names that
take's folder. A take that cannot
start because its folder is refused or gone (`LOST_FOLDER`) clears both, so the next Record asks
again; a full disk or a codec error keeps them. A take that cannot start gives its
number back and leaves nothing running: `undoHostStart` stops every recorder it started, closes
every file it opened and removes its crash copy and its spare copies, by the names its own handles
hold, never by a search. `startHostRecording` calls it for a failure of its own and `startRecording`
for one after it, such as a shared screen whose file cannot be opened. The reason is shown and the
folder forgotten before the undo, which can wait seconds for a recorder (`onFail` tells it for
`startHostRecording`, whose rejection comes after the undo); Record takes no press until the undo is
over. No step of it can fail the page or replace that reason, and nothing the failed start's recorders,
files and spare copies report later is shown or counts against the next take. A page the room has closed
for good (`replaced`, say) lets go of its tracks and connections once the start has failed.
`startRecording` also undoes the start when the page left, was closed for good by the room (`onFatalClose`
writes `phaseRef` at once for this) or was unmounted during `estimate()`, `startHostRecording` or
`startScreenRecording`: it sends no `recording-started`, removes the host's own files of that start (camera, WAV
and shared screen) with the few seconds they hold, and the page keeps the screen it was on. One check,
`hasLeft`, answers whether the page has left. `startHostRecording` is handed it as `left`, because leaving ends
the camera's tracks and the recorder then refuses them inside that function; both callers pass the answer to
`undoHostStart` as `removeOwn`. A start that fails for any other reason removes no file. `handles.ending` still wins: a take that Leave
ended and saved stays saved. A take that ends before it was announced sends no `recording-stop` either.
`closeAllWriters` closes a take's files, for the undo and for a take that ends, and sets
`filesClosed`: the channel of a guest's screen file that is still opening, or that comes later, is closed,
and the file is let go with `FileWriter.discard` when it opens: its stream is dropped, not closed, because a
close would put an empty file over one saved under that name since, and the file is removed only if it is
empty. A guest's camera or WAV file that opens after `filesClosed` is let go the same way, with no journal
note and no binding; its channel is left open, because closing it would hold the guest's page for 30 s over
what is still queued. `ending` is no such
sign, because a take that is being saved still waits for its guests. A share that starts
during a running take and cannot be saved stops nothing: the page says so (`SCREEN_NOT_SAVED`) until a
later share of that take records, and the folder is kept. When the host presents another share by then, or none
(`screenStreamRef.current !== screen`), or the take is over, the page shows `EARLIER_SCREEN_NOT_SAVED`
("One of your screen shares wasn’t saved in this take."), which a later share that records does not clear;
once another take runs, nothing is said. A guest's file that is refused or fails after its take is over puts no
message on the page. The two sentences
that send the host back to Record for a folder (or keep the old folder when a change is refused)
come from `folderErrorMessage(e, next)`, which only `startRecording` and `chooseFolder` use; every
other failure reads `recordingErrorMessage`.
Beside its sentence every problem carries a reason (`recordingReason`, a `ProblemReason` of `lib/problem.ts`) and, when it is
about one person or several, their names (`recordingWho`): code asks the reason and never reads the sentence, `problem()` and `NO_PROBLEM`
are the only writers of the three fields, and `problemOf` reads the reason from an error's own `reason`, then from its name.
What people read is chosen by that reason in `problemWords` (`lib/problem.ts`), for a guest and for the host, and says that a
safety copy stays in the browser only with `safeCopy`. Where one reason has several causes the sentence is compared with a whole
constant of the same file (`EARLIER_SCREEN_NOT_SAVED`, `NO_NAME_FOR_SCREEN`), never with a part of one. The raw sentence of a guest's
`failed` or `send-failed` is on no screen: **Copy a message for Maya** puts it on the clipboard (`hostMessage('went-wrong')`, with
the address of the room without its query and its `#` part). The host opens it with **Show details**.
`recordWithCountdown` is the Record click once a folder is chosen (with none it returns at once):
`CallStage`'s `askingRef` refuses a second press while a folder is being chosen, and
`recordWithCountdown` refuses one during the count, while a take runs, or while a resume or a save
of the interrupted take is still working. It counts `RECORD_COUNTDOWN_S` seconds (`CallStage` draws
`CountdownOverlay` over `stage-main`, `StatusBar` shows `CountdownLeft` in the countdown badge with
the host's next Take number, and `bar/RecordKeys` keeps Record and its arrow `aria-disabled`), then
calls `startRecording`. `cancelCountdown` settles the pending wait so `startingRef` is freed without
starting a take and sends `recording-countdown` with `seconds: 0`; once the timer has fired, it does
nothing and sends nothing. Losing the host role, `release()`, `leave()` (which also sends `0`) and
unmount settle a pending count the same way. A press on **Resume recording** or on **Save what was
recorded** ends a count, and `resumeRecording` never counts down. The host sends
`recording-countdown` as its count starts; every other tab counts from the cue's arrival on its own
clock, for at most `RECORD_COUNTDOWN_S`, and takes the count down on `recording-started`, on `0`, or
at the count's own end when no take follows it. A lost cue costs the count, never the take.
A tab that records nothing itself (`capturing()`: a guest left out, a producer, a Present-only device
whose screen is not being recorded) sets `peerRecording` to false on `peer-left` with `recordingEnded`, and
on the cue too: the host counts only when no take runs. The next `recording-started` then shows the
countdown's end and "Recording started." While `capturing()` is true, `recording-countdown` still sets
`countdownEndsAt` (keeping `peerRecording` true), `peer-left` with `recordingEnded` clears
`countdownEndsAt` (keeping `peerRecording` true), and a `recording-started` with a new `recordingId`
bumps `peerRecordingSeq` so `RecordingNotice` remounts (repeating "Recording started.") and `Shortcuts`
closes its open dialog. A guest that is recording goes on, keeps the badge and
reads `HOST_GONE_STILL_RECORDING` (`lib/problem.ts`), alone or with others in the call, until a host
joins, a `role-assigned` lists one, or the recording ends;
`hostLeftTakeRef` remembers the message until its own recording ends (`endRecording`), the host sets
it as not recorded (`peer-recorded`), or a `recording-started` or `role-assigned` says anew what runs.
`sendScript(text)` sends the host's teleprompter script as `script` and returns whether it went
out. Every other tab keeps the newest one the Room passes on in `incomingScript`, when it is a
non-blank string of at most `MAX_SCRIPT_LENGTH` units, until `dismissIncomingScript` (the
person took it or turned it down); nothing else in the state changes.

`CallStage` hands the three to `components/Teleprompter.tsx` (not on a present-only device): `usePrompter` holds each person's own
script, kept in `localStorage` per room and in no file, read once and written only by an edit, so a second tab never puts an old script
over a newer one; `PrompterEditor` is the Prompter tool of the **Show** tab; `PrompterStage` is the text on the stage, which scrolls from
its first line when **Read on stage** is pressed, by a timer that writes `scrollTop` and draws nothing, and moves between the top and the bottom
by its classes alone, so it keeps its line. With three or more people's tiles it starts at the bottom. The record-alone page's
`Teleprompter` is made of the same three.
On a guest's phone the tool is `PrompterSheet`: the host's offer with its text, then the script, which scrolls in the sheet by the same
timer (`useScroll`), or `PrompterEditor` behind **Edit** and while there is no script. An offer that comes while the script is read stands under its keys, which stay where they are. **Top** is **Read on stage** at the top.
A host's editor has **Send to guests**, with a line saying who gets a copy and whether it went out. Everyone
else is offered what arrives: a **1** on the More key and a line under its Teleprompter row while
the editor is not on screen, and **Use it** / **Ignore** first in it; their own text changes only on **Use
it**, and either answer clears the offer. The editor shows a script's reading time at 150 words a
minute (`readingMinutes`).

- `lib/signal.ts`: `SignalClient` — sends `join` on open, type-guards inbound, 30s ping, **exponential
  backoff reconnect** (`backoff.ts`: `min(1000·2^n, 30000)`). `send` **drops** if not OPEN (no queue).
  It returns whether the message went out. `rejoin(passcode)` keeps the passcode and sends `join`
  again on the open socket, and every later `join` (a reconnect) carries it; a `door` message
  with state `passcode` makes the client forget it, so a wrong one is never sent twice.
  After a terminal close code or `close()` it opens no socket again: `reconnect()`, which
  `useRoom` calls on a connection's second `failed`, returns at once. A producer's address
  carries `?producer=1`, on every reconnect too.
- `lib/peer.ts`: `PeerConnection` — **perfect negotiation**; politeness is per pair by join
  `ordinal` (the lower ordinal is impolite), never by role. `onnegotiationneeded`→offer; impolite
  drops colliding offer; `ondatachannel` passes only recording channels (label base `recording` /
  `recording-audio` / `backup`, or prefix `recording-screen`) and takes the `control` channel
  itself: the connection listens on the `control` channel of both ends (the one it made and the one
  that arrives), sends on the first it took, and `sendChat(text, isPrivate)` sends a line only when
  that channel is open, the far page has said hello and fewer than 20 lines went out in the last ten
  seconds. Both channels share one count of the lines taken, at most 40 in any ten seconds; the rest
  never reach `onChat`. `close()` clears both counts. Guest **creates** the recording
  DataChannels;
  host **receives** them; the guest also creates one `backup#<file name>` channel per returned backup
  (`createBackupChannel`). `ontrack` routes any stream from a peer flagged `screenOnly` (producers or
  companions) to `onRemoteScreen`, never as camera, so a producer's screen share is never mistaken
  for a camera feed and hidden. For normal peers, the first stream is camera
  (`onRemoteStream`) and any distinct stream id is shared screen (`onRemoteScreen`, with
  `onRemoteScreenEnded`, given the stream that ended, on track end). Companions have no camera tile; their screen shows in presenting
  mode labelled "Name · Present only". `removeTrack(track)` for stop-sharing.
  `setIncomingVideoOff(off)` sets the receive half of every video transceiver (`sendrecv` to
  `sendonly`, `recvonly` to `inactive`, and back) and never an audio one; the change is
  negotiated like any other, and the far browser then stops encoding and sending that video
  to this connection, so no message of ours has to ask it.
  While it is off the same is applied just before every offer and every answer this side
  makes, so a camera that is added, a person who joins or a screen that starts being shared
  is turned down in that very description; `syncSendQuality` (`useRoom`) tells each new or
  rebuilt connection, from a ref the switch writes itself.
  A connection built with `audioOnly` (a seat the Room admitted as microphone only) does not
  receive that seat's camera: the video transceiver that arrives on the camera stream is turned
  off the same way, kept off in every later offer and answer, and left off when
  `setIncomingVideoOff(false)` takes the other video again. The stream still goes to
  `onRemoteStream`, so the sound plays; a video on another stream id is a shared screen and is
  received as usual. `useStageFeeds` draws that person as an initial whatever their presence says.
- `lib/ice.ts`: stub detection `username==='stub' && credential==='stub'` (or no credentials) →
  bare STUN entry. If `getTurnCred` itself fails, `join` falls back to that same STUN stub.
- Chat: `sendChat(text, to?)` sends the line on the connections, not on the socket: to everyone,
  `PeerConnection.sendChat(text, false)` on every connection in `peersRef`; with `to` (a peerId),
  `sendChat(text, true)` on that connection alone. It adds the sender's own line to
  `state.messages` at once. A line from a connection reaches `startPeer`'s `onChat`, which adds it
  with the role, id and name of that connection's far end. The `chat` and `private-message` handlers
  show the lines of pages loaded before this build, which the Room still relays.
  A connection whose `sendChat` returned false, or a person with no connection, goes into the
  sender's line as `notDeliveredTo` (peer id and the Room's role, in the order of the Room's
  list, never a Present-only device); `ChatPanel` draws under the sender's own line a
  `role="status"` note, "Not delivered." for a private line and "Not delivered to Guest 2, Host."
  for a line to everyone, from the page's own words and never a name. The line is not sent again.
  A private line carries `private` (plus `toPeerId` and `toRole` on the sender's side: who it went
  to, by id and by the Room's role). `PrivateMark` draws the mark in the chat list and in the
  pop-up from that flag, never from the name: "Private · from Host", "from a producer" or "from a
  guest" by the Room's role when the sender's id is not known, "from Guest 1" or "from Producer 2"
  by the number this page gave that id, or "to Guest 1" on the sender's own line. The mark has a
  lock; in the list the whole line is in a box that starts with it. A line for
  everyone starts with `PublicMark`, the words "To everyone:" read out and not drawn, in the list
  and in the pop-up: the mark is told from a name by its lock and its box, which a screen reader does not read,
  so the first words of every line are the page's. In the list the sender's number (or their role, when
  their id is not known) follows in a chip, then the name they chose and the time, each an element of its own;
  your own line reads "You" and the time. The pop-up is not a live region: the effect that
  shows it also calls `announce()` with its words in that order, "To everyone: " or "Private ·
  from Guest 1: ", then the sender, ": " and the text, so a name cannot start what is said.
  `chatSenderLabel` is the name alone. `buildChatLog` leaves the line out of
  `chat_<id>.txt`, whichever side the host was on. Its text is checked on arrival like `chat`: a
  string of at most `MAX_CHAT_MESSAGE_LENGTH`.
  `ChatPanel` offers the choice under **To** when there are two or more other people
  (`recipients`, from `CallStage`: everyone else but present-only devices). Each reads as the
  page's own words first, `Host: Ana`, `Guest 1: Bob` or `Producer 2: Pat`, then the name the
  person chose, cut to 16 characters. A number is given the first time the page meets a person
  (people are numbered in the order the Room lists them, by `numberPeers` in `CallStage`, not in the
  order they first write) and stays with that id for as long as the page is in the room (`chatNumbers` in `RoomView`,
  handed to `CallStage`, which is unmounted while the page shows "Everyone else left"), so
  no one else is given it when someone leaves or reconnects; a person who reconnects arrives under
  a new id and gets a new number. The name sits in a `<bdi>` element wherever other words follow
  it. The choice lives in `RoomView` (`chatTo`, handed to `CallStage` with `onChatTo`), because
  the panel unmounts when chat closes and the call screen while the page shows "Everyone else left",
  and stays until it
  is changed. `openChat` moves it only from Everyone: to the sender of the newest private message
  among those that arrived while chat was closed, once per message, if that person is still in the
  call. A person already chosen is never replaced, and a message for everyone that arrived after it
  changes nothing. When the chosen id is gone from the list (they left, or reconnected under a new
  id) the panel sends nothing until the sender chooses again; it never falls back to everyone.
  While the person chosen is there, a chip over the message box says "Private to Guest 1 · Sam Rivera" and
  the box is named "Message Sam privately". The chip's **Back to everyone** and **To** are the only ways
  from private to everyone, and neither touches the text typed. The box ignores a held Enter: the
  press that reached **Back to everyone** would go on and send the private text to everyone.
  Text typed while only one other person was there is held the same way once that person is gone,
  until the sender chooses. When **To** or the chip goes away while it has the focus, the message box takes it,
  or the sheet on a phone; after a press on **Back to everyone** the box takes it there too.

### Recording engine (`lib/*`, `hooks/recording-controller.ts`)
- `recorder.ts` `ChunkRecorder`: `MediaRecorder` @ 2s timeslice; assigns `idx`/`offset`
  **synchronously** in `ondataavailable`, serializes `blob.arrayBuffer()` via a `tail` promise
  chain to preserve order; skips empty blobs.
  `mimeForStream(stream, mime)` is what both `ChunkRecorder` and `BackupRecorder` start
  their `MediaRecorder` with: for a stream with no video track (a person who joined with no
  camera) it is the first `audio/mp4` entry of the call-audio list this browser supports, so
  that person's `host_<id>.mp4` / `guest-<name>_<id>.mp4` and its backup are MP4 files with one audio
  track, under the names, channel and verdict a camera file has. Nothing that reads a take's
  files by name (the crash copy, a resume, the lobby's save, a returned backup) tells them
  apart.
- `chunk-sender.ts` (guest egress): `sendChunk` → `hash.update` → `buffer.add` → `enqueueOrSend`.
  Backpressure: `bufferedAmount>16MiB` → queue, drains at ≤8MiB (hysteresis). The pause half exists
  (`setPaused`, `onBackpressure`) but no take-time caller passes the hook — the `new
  ChunkSender` calls in `recording-controller.ts` pass none — so no recorder is ever paused by it.
  Each chunk is split into ≤64 KiB fragments (`DC_MAX_MESSAGE_BYTES`), each with its
  own header `idx`/`offset`; `rawSend` = one fragment's two-frame header+payload. Ack truncates
  retransmit buffer. `rebind(channel)` moves the sender onto a new channel after a reconnect.
  `drain()` polls 100ms until empty or 30s cap: it says that everything left this device, not that the
  host has it, which is what `lastAckedIdx` says. `giveUp()` is for a far end that is gone for good
  (the host removed this tab): the queue is emptied, later chunks are not kept, `drain()` answers
  false at once and no finish signal follows; unlike the backlog cap it sends nothing and raises
  no error.
  `defer()` is for a person who chose to send the take afterwards: the queue and the
  retransmit buffer are emptied, later chunks are not kept, the far end is sent
  `stream-abandoned` and no error is raised. A stream that stopped at the backlog cap or by
  `defer()` sends `stream-abandoned` again for every `resume_offset` it is sent, because the
  receiver that says where its file stands can be a new one, in a host page that reloaded.
  A stream that finished sends its `recording-finalized` again the same way (`finishMessage`), behind the
  last piece that `resume()` replays: a host whose file opened only after the guest had finished never heard it.
  `deferGuestStreams` (`recording-controller.ts`) calls `defer()` on a guest's camera, WAV
  and screen senders and marks the handles `deferred`, which `startScreenRecording` reads
  for a share that starts later; it refuses when the camera backup has no directory in
  browser storage. The WAV and a screen stretch are each deferred only when their own
  backup has a directory there; one whose backup has none goes on being streamed. A stretch
  that has begun to finish when its backup's storage answers is not deferred: its finish
  message is the one the host gets.
- `chunk-receiver.ts` (host ingress): pairs binary frame with prior string header; a live receiver
  takes only the next wire index — a lower one is a replay and is dropped, a higher one is dropped
  and `resume_offset` is sent so the guest resends from the last fragment written, at most once
  every 2 s, and after five such answers leave the gap unfilled the asking stops and the gap is
  reported once; the extents are the frame that arrived, not the size its header claims, and a
  fragment starting more than 64 MiB past the bytes the guest actually sent is refused and reported
  once, so the file cannot run more than that past what really arrived —
  while a bounded receiver with `maxBytes` still **drops `header.idx <= lastIdx`**;
  `writer.write(offset, data)`; `maxBytes` holds a sender to a size it declared; a bounded receiver
  also refuses a chunk whose declared size is not its payload's length, takes chunks only in order
  and stops at its first refusal; acks every 5 fragments / 10s (with a journal file attached, after
  each journal commit instead, so an ack means the bytes are in a closed journal part; a commit
  window holds at most 8 separate runs of bytes, so a sender that scatters its offsets further is
  acknowledged from the folder write for the runs the journal did not take; a journal that fails,
  or a commit that does not answer within 15 s, falls back to the folder-write ack for that file
  with one warning, and the take goes on); once the folder refused a piece of a live file, acks stay
  one piece behind, so the guest goes on emptying its buffer and never sees its last piece
  confirmed, until the host's page is reloaded: the resumed take does not know about the refused
  piece; `answerResume` replies
  `resume_offset{lastByte,lastIdx}` and runs on every channel bind, so an attached guest learns
  where the file ends without having to ask.
- `fs-writer.ts` `FileWriter`: `openIn(dir, name)` inside the one folder from
  `pickRecordingDirectory` (`showDirectoryPicker` with `mode: 'readwrite'`: write access is
  granted when the folder is chosen, so creating a file later needs no click) → all writes
  **chained through `writeTail`** (host own-track writes are fire-and-forget; serialization
  prevents interleaved corruption). `QuotaExceededError`→`DiskFullError`; the names in `LOST_FOLDER`→
  `FolderLostError`, which keeps the browser's own words. `failed` turns true at the first refused write and stays
  so, because the browser's stream takes nothing more; `ChunkReceiver.writeFailed` says the same of a guest's
  file, and `collectTrackHealth` gives both as `stopped`. `collectFileChecks` hands it to the report as `refused`: the
  host's own file then reads incomplete whatever its size, also when a later piece was taken; a guest's file goes by
  its digest, and reads incomplete when none arrived.
- `retransmit-buffer.ts`: FIFO keeping every chunk that was not acked; it stores a `cap` and never
  reads it, so no byte cap applies; always keeps ≥1 item; `truncate(idx)`, `since(idx)`.
- `sha256.ts` `StreamingSha256`: **true incremental FIPS 180-4 SHA-256** (O(1) memory — keeps only
  the 8-word state + a ≤64B remainder, does **not** retain chunks). `digestHex` finalizes on a clone
  so it stays idempotent / updatable. The running state is read when a commit is queued, together
  with the index it is filed under, and committed with that journal position, so a resumed file's
  digest still covers the whole take. Two independent digests
  (guest=sent, host=written) compared at finalize for every guest file (camera, WAV, each screen
  segment).
- `backup-recorder.ts`: a 2nd MediaRecorder over the same stream, on **both** host
  (`startHostRecording`) and guest (`beginGuestRecording`), plus a WAV master backup (its own
  `PcmRecorder` on the raw mic, `openmeet-backup-audio-…` / `openmeet-backup-host-audio-…`; the lobby
  labels it "(WAV)") → **writes committed per-chunk files** (`NNNNNN.part`) to an OPFS directory
  (`openmeet-backup-<ts>-<slug>`, host `openmeet-backup-host-<ts>-<slug>`; disk-backed, no picker) so
  backups survive tab crashes. Every WAV master starts with an 80-byte header that keeps a
  28-byte `JUNK` chunk after `WAVE`, which becomes `ds64` when the file passes 4 GiB. A take a
  guest records alone (`SoloTake`) uses `openmeet-backup-solo-<ts>-<slug>` (MP4) and
  `openmeet-backup-solo-audio-<ts>-<slug>` (WAV); `parseBackupName` reads both, with `solo: true`
  (a key present only when true) and the same `kind`, `startedMs`, `room` and `ext`, and a
  `solo-screen-` name is refused. Missing OPFS or `createWritable` is detected up front (RAM +
  warning).
  Storage that has not answered five seconds after `start()` is treated the same way: the wait
  ends, the copy is held in RAM with that warning, and an answer that comes later is ignored
  and the directory it created is removed, so `stop()` and `whenOpen()` never wait on it for
  longer and no empty backup directory stays in storage. A failed write is retried once and
  then the rest of the take continues in RAM, and an alert
  says so. `stop()` returns the disk-backed `File` assembled from chunk Files by reference. A
  backup whose directory opened and whose chunks could not be written there is returned from
  memory as a `File` under that directory's name, so it can still be offered to the host; one
  that got no directory is a `Blob` with no name.
  `markFinalized()` drops a `finalized` marker. `findBackups()`, which every lobby runs, lists such a backup until
  seven days after the start time in its name and then deletes its directory; it stays longer when no lobby is
  opened in that browser. The copy of a start that was undone gets an `undone` marker (`markUndone()`) and is deleted
  at once. The host's backups are marked only when the host ended the take, every writer in
  `allWriters` closed, neither the camera file nor the WAV master is empty, no file but a call-audio copy
  had a piece refused, and none of
  `recordingError`, `connectionWarning` and `unrecordedScreens` was set while this page recorded the take (a share that
  went unrecorded for a while counts after its sharer shared again too); one from
  before a reload does not count. The last other person leaving the host's page while `phase` is `recording` or `finalizing`, a
  Present-only device included, also keeps them: the `peer-left` handler sets `takeTroubleRef` itself, judged by `peersRef`, because no
  `recordingError` says that anybody left. The call screen reports two more kinds of trouble through `markTakeTrouble`, which
  counts only while `phase` is `recording`: the verdict of `useOverloadWatch`, and "No data" on this person's own
  camera or WAV in `useTrackHealth` (`hooks/use-track-health.ts`). The own screen does not count, because the recorder that writes its file feeds
  its backup too. No other notice counts.
  That hook, called once in `CallStage`, reads the take's files once a second and holds what it read outside React's state:
  only the line about the recording (`RecordingHealth`), the files behind it (the host's in `TracksTab`, a guest's own in a `<details>` under the
  line) and the size on each recorded person's tile (`LaneChip`, on the host's page) are drawn again for a sample. `CallStage` chooses the
  node of that line once, also after a take, and gives it to one of two places: `StatusBar`, or in a window under 640 px (`useNarrow`) the row `stage-line`, a live
  region before `stage-main` in the stage column. The row is always there while the window is narrow, so that its first words are heard and no `<video>` moves when they
  come, and it is outside `stage-main`, so no notice lies over it. Under the line it says "Keep this tab open and in front." while this browser records for a guest. A row and a tile take
  their words from one function, `word`. When every file is a screen of this browser the good line reads "Your screen is reaching Maya".
  A guest's Present-only device has a line whenever it shares and the host is there, outside a take too; `CallStage` draws it: a warning in a take while
  `readOwnShare` answers null and there is a file, because a screen is judged on what this browser recorded; "Connecting to Maya…" while `links`
  says that the connection to the host is not up, and nothing once the Room has closed this tab; else "Your screen is reaching Maya", which speaks of the live picture and not of a file. After a take
  it shows only when the page has no word and no download left from that take. The hook is emptied when a take ends, so the next one is not judged by it. The backup of the part before a resume is
  never marked, and neither is a guest's (a guest can't know the host's file was saved). The browser
  itself can delete any of them.
  A guest's backup gets another marker, `delivered` (`markDelivered`, read by `isDelivered`): an empty file in
  the backup's own directory. It deletes nothing, creates no directory and is never sent; `findBackups()` goes
  on listing the backup. It is written in two places only: `noteDelivery` (see End-to-end flows) and a
  `BackupSend` that ends `saved` while the backup is still as long as the file that was sent (a take running in
  another tab adds to it). It means that the host confirmed every piece, and after a take also that the
  recorder that feeds the host reported no error. It does not mean that the host's file was closed: a host whose page
  dies or whose disk is full before that has less than the guest's lobby says, and so has one whose
  folder refused a piece in the middle of a take and whose page was reloaded and resumed after it. Each screen segment
  has its own backup (`openmeet-backup-screen-…`) fed the segment recorder's chunks via `writeChunk` —
  no second screen encode; the host's are marked with its camera/WAV backups, by the same rule.
  While a take runs, its guest files are also kept in a crash journal (`lib/take-journal.ts`): one
  directory per take (`openmeet-take-<startMs>-<slug>`) holding each file's acknowledged bytes in
  small closed parts. A journal whose part failed twice leaves a `dead` mark that the next open
  reads back, so a take whose crash copy stopped part-way is not offered for a resume.
  `findTakeJournals` lists what a crash left; a directory with no part and no usable record is
  removed, but not when the browser refused to read something in it, nor while a tab holds that
  room's take lock, because a live take's directory is empty until its first commit. The lobby's
  Save to folder is `saveRecoveredTake` (`lib/take-recovery.ts`): it rebuilds every file
  directory the journal holds, named in `take.json` or not (`fileNames`), copies in the host's
  own backups, writes the sync file, and removes the journal only when every part reached the
  folder, the sync file was written and nothing in the copy was refused when it was opened
  (`unread`); otherwise the result says `kept`, and `unsaved` names the files the folder did not
  take in full (a file whose parts could not be read is not named). A folder
  file at least as long as its crash copy is kept as it is, except that a kept `.wav` whose
  header does not match its length gets its two size fields set from the length
  (`repairWavHeader`: the file's own handle opened with `keepExistingData`, the header from
  `resizeWavHeader`), because a page that closes commits its files with the placeholder header;
  a resume gives the host's own WAV the same repair through `copyBackupInto`.
  Wherever the host's page sets a WAV's size fields from a length (this repair, a file
  rebuilt from the crash copy, a backup assembled from its parts, and End & save for a guest
  whose final header never came), `resizeWavHeader` (`lib/wav.ts`) reads where those fields are
  and how long a sample frame is from the file's own first bytes, and writes the header back
  whole. It walks the chunks up to `data`; the frame is taken only when it agrees with the
  channels and the depth that header states, and a head it cannot read gives null and
  leaves the file as it was. It declares whole sample frames only: a guest's WAV arrives in
  64 KiB pieces, so a file that was cut off can end part-way through a sample, and a decoder
  reports an error on a frame it cannot finish. A header with a reserved chunk after `WAVE`
  (28 bytes, `JUNK` or `ds64`) becomes RF64 past 4 GiB, in the layout `ffmpeg -rf64 auto`
  writes, and is RIFF with a zeroed `JUNK` when the length fits 32 bits; a header with no such
  room saturates both fields.
  At End & save that length is the file's own (`FileWriter.size`) when it is more than the
  receiver saw: a file reopened after a reload has the folder's bytes carried into it, past
  the crash copy's end where its receiver starts.
  When `finish()` runs, it marks `state.finished` so `pump()` and `writeRuns()` drop remaining
  work without writing more parts or `take.json`, writes the `finished` marker, and retries
  `removeEntry` every 250 ms for up to 20 s on `NoModificationAllowedError`, rewriting the
  `finished` marker after any refused removal so Resume never offers a saved take.
  `undoHostStart` caps its wait on `journal.finish()` at `RECORDER_STOP_TIMEOUT_MS`.
  `findTakeJournals` never returns directories marked `finished`; `findFinishedTakeJournals`
  lists any that could not be removed (without writing `.probe`) so the lobby offers **Delete**
  only, and `deleteTakeJournal` restores any `finished`, `ended`, or `dead` mark after a refused
  removal and rejects on any error other than `NotFoundError` so the row stays when deletion
  fails. When a resumed take ends with a short guest file (`h.shortFiles`, a short resumed
  screen, or `note.short === true` persisted across a second crash), `endTake` calls
  `markEnded()` instead of `finish()`: `markEnded()` writes `take.json` itself and sets the
  `ended` mark only when that write worked. `offerResume` skips
  `ended` journals, the lobby lists them under the missing-part callout and reads the copy
  again before saving, and `saveRecoveredTake` carries the longer folder file before replaying
  a `short` file over it (aborting the writable instead of closing if replay stops short or
  the folder file grew, repairing a carried WAV header only after close) while leaving existing
  non-empty `sync_<id>.json` and `chapters_<id>.txt` untouched.
  A take reopened from that journal replays the parts into the same folder files
  and seeds each receiver from them: the far-offset rule is measured from the resumed end, not from
  zero, and the hash state the commit stored beside its position lets the digest cover the part
  before the resume as well. A screen file already in the folder is never replaced — the resumed host
  probes for a free segment number instead — and screen notes are bounded at 48 while camera and WAV
  notes are never refused by that bound. A resumed take opens `host-<name>_<id>_resumed.mp4`/`.wav` for the
  host's own tracks, and `_resumed_2` and so on when it is resumed again. The two files share one number
  (`freeNumber`), past every part in the notes and every one in the folder: the host can pick another folder,
  and the copies of the earlier parts go into that one. The name is the one in the file names of the notes, or
  the page's when they have none. Each part's backup is noted with its start (`offsetMs`), so a later resume,
  or a save from the lobby, lists every part where it belongs. Only a camera that does not start costs the
  host's part of the resume. A WAV or a backup that does not start is dropped (no empty file, no row) and
  named in one warning, and the backup of a WAV that did not start stays for the lobby after End & save.
  A camera or a WAV that did not start is also a sentence in `shareLost`, so the summary repeats it; a backup
  is not, because no file in the folder is missing.
  The first part is copied in from the take's backup in the background and enters `hostParts` (and the file checks, with its size and `noPicture` if a camera file holds a
  header only) once that copy is in the folder. `TakeNotes['backups']` records `audioOnly: true` for
  a mic-only host camera so a resume or save knows no picture was expected; on End & save after a
  resume, `useRoom` waits up to 10 s for `hostCopies` and sets `missingHostCamera` when one of the
  pre-reload host camera copies never landed.
  `resumeHostRecording` keeps what the folder already holds: after a reload the folder is a few
  seconds ahead of the crash copy (the closing page commits every file), so those bytes are carried
  into the reopened file before the crash copy is replayed over them; a file that cannot be carried
  is left untouched (`keptFiles`) and never reopened in that take. A replay that stops short marks
  the file (`shortFiles`): it gets no stored hash state and reads incomplete. A guest's clock-sync
  numbers reach its note through the receiver's `onMeta` and are read back at a resume or a save.
  The note also keeps when the estimate arrived (`clockAtMs`, stamped once by `noteClock`), a
  resumed receiver is seeded with the three numbers (`clockFrom`), so a report that arrives
  after the reload is the later one, and a save hands the time to the sync file.
  Guest screen notes are rebuilt from the crash copy and listed (`resumedScreens`); a call-audio
  copy opened after a resume asks the folder for a free number (`freeNumber`, shared with the screen
  files), and each number is claimed before it is asked about.
- `clock-sync.ts` `ClockSync` + `sync-report.ts` `buildSyncReport`: the two files start at independent
  click times, so the guest runs an NTP-style offset estimate over the recording DC (`clock_ping`↔
  `clock_pong`, min-RTT sample), then reports its recorder start on the **host clock** via
  `recording_meta`. Host (`ChunkReceiver`) answers pings + captures the meta (and hands the pair it
  accepted to its optional `onMeta`); at finalize the host
  builds a `sync.json` companion (start-offsets for editor alignment — `timeline.guestMinusHostMs`
  for the first guest, `guests[]` per guest slot, `screenSegments[]` with each segment's offset from
  the host start, with `sharer` display name on each entry, `callCopies.files[]`, each call-audio
  copy with its offset from the host start and the guest's name, and `hostParts[]`, each file of the
  host's own track with its offset from the start — a resumed take's own track is more than one file, and a
  file that continued after a reload reads "not verified" when the crash copy kept no hash state, so
  no single digest covers it — plus integrity verdicts,
  a size and a verdict for every file (`verification[]`: complete / unverified / incomplete, from
  `fileVerdict`), lossless `+faststart` remux and WAV-pairing commands, an `aligned` section:
  per file (except call-audio copies, which carry their own `offsetMs`), its delay from the host
  start and an `ffmpeg` command that writes a copy starting there,
  a `program` section (`lib/program-mix.ts`): one command that lays each camera in a grid and mixes
  everyone's sound, or, when nobody has a camera, mixes it into one WAV at the depth of the masters,
  putting each voice on both channels at its own level before the mix and placing each file by its
  `aligned` pad, with `leftOut` naming every file it does not read and why;
  it reads only files whose `checks` entry holds bytes, so a report built without `checks` has none,
  and a `frameRate` section: the default requested rate, each camera file's track-reported rate where known,
  and per video file a `measure` (ffmpeg `vfrdet`) and a re-encoding `conform` command), saved to the
  recording folder alongside chapters and chat sidecars and surfaced in the **Take** panel as
  "Download sync.json" (downloaded as
  `openmeet-<slug>-take<n>-sync.json`). When someone's microphone ran with the browser's echo
  cancellation on, the report has an `echoCancellation` section naming that person's camera and
  WAV files, and the summary's rows for them read "echo cancellation on": the host's own from its
  microphone's settings at End & save, a guest's from the `listening` it announced, kept by peer id
  past `peer-left` (`echoPeersRef` in `useRoom`, at most 64 ids). When a recorded person gave a
  title, the report has a `nameTags` section: each recorded person's name, title and files, for an
  editor's lower thirds. The host's title is the one it joined with; a guest's is kept by peer id
  past `peer-left` (`titlesRef` in `useRoom`, at most 64 ids). After a take the host reads what it came to in
  one line of the status bar and in the **Take** tab of the drawer (`components/TakePanel.tsx`). `takeCheck` (`lib/take-words.ts`)
  judges the report once, in `endTake`, and the verdict stays in the take's entry in `takes`: `attention` when a file is
  incomplete or `lost` names something that has no file, `checked` when every file is complete, else `saved`. A save that
  threw leaves an entry `failed`, no summary and so no tab: the line itself holds the downloads. The line is also red while
  `sidecarFiles` is null. "Record another take" runs `newTake` then
  `recordWithCountdown` in one click (same folder, no second prompt). It is offered with nobody else
  in the room too: the take that follows is the host's alone, and `RoomView` keeps the call screen up
  through the count. The report's file list leaves out a
  guest WAV that was never opened, host files a host companion never opened, empty guest screen
  segments (deleted) and the first guest's camera file when no guest sent into it (deleted); every
  file it lists shows its verdict and, when it was checked, its size (a file that was never created
  has no check, so no size); one that holds no bytes reads Empty, and one warning says so whenever
  any file is not complete.
  A round of pings the host does not answer (it is not recording yet, or has not
  bound the channel) is followed by another five seconds later, sent on whatever channel is
  live (`ClockSync.sendOn`, called from `bindGuestChannel`), until one is answered or the
  guest's recording ends (`stop`, called from `endGuestRecording`); a guest with no answer by
  then has a null offset ("align by waveform").
  A round trip that reads below zero (`handlePong`) shows that the guest's clock was set back
  between a ping and its answer. The guest read its start before that, so no estimate measured
  from then on places it: the round ends there and reports the sample it already holds. With
  none it reports nothing, and that recording asks no more (`clockSetBack`): no later round,
  and `again` sends nothing. A guest that had reported no estimate by then has a null offset.
  `ChunkReceiver` keeps the first start it accepts, with the time it arrived (`clockAtMs`), and
  a later report of the same start beside it (`clockEnd`), never in its place.
  The round trip it holds is the one that came with that start; one reported without a
  usable start is taken only while none is held, and a message the receiver takes nothing
  from does not reach `onMeta`.
  `collectGuestReports` hands both on, and `lib/clock-drift.ts` `clockSection` writes the sync
  file's `clock` section from them: per guest the estimate its offsets come from (`start`), and,
  when a second one exists (`end`), how far the two computers' clocks moved in between
  (`movedMs` over `spanMs`, within `errorMs`: half the sum of the two round trips plus 4 ms).
  The section compares the system clocks (`Date.now()` on both sides) and says so; a guest with
  no estimate is not listed, and nothing about movement is written without two estimates that
  each carry a round trip.
  Its note says what a clock that is set during the take does: between a guest's two
  estimates it shows as a `movedMs` of that size or as no `end`, and does not move the offset
  of that guest's camera file and WAV; a guest that saw its own clock set back before it had
  an estimate is not listed; any other change before the first estimate moves that guest's
  offsets and shows in nothing.
  The second estimate is the guest's: `endGuestRecording` runs `ClockSync.again` (one round
  of three pings, three seconds at most, a fresh minimum) after the camera sender has drained
  and before `recording-finalized`, and skips it when that sender did not drain or its channel
  is not open. A take that is ended because the host started another one takes none:
  `handleGuestRecordingStarted` (`useRoom`) stops its clock sync first, so the new capture
  does not wait for an answer that cannot come.
  The report's `flac` section and **Commands for ffmpeg** in the Take panel give two `ffmpeg` commands
  for each WAV master the report lists (the `fileList` rows of kind `audio`: the host's, each
  guest's, and the host's file from before a reload): `encode` writes a FLAC beside the WAV
  (`flacCmd`) and `check` decodes both and prints one MD5 line for each, hashed as PCM at
  `WAV_BIT_DEPTH` (`flacCheckCmd`); equal lines mean the FLAC holds every sample. No page
  encodes or decodes FLAC: the masters, their backups and the crash copy stay WAV.
  A file recorded with no camera carries `audioOnly` in its file check
  (`collectFileChecks`: the host's own from `RecordingHandles.audioOnly`, set when its
  recorder is built with a microphone and no video track; a guest's from `audioOnly: true`
  in that guest's `recording-finalized` on the camera channel, which the receiver keeps as
  `senderAudioOnly` and takes only as the boolean `true`). `buildSyncReport` lists it as
  kind `audio-only` ("Audio only, no camera" in the summary), names it under `audioOnly`
  in the sync file, and leaves it out of `combine` and `frameRate`; its remux and aligned
  commands stay, since both copy streams as they are.
- `notice-log.ts` `NoticeLog`: the host's record of who was told that a take was being
  recorded, written into `sync_<id>.json` as `recordingNotice` (`buildSyncReport` passes
  it through). `useRoom` makes one as `startRecording` announces the take, with everyone
  in `remotePeersRef`; an effect on `state.remotePeers` gives whoever is listed later a
  line (`listed`); and `onDataChannel` calls `confirmed` where a camera recording channel
  is bound, beside `setToldPeers`, and where a screen channel is. `endRecording` takes
  the log out of the ref as it starts, so a save that fails leaves none for a take
  resumed later in the same page. A line holds the name, the role, `presentOnly`,
  `setAsNotRecorded`, `listedAtMs` and `confirmedAtMs`, as offsets from `hostStartMs` on
  the host's clock. It holds only what the host's page can know: `SignalClient.send`
  drops a message while the socket is down, so `announcedAtMs` is not proof of delivery,
  and only a channel that arrived shows that a page was told. A guest set as not
  recorded is listed without a name, as its chat and markers are left out. A take keeps
  at most `MAX_NOTICE_PEOPLE` (64) lines and says `capped` past that. Nothing is sent to
  the Room, and nothing is added to D1 or to the crash copy.
  After an interruption the crash copy is read, never written: `peopleFromNotes` lists
  one guest per camera note that carries a channel key. `resumeRecording` starts a new
  log at its re-announcement with that list (`resumed`, `fromCrashCopy`) and confirms the
  connections in `told` that the room still lists, and `saveRecoveredTake` writes the
  list alone (`crashCopyNotice`).
- `screen.ts`: `getDisplayMedia({ video: true, audio })` — video and tab/system audio when available. When `navigator.mediaDevices.getSupportedConstraints?.().restrictOwnAudio` is false or absent, `getScreenStream` calls `getDisplayMedia({ video: true, audio: true })` synchronously with no `await` before it (keeping Safari and Firefox click activation). When `restrictOwnAudio` is listed, a private `canRestrictOwnAudio` helper checks `navigator.userAgentData` before opening the picker (`applyConstraints` is rejected afterwards): it returns true only for `platform === 'macOS'` (Chrome offers system sound for a screen there only from macOS 14.2) or `platform === 'Windows'` when the major number of `platformVersion` from `getHighEntropyValues(['platformVersion'])` is 13 or more (Windows 11); missing `userAgentData`, other platforms such as ChromeOS or Linux, a rejected promise, or a non-numeric version fall back to `audio: true`. Checking only `getSupportedConstraints().restrictOwnAudio` is not enough because Chromium 141+ reports it as `true` on every OS while only Windows 11 and macOS 14.2+ implement it, silently dropping the option elsewhere and leaving call voices uncancelled (issuetracker.google.com/issues/499572767). When allowed, `audio` turns echo cancellation, noise suppression and gain control off and asks for `{ ideal: 2 }` channels alongside `restrictOwnAudio: true`, so a shared tab or screen is stereo and steady while the capturing page's own sound stays out of an entire-screen share with system audio. Without that, `audio` stays `true` and shared sound is processed as before (one channel, with echo and noise removal and automatic volume). No `exact` constraint is used, so an unsupported value never costs the share. A photo or a video file is presented through a canvas (`presentFile`): a computer picks it from the arrow beside Share, a phone from the Share menu, which also offers the rear camera (`presentRearCamera`). A phone runs one camera at a time, so sharing the rear camera stops the front camera, and a press on Camera meanwhile is kept and takes effect when the share ends. `state.camAfterShare` holds what Camera returns to (null while there is no such share), and a `CallStage` or `WaitingRoom` that mounts during the share starts its Camera button from it, because the front track is disabled then. A phone's real screen comes from a second device joined with "Present only". A presented video's sound goes to the call; `presentFile(file, monitor)` also plays it on the presenting device when `monitor` is set, which `toggleScreenShare` does on a computer that is not a present-only device. That device plays it through an element (`playLocally`), on the chosen speaker. A presented video's track is marked `contentHint = 'motion'` in `presentFile`, and `PeerConnection.addTrack` marks a track as a screen (`'detail'`) only when it carries no hint, so the clip is sent with the camera's budget at its own frame rate; a photo and a shared screen stay capped at `SCREEN_MAX_FPS`.
- `slides.ts`: `presentSlides(files)` presents a deck of pictures, the picked files whose type is an image, in name order with numbers counted as numbers (`slide2` before `slide10`). ONE canvas and ONE captured stream serve the whole deck, so `show(index)` redraws the canvas instead of changing tracks: the video track every peer receives and a screen file that is already recording go on unbroken, and a slide turned during a take stays in the same `*_screen_*.mp4`. The slide on screen is repainted every 200 ms, as a photo is, and only that slide is held decoded: showing another revokes the one before. A `show` that is overtaken by a later one before its picture has loaded draws nothing, and a picture that cannot be decoded is a black slide. `toggleScreenShare` takes a list of files for this, keeps `stop` in `customStopRef` like a presented file's, and sets `state.slides`, which `RoomView` hands to `CallStage`, which has `Stage` draw `SlideControls` (**Previous**, `Slide n of count`, **Next**) under the presenter's own picture of the slides while it is set. The row reads its first slide from `slides.index`, so it keeps its place across the call screen being unmounted. While it is mounted it also owns a `keydown` listener on `window`: Right and Page Down press **Next**, Left and Page Up press **Previous** (a presentation clicker sends Page Down and Page Up), so on the last slide and the first they do nothing. A held key, Ctrl, Cmd, Alt or Shift, a target inside `input, textarea, select, [contenteditable]` and a row that is not displayed (`checkVisibility`) leave the key to the browser; a key that turned a slide, or found its button disabled, is cancelled so the page does not scroll. One PDF is a deck as well (a PDF chosen with any other file presents nothing): `lib/pdf-slides.ts` opens it in the presenter's tab and draws one page at a time, with the same single canvas and stream, so a page and a picture take the same path through `show` and the same stale-slide rule. It is the only file that imports PDF.js, and it does so with a dynamic `import()` the first time a PDF is presented, so no other page carries the library. PDF.js reads the bytes in a worker of its own, a module script served from the site itself (`pdf.worker.min.mjs`), with `isEvalSupported: false` and no URL for fonts, color profiles or code: nothing is fetched and nothing is evaluated as code. The bounds: a file over 100 MB is refused before it is read, an open that takes over 15 s is given up and its worker ended, a deck has at most 1000 pages, an embedded picture is limited to 50 megapixels, and one page renders at a time (a newer page, or the end of the deck, cancels the render in flight) and is cancelled after 10 s. A page is drawn to fit 1920 x 1080 in its own canvas, which is freed when the next page is shown. A PDF that cannot be presented, or a choice of files that has no picture or mixes a PDF with other files, presents nothing and says why: `openPdf` and `presentSlides` reject with the words the presenter reads (`This PDF is over 100 MB.`, `This PDF has a password. Save a copy without one and present that.`, `Could not open this PDF.` for any other failure to open, no page, or the 15 s limit, and `Pick one PDF, or one or more pictures.`), `toggleScreenShare` resolves with that message when the source was a list of files (and with null otherwise, as for a dismissed screen picker), and `CallStage` shows it as its `deviceError` line, cleared when the next set of slides is chosen. A page that cannot be drawn is a black slide.
- `recording-controller.ts`: HOST `startHostRecording` is handed **one folder**
  (asked for once a session by `useRoom.chooseFolder`, in the lobby or before the countdown; it asks itself
  only when handed none; later takes reuse it and get a `_take<n>` suffix) and opens
  `host_<id>.mp4` and `host_<id>.wav` (when PCM capture works) up front.
  A host companion running `startHostRecording` with an empty camera/mic stream skips host camera MP4,
  WAV, and their backups, while still opening the folder and recording guests and screens. Guest companions
  record only screen segments on `recording-started` without camera, WAV, or backup recorders.
  Every guest file opens when that guest's channel arrives, named for its slot and its guest
  (`guest-<name>_<id>.*`, `guest2-<name>_<id>.*`, `guest3-<name>_…`), as does each screen segment
  (`host_screen_<id>.mp4`, `guest-<name>_screen_<id>_2.mp4`, …; from the second take on every name ends in `_take<n>`, as in
  `guest-<name>_screen_<id>_2_take2.mp4`). Also starts the host's `BackupRecorder` and stamps `hostStartMs`.
  A person's files carry that person's display name after the role (`host-ana_<id>.mp4`,
  `host-ana_screen_<id>.mp4`, `guest-bob_<id>.wav`; the sharer's name goes into a guest's screen file,
  `guest-bob_screen_<id>.mp4`), cleaned by `safeNamePart` (`lib/file-names.ts`: letters, marks and
  digits of any script, lowercased, hyphens for the rest, 32 characters at most).
  After the folder writers are open it opens that take's crash journal and hands each guest receiver
  its journal file; when storage could not take one the handles say `unprotected` and the take
  records as before. `useRoom` mirrors that into `unprotectedRecording`, and sets the same flag
  when the take's warning callback hears a warning with the reason `no-crash-copy` (one file's
  crash copy can stop on a commit that never answers while the journal lives, and the host's own files are in
  no journal: their Backup is the crash copy, and it can fall back to memory) or finds the journal dead, so the take's own status line outlives the shared notice; a warning for a take
  that has ended is ignored. A guest's take sets it on that warning too; the end of a guest's take and every start of a take clear it. `CallNotices` draws
  the amber "This take isn’t protected if the browser crashes" from it while the take runs or is saved, and for a guest also while its page records and still waits for the connection to the host; its **×** leaves the
  status line. `no-crash-copy`, `no-wav` (amber) and `send-later-refused` (a toast) are quiet (`isQuiet`): `withProblem` puts one into
  `recordingError` only where no other problem stands, and it is neither the red notice nor the alarm (`drawnProblem`). The notices of the last two
  are drawn from `quietProblems`, so each stands beside whatever else went wrong. `takeTroubleRef` reads the flag as well as `recordingError`. In the call, Resume and Save of an interrupted take share one
  in-flight flag (`recoveryBusy`: neither runs twice or beside the other, Record waits, and the tab
  holds the take lock from the click). The channels waiting for a resume are one camera and one
  audio entry per connection, never a producer's or a present-only device's, and no screen channel.
  A resume restores the take's markers from the notes, binds a channel that arrived while it ran,
  and marks the guests it bound as told so their call-audio copy starts. A save that removes the
  crash copy sends `recording-stop`, and a host that joins with no crash copy to continue stops
  guests still recording the old take, once per connection.
  A save that throws in `endTake` makes the same offer on the page (`resumeOffer` with `failed`, the raw reason, and
  `lengthMs`), unless the crash copy is dead, was never there, or `finish()` was already called on it: then nothing is
  promised. `failedSaveRef` holds that journal, so a reconnect and a guest's channel leave its offer alone, and
  `leaveRecordingForLater` puts its name in `leftForLaterRef`, which `offerResume` passes over until the page is reloaded.
  Save waits for the files of the failed save to close first: one that closed later would land on top of the
  rebuilt one. While any offer stands Record is off (`blockedBy` in `bar/RecordKeys`, described by the notice's
  text), and `handleRecord` and `recordNextTake` start nothing, since a new take lets go of the offer.
  The status bar says "Stopped" with the offer's take number, and "Not fully saved" or "Not saved yet" with
  the rest behind it. It says "Stopped" in a take too, on the host's page, once every row of `useTrackHealth` is `stopped`;
  that change is the one thing for which a sample draws `CallStage` again.
  `safeCopy` is true while every Backup of the take is `wholeOnDisk`, read once a second.
  While a take runs the host also keeps a **call-audio copy** of every guest who is being recorded
  (`syncCallCopies`, driven by one effect in `useRoom`): an audio-only `MediaRecorder` on the guest's
  incoming live track (`pickCallAudioMime`: AAC or Opus in MP4, else WebM/Opus), written to
  `call<n>_<id>.m4a`, one file per stretch of one guest's stream (a reconnect starts the next), at
  most `CALL_COPY_MAX_FILES` per take and `CALL_COPY_MAX_PER_PEER` per connection, so one guest's
  reconnects cannot spend the other guests' files; the first refusal is logged and recorded as
  `callCopiesCapped` in the sync file. Never for a producer, a companion or a guest whose browser
  cannot record. A guest's copy starts when that guest's camera recording channel arrives for the
  take, because a guest opens that channel from the handler that shows it the recording notice: the
  channel arriving is the proof the guest was told, and there is no second notice. It adds no video
  encoder, and its failures are logged, never raised as a recording error. A copy has no backup
  and no crash copy, and a file stream reaches its file only on close, so a running copy is
  committed every `CALL_COPY_CHECKPOINT_MS` (a minute, `FileWriter.checkpoint`: close and reopen
  with the data kept): a browser that is killed leaves the file as of the last commit, not empty. A copy the folder
  refused a piece of is listed as incomplete with the size it has there (`cutBytes`); one that failed otherwise is not listed.
  Sender↔recorder backpressure cycle broken via `recorderRef` box. `rolePicker` defaults unknown
  role → `host`.
- `media-board.ts` `MediaBoard`: mic + pads mixed in Web Audio. Once it is made, the mix replaces the
  raw mic on every peer connection (`replaceAudioTrack`) and in the MP4 + backup of every take
  started afterwards (`withBoardAudio`); the WAV master always records the raw mic (`micStream`). A
  take already recording when the board is made keeps the track it started with (a running
  `MediaRecorder` can't swap tracks), so the board hands its pads alone to
  `SwitchableMedia.mixIn`, which connects them to the stable track's destination node: that
  take's MP4 and backup record them from then on, in the take's own channel count, and
  `micStream` never carries them. The mix is built on `micStream`, not on the stable track, or it
  would carry every pad twice. While the microphone is off the stable track is off with it, so
  what a pad plays then is not in that take; where there is no stable stream (`isFallback`) no
  pad is (`MediaBoard.recordsInRunningTake` is false). The pads play live and drop chapter markers
  either way, and the **Sounds** tool says which case applies while it does: its "This take keeps
  your mic only. Sounds are recorded from the next take." line where no pad is in that take, and a `role="status"` line while the
  microphone is off (`CallStage` passes `midTake` and `micOffInTake`). `RoomView` holds the board
  this page made (`board`, handed to `CallStage` with `onBoard`), as it holds `chatTo`, so a call
  screen built again after "Everyone else left" shows the same board and a click that shows it
  is not the board being made during a take; only the click that makes it sets those lines.
  `MediaBoardPanel` is that tool: it keeps no copy of the pads or of what plays, because it is mounted only while it is on
  screen and a pad plays on without it. Its line about markers is left out for a guest set as not recorded (`marks`), whose
  markers the host drops, and without a board it says only that sounds aren’t available.
  A pad set to loop
  (`setLoop`) repeats until it is stopped, and
  the switch reaches a pad that is already playing. Each pad plays through a gain node of its
  own: one set to fade (`setFade`) comes in over `PAD_FADE_S` when fired and goes out over it
  when stopped, counts as playing until it is silent, and is cut by a second stop. The mix
  destination keeps the browser's default of two channels, so the MP4 (and backup) of a take started
  after the board was made has a two-channel audio track even when the microphone is recorded in mono: a
  stereo pad keeps its stereo and the voice is the same on both channels. The WAV master follows
  `recordedChannels` either way. The person who fires a pad hears it from a second
  destination node that only the pads feed, played by an element (`playLocally`) on the
  chosen speaker.
- `board-sounds.ts` `BOARD_SOUNDS`: the ready sounds the **Sounds** tool offers under "Ready
  sounds" (Chime, Rimshot, Soft bed). One is computed in the page when its button is clicked
  (`render`: sine tones and noise at `WAV_SAMPLE_RATE`), wrapped as a 24-bit mono WAV
  (`soundFile`, with `wavHeader` and `f32ToS24LE`) and handed to `MediaBoard.load` like a file
  the person picked, so it is a pad like any other. No audio ships for them and nothing is made
  before the click. Every partial of the bed is a whole number of cycles long, so it loops
  without a click, and its pad starts set to loop and fade. A sound already on the board is not
  offered again. The row stands under the pads and **Add a sound**, and scrolls with them.
- `sound-files.ts` `SOUND_FILES`: recordings a deploy ships as further ready sounds, offered
  after the computed ones. An entry names a file in `apps/web/public/sounds/` (served at
  `/sounds/<file>`), the license it is handed out under and its source. `fetchSoundFile`
  fetches it when its button is clicked and never before, and `MediaBoard.load` makes the pad
  as for any file; a fetch or a decode that fails shows "Could not add …" and leaves the
  button. The list is empty in this repository. `tests/sound-files-manifest.test.ts` fails on
  a file in the folder that is not listed, a listed file that is missing, an entry with no
  license or source, a file over 1 MiB, and a name used twice or longer than 20 characters.
- `hooks/backup-return.ts` `BackupIntake`: host side of returned guest backups. Offers are keyed by
  the backup's file name, validated, and counted per sender (max 8 waiting, a moved offer included).
  An accepted backup can be restarted only by the key of the offer that created it; another key can
  take a name while it holds a waiting offer whose channel is gone, or a failed one whose file was
  already ended. The host can stop a running transfer (`stop`), which answers its sender and keeps
  the part that arrived. Nothing is written until the
  host accepts, and a Save covers only the offers that were on screen when it was clicked; each
  accepted file is opened under a free name that never replaces an existing file in the folder
  (`…_2.<ext>`). When opening fails because the folder is gone or refuses the write (`folderGone`), the
  offer waits again and `accept` hands it back; its sender hears nothing. An offer whose channel has closed is
  dropped. A name too long for the disk gives the errors of a folder that is gone, so the folder's listing is
  read first: when it answers, only that transfer fails and the folder stays. An accepted
  transfer is written through a `ChunkReceiver` bounded to the size its sender declared, and answers a
  `resume_query` only with the key of the offer that holds it. On the sender's finalize the file is
  closed first, then its digest and byte count are compared with the sender's, and a saved transfer
  records `folderName` (`record.dir?.name || 'your folder'`). A verified backup
  gets a `<name>.json` note beside it; a take a guest recorded alone (`solo: true` from
  `parseBackupName`) is written as `solo_<who>_<kind>_<UTC start>.<ext>`, its note carries
  `recordedAlone: true` and says it belongs to no take, and the host's offer reads "a recording
  made alone" when every file offered is one; a failed or cut-off transfer keeps the bytes that arrived with
  no note (an empty file is removed), and a dropped connection shows `stalled` until the sender asks
  where to resume on a new channel. `BackupSend` is the same backup from the guest's side: it offers
  its name, size and one key per item, reads nothing until the host's `resume_offset`, then streams
  1 MiB slices paced by `ChunkSender` backpressure and by the host's acks (16 MiB unacked is the
  ceiling), and calls it saved only when the host's digest and byte count match its own and it has
  sent the whole file; a backup (not a `shared` file) is then marked `delivered`. Sends go
  one at a time — each waits for the one before it (`after`) and for this guest's own take to end
  (`hold`) — and a dropped connection shows `stalled` instead of failing: `attachBackupSends`
  points every unfinished send at the rebuilt connection once it is connected, the send asks
  `resume_query` on the replacement channel and replays from the host's answer through
  `ChunkSender.rebind` + `resume`, and nothing goes out on that channel before the answer arrives.
  The same two classes carry a file a participant picks to send the host (`kind: 'file'`).
  `BackupSend` with `shared` travels under an id of its own, `file-<uuid>`, and puts the file's
  name in its offer. `BackupIntake` takes that id where it takes a backup's name, and turns the
  offer away before it is listed unless `sharedFileName` (`lib/shared-file.ts`) accepts the name
  (a string of at most 255 characters whose extension is on a fixed list of pictures, documents,
  slides, sound and video) and the size is at most `MAX_SHARED_FILE_BYTES` (100 MB). The file is
  opened as `shared_<sender>_<name>.<ext>`, both parts cut down by `safeNamePart` and to 96 bytes, and the host is
  shown that name, never the one the sender gave. It gets no note, and one that is stopped, cut
  off or fails its check is removed from the folder whole. `decline` takes the offers to turn
  down, so backups and picked files can be answered apart. It says `backup-declined` before the empty
  finalize that ends the send, so the guest reads that the host takes the copy later (`declined`). A page that
  does not know the message reads a send that failed, and so does the guest of a host that does not say it.
  The note beside a returned WAV backup also holds a `flac` entry: the `encode` and `check`
  commands of `lib/sync-report.ts` (`flacCmd`, `flacCheckCmd`) for the file's name in the
  host's folder. A camera or a screen backup's note has none.

---

## End-to-end flows (quick map)

1. **Room create/join/auth** — New Room → `POST /api/rooms` (token+cookie) → nav `/r/slug/` →
   `getRoom` → lobby → join → WS → DO assigns host (cookie match or token in join) / guest (invite link, no token)
   → `role-assigned` + `peer-joined`. Peer past capacity → close 4001 (a recorded seat with a camera past the fourth, or any recorded seat past the eighth). A host is never past capacity: it is seated as one person too many. While it is, a guest whose page reconnects keeps its seat only if the Room has not yet seen that guest's old socket close (the new one replaces it by client id); after that it is a newcomer and is refused.
2. **WebRTC signaling** — perfect negotiation over WS relay; guest creates DataChannel, host
   `ondatachannel`; ICE trickled in parallel; DO never inspects SDP.
3. **Recording happy path** — **host-driven**: only the host has a Record button (it owns the disk).
   Host click → when no folder was chosen in the lobby, a dialog and the one folder prompt (`chooseFolder`), then a three-second countdown (`recordWithCountdown`), shown
   to the others by WS `recording-countdown` →
   `startHostRecording` (opens `host_*.mp4` + `host_*.wav`) → WS `recording-started` → DO relays →
   every guest shows the consent notice and auto-runs `beginGuestRecording` — a guest the host set as not recorded shows the notice and starts
   nothing — opening `recording` + `recording-audio` (+ `recording-screen-N`
   while presenting) → chunk-sender (2 frames, fragmented to 64 KiB) → DC → chunk-receiver →
   FileWriter at offset; acks every 5 fragments/10s (with a journal attached, after each journal
   commit instead); backpressure via watermarks.
   Stop: host sends `recording-stop` FIRST, then `endHostRecording` waits (≤45s without progress per
   file, `GUEST_TAIL_TIMEOUT_MS`, and ≤2 min in all, `GUEST_TAIL_HARD_CAP_MS`, both in running
   time, `afterRunningTime`, so a page that "Leave site?" holds does not use them up) for each guest's
   `recording-finalized` before closing writers — closing early truncates the guest's tail, and a
   guest that keeps sending cannot hold the save open. The message names the last piece the guest sent
   (`lastIdx`, optional: an older page leaves it out), and the wait goes on until the receiver has every piece up
   to it (`ChunkReceiver.allArrived`), because pieces that are sent again come after the message. A gap that was
   given up on is not waited for. A guest screen segment whose channel is
   still open is waited for the same way; one whose channel has closed is not, and its writer was
   closed by that event, except that a keyed screen file which had bytes and no finish message is
   kept open for the sharer's return and closed with the other files.
   `bindHostScreenChannel` keeps what arrives on a screen channel while its file opens
   (`screenOpenings`), feeds it to the file in order, and counts the share's start from the moment the
   channel arrived. A `resume_query` that comes meanwhile is answered at once with "nothing yet", so a sharer
   whose connection was rebuilt sends the share again without waiting for the file. All openings together
   may keep 64 MiB; a share that goes past it is asked for from its beginning once its file is open, and
   is not answered before. When nothing of such a share has come by the end of the save (`screenReplays`), the
   host's page says "A screen share was not saved here: it did not arrive in time. The sharer may still have it
   in their own backup." Once the host's own recorders have stopped, `endHostRecording` waits up to
   10 s in all (`SCREEN_OPENING_TIMEOUT_MS`) for the call copies (`callCopies`) and for guests' camera and WAV
   files that are still opening (`guestOpenings`). A late call copy is let go with `discard` and nothing is said
   about it. `undoHostStart` does not wait for `guestOpenings` at all: a file that opens after `filesClosed` is
   let go the same way. The screen files that are still opening get their own 10 s after that:
   just before it closes the files, `endHostRecording` waits up to 10 s in all for them, and for the rest of a
   share whose file opened late. A share
   whose file is not open by then is lost here: the host's page says so, and closes the channel, as it does
   for every share it does not take. A channel that closes during the wait ends the wait for its file. The side
   files (`sync`, `chapters`, `chat`) get 10 s in all as well; when they are not written by then the page keeps
   offering `sync.json` and `chapters.txt`, and the tab says it holds them.
   After the wait for the shares `endHostRecording` says once, through `h.onWarn`, whose camera or WAV file is
   missing (`lateFilesText`): "The folder did not open every file for <names> in time, so a file is missing or
   incomplete here. They may still have it in their own backup." It names the guests whose file was not open when
   the first 10 s ran out or is still opening now, by the name they have now, and leaves out a file whose finish
   message has come. When a share was lost too, that sentence stands in front, because the page shows one message
   at a time. The report has its own list: `guestFilesUnopened` holds every camera and WAV file that was asked for
   since this page was loaded and is not in the folder, also one the folder refused, and `guestsMissingFiles`
   turns it into the names that `buildSyncReport` gets as `missingFor`. A resumed take starts the set
   empty. Any name there makes `integrity` not ok, with the same sentence, in the summary and in `sync.json`. So does a lost share: `shareLost` holds each
   sentence the host's page said about one, and the report repeats them in front of the names. A guest whose
   recording channel never came is in none of these lists. `guestsWithoutFile` compares the guests that
   `NoticeLog.toBeRecorded` has for the take with the take's slots, and `buildSyncReport` gets the ones without a
   slot as `withoutFile`: one sentence for each, another one when their page said that it cannot record MP4.
   `NoticeLog.persons` says which connections are one person: a connection that comes when another of its name has
   left goes on for that one, also when the old one is still listed for up to 5 s after it (`HANDOVER_MS`). Two of
   one name who were in the room together for longer are two people. A screen
   file that gave no finish signal within the limits, or whose channel closed without one, is
   listed as ended early. So is a guest whose camera or audio file's channel closed before its finish
   signal, or who has no channel at all because they never came back after a resume:
   `ChunkReceiver.resolveEarly()` records it, and the guest's `sync.json` entry carries
   `endedEarly`. `FileWriter.close` closes the stream once and gives every caller that one result,
   so the channel's close and the end of the take can both ask for it. A guest that was not told to
   stop (the Room was down when the host pressed End & save) may still send afterwards: a receiver
   whose file is closed drops it without an error (`FileWriter.isClosed`), and that guest's file
   reads incomplete, its own backup holding the rest.
   `endGuestRecording` tells every recorder and Backup of the guest to stop before it waits for any
   sending, so a shared screen that is slow to send keeps nothing recording. On Leave, and for a guest
   the host has removed, its optional `onCaptured` callback stops local camera, microphone, and screen
   tracks and sends presence once every recorder flush finishes (that wait is capped at
   `RECORDER_STOP_TIMEOUT_MS`; the Backup's own stop waits for its last piece up to
   `BACKUP_STOP_TIMEOUT_MS`, 30 s), while data channels stay open for draining.
   The host's Leave does the same: `endHostRecording` tells every recorder and Backup of the host to stop before
   it waits for anything, and calls its own optional `onCaptured` once they have flushed, while the socket and the
   connections stay open for the guests' files. `endTake` passes it only for Leave: after **End & save** the host
   stays in the call, live.
   A guest's screen stretch keeps its channel open after its finish message until the host has acknowledged
   its last piece, which it does after writing it. The wait ends when the channel closes, the stream is given
   up, or the host has confirmed nothing new for 30 s, or two minutes have passed. It goes on by itself after the guest's take has ended, which does not wait for
   it, and Leave ends it, because Leave closes the channel.
   On Leave (`RecordingHandles.leaving`) the page closes the camera, WAV and screen channels itself once the finish
   messages are sent, and waits for their `close` events, 3 s at most (`closeSentChannels`), before it closes the
   connections: a channel closes behind what it still holds, a connection takes that with it. A guest's stop closes
   no camera or WAV channel, because the host's word still comes on it.
   The camera and the WAV are confirmed the same way: `bindHostChannel` flushes the ack behind the newest message
   once the finish message is in, so a guest hears it without waiting for the other guests' files. The first word goes
   out at once and later ones at most once per `CHUNK_TIMESLICE_MS` for each file, whatever number of channels feeds it
   (`ChunkReceiver.confirm`).
   `endGuestRecording` hands back a promise for each file whose last piece is not confirmed yet (`unconfirmed`)
   and waits for none of them. The page does, screen stretches included, for one second at most
   (`HOST_WORD_WAIT_MS`), so that a take the host confirms goes straight from `finalizing` to "Your recording reached …". A
   next take or a Leave ends that wait (`hurryRef`), and so does a removal. A sender that still keeps pieces back when the take ends, as after a reconnect until the
   host answers, does not hold the end up: it counts as not drained, so the Backup is offered, and it sends the
   finish message itself behind its last piece (`finishDue`), so the host's file comes whole all the same.
   Beside that, `noteDelivery` marks the Backup of the camera, of the WAV and of each shared screen `delivered` once the host has confirmed
   the last piece that was sent (`lastAckedIdx >= lastSentIdx`), and the stop does not wait for it. It is asked only when
   the stream drained, its channel is open and the take did not begin over two seconds before the recording channel
   was there (`RecordingHandles.hostMissesStart`: the Backup then holds a beginning the host never got, so the take also
   counts as not drained, and the Backup is offered),
   and not when the recorder that feeds the host reported an error (`failed` on `ChunkRecorder` and `PcmRecorder`: it failed, lost a piece, or the camera's took over
   five seconds to stop): the Backup has a recorder of its own and can hold more than was sent. It gives up
   when the stream is abandoned or after `GUEST_TAIL_HARD_CAP_MS` (two minutes), and an unmarked copy reads **Not
   confirmed**. A shared screen's Backup is marked when its own stretch has stopped and arrived (`stopScreenRecording`), so of two
   shares in one take only the one that the host has whole. A sharer whose tab closes before that word sees **Not confirmed**.
   A guest's stop ends with one more clock-sync round, three seconds at most, before its
   `recording-finalized`.
   The stop can land while a guest's start still waits for a channel or for storage. `endRecording`
   sets `RecordingHandles.ending` before its first await, the start keeps one handles object for the
   whole take, and each of its steps reads that field after its wait and starts nothing more. When the
   take ended before the recorders had started, the camera and WAV channels it had asked for say
   `stream-abandoned` (`giveUpGuestChannel`), so the host's save does not wait for them. A guest still
   closing an earlier take holds the next one in `nextTakeRef`, which a stop, a `role-assigned` that
   says no take runs or that this guest is not recorded, being set as not recorded, leaving or a terminal close empties. A take ends
   once: a second `endRecording` gets the promise of the first.
   A take needs no guest: with nobody connected `startRecording` records the host's own
   tracks, no guest file is created, and a guest who
   joins meanwhile is started by `role-assigned.recording` like any late joiner.
4. **Resilience** — DC drop/reopen: `resume_query`→`resume_offset(lastIdx)`→replay
   `buffer.since(lastIdx)`; idempotent dedupe; the queue plus the retransmit buffer are unbounded
   until they pass `STREAM_BACKLOG_CAP_BYTES` (256 MiB), after which the stream is abandoned and the
   guest's own backup keeps the rest. A take also keeps a crash journal in browser storage: small
   closed parts, an ack meaning the journal already holds those bytes, so the lobby can rebuild a
   take from it after the tab closes. A resumed take continues each guest's file where the journal
   stopped, while the host's own camera and WAV become a new file (`host-<name>_<id>_resumed.*`).
   **Full WS reconnect rebuilds the PeerConnection; `startPeer` (`useRoom.ts`) calls
   `rebindGuestRecording` for the guest's connection to the host, which recreates the camera
   (and WAV, if present) recording DataChannels, `ChunkSender.rebind()`s the existing senders onto
   them (queue, retransmit buffer, hash and indices all survive), and fires `resume_query` on each
   `open`, holding the replay until the host reports its position (five seconds at most) — so the
   guest resumes streaming into the same host files from the last acked chunk with no gap.**
   `role-assigned` lists the whole room as it stands, so every connection to an id the
   Room no longer lists is closed there the way `peer-left` closes one — a Room that restarted never
   sends `peer-left` for the sockets it lost — and every connection it lists is rebuilt, because the
   far end closed its side when this tab's socket dropped and waits for a fresh offer; only the
   connections that message opened are negotiated on it. The Room drops its `recording` flag with
   the host's socket, so a host that gets `role-assigned` with `recording: false` (or an older open
   `take.id`) while its own take
   runs sends `recording-started` again under the take's id: a guest already in the take ignores it,
   the Room keeps the row it has, and a guest who joins from then on is started. A host that is idle
   or ending a take also resends `recording-stop` from `endedTakesRef` if `role-assigned` still shows
   that take open. A returning guest whose `role-assigned` reports `take.ended: true` or
   `notRecorded: true` ends its running take and defers its senders (auto-offering a disk-stored
   camera/WAV backup unless `notRecorded`); a guest that sees a newer open `take.id` there, or
   that is still in a take when `recording-started` names another one, marks
   its old handles `overtaken`, defers its senders, and follows the new take. When sharing screen,
   a reconnect leaves the running share's recorder and its local OPFS backup alone: the
   share's channel is recreated under the share's own key (`recording-screen-<n>#<key>`) and the
   host continues the same file. A host that answers with less than it acknowledged does not hold
   that file, so the sharer ends the stretch and starts a new numbered segment. Host rebinds new
   channel to existing receiver, found by a stable key (see below), not by the DO's
   fresh-per-socket peerId.
5. **Aux** — presence relayed by DO (`broadcastExcept`, never persisted); chat is not relayed by
   the DO for pages of this build, it goes over each connection's `control` channel, and is echoed
   optimistically client-side. Screen share = client-side `getDisplayMedia` → `addTrack` on a
   **dedicated stream id** → renegotiation → remote `ontrack` routes it to `onRemoteScreen` →
   `Stage` presenting mode renders it (+ a `presence` flag). Backup (host's or guest's own) → object
   URL → "Download your backup"; leftover backups are listed in the lobby (Download / Delete), where a
   guest can also return those the host has not confirmed: the choice rides the join into `sendBackups`, travels as
   `backup#<name>` over the DataChannel, and lands on the host's **Save to folder**, which checks its
   SHA-256, writes `backup_<name>_<kind>_<time>` and puts a note file beside it saying how to align it.
6. **TURN/ICE** — `POST /api/turn-cred` → operator `TURN_URLS`, real Cloudflare TURN, or STUN-only
   stub; if the request fails, the client falls back to the STUN stub. **No symmetric-NAT
   detection / `iceTransportPolicy:'relay'`** — relies on native ICE fallback to the relay
   candidate; in stub mode (no relay) symmetric-NAT calls can't connect. Each connection gets one
   `restartIce()`: from the connect watchdog (`startConnectWatchdog`, ~10 s without `connected`) or
   the first `failed` state, whichever comes first (re-armed once connected). Its warning is what
   turns the connecting screen's line into "Still trying." The watchdog leaves a
   connection closed in the meantime alone, such as one replaced while two joins overlap after a
   Room restart, so it never raises a warning over a call that has recovered. A second `failed`
   sets a can't-connect warning, worded by whether the TURN cred carries a `turn:`/`turns:` URL
   (`cannotConnectRef`); a guest whose first connection has not come up after 25 s reads the same sentence under
   "Details" on "We couldn’t connect you to the call".
   The warning is cleared when the mesh empties, so it never greets the next person to join.

---

## Gotchas (read before changing)

- Next static export is **production-only** by design (dev needs runtime slug resolution).
- Chunk header is **JSON-over-string**, not binary; a chunk header must never contain a `type` key
  (receiver distinguishes control vs header by `type` presence).
- Two ack systems: DataChannel `ack` (`uptoIdx/uptoOffset`) vs WS `recording-ack` — the WS one and
  `recording-completed` (kept in protocol only for older tabs) are defined in protocol but **the DO
  never produces/consumes them**; real acks are DataChannel-side.
- **Host ingest is routed by SOURCE peer** (`bindHostGuestChannel`/`bindHostAudioChannel` take a
  `peerId`; `guestSlot`/`guestName` pick the file). Binding every guest to one receiver interleaves
  two H.264 streams into one unplayable MP4, which is the default case because one click starts every
  recorded guest. The first guest's files are `guest-<name>_<id>.*`, the second's `guest2-<name>_<id>.*`. A take opens at most fourteen guest slots
  (`MAX_GUEST_SLOTS`) and one connection may introduce at most two keys
  (`MAX_GUEST_SLOTS_PER_PEER`). Only the host binds these channels, and a producer or a
  present-only companion publishes no camera or mic, so neither can claim a guest slot. A recording
  channel arriving from a peer the host set as not recorded is closed before any file is opened
  (`isNotRecordedPeer`, in `useRoom`'s `onDataChannel`), so the host does not depend on that guest's
  browser staying quiet. The same check tags that peer's chat lines as they arrive, and drops its
  markers, so `buildChatLog` leaves them out of `chat_<id>.txt` while everyone in the call still sees
  them.
- **The slot key is the channel-label key, not the raw peerId, when one is present.** The DO mints a
  fresh `peerId` per socket, so a full WS reconnect changes it; if `bindHostGuestChannel`/
  `bindHostAudioChannel` keyed slots on `peerId` directly, a reconnected guest would land on a brand
  new slot/file/receiver with `lastIdx=-1` instead of resuming the one it already had open. Recording
  channel labels can carry a stable key after `#` (`recording#<key>`, `recording-audio#<key>` —
  `recordingChannelKind()` in `@openmeet/protocol` splits it out); the guest passes its own
  `recordingId` as that key from both `beginGuestRecording` and `rebindGuestRecording`, so the key
  survives the reconnect even though the peerId doesn't. `bindHostGuestChannel`/`bindHostAudioChannel`
  use `recordingChannelKind(channel.label).key ?? peerId` — old plain-label channels (no `#`) fall
  back to `peerId`, unchanged. `PeerConnection.ondatachannel` and `useRoom`'s `onDataChannel` routing
  both filter/compare on the label's `base`, not the full label, so a keyed label still matches.
- **A room never has two hosts (newest verified host wins)** — when a connection
  proves the host token (cookie path in `fetch` or token path in `join`), it becomes host
  first, and every other peer whose role is host is closed with `4006` (`WS_CLOSE_REPLACED`,
  `'replaced'`). This lets a reconnecting host or second tab take over. A page whose address has
  `present=1` does not take the seat from a host. A tab id, which a copied tab shares, never closes a
  host's socket. A take running in the
  replaced tab is not torn down (`phaseOnFatalClose` holds the phase and asks for End & save), but
  its files end there — see Known gaps. The Room itself never refuses a host because it is full: one whose seat was taken while it was away is seated as one person too many. A second tab
  is asked earlier, in its own lobby: while a host's take is live its tab holds a Web Lock
  (`lib/take-lock.ts`), and `Lobby` asks before it hands the stream to `join` while another tab
  holds it. It asks the same lock again before it saves or deletes an unsaved recording, because
  its rows were read when the page opened. The host token exists only in the browser that created the room, so the tabs that
  can take the seat are the tabs that share that lock. Only a join through the lobby is asked:
  a tab already in the call that reconnects is not, and neither is a producer link.
- **Negotiation is presence-gated and joiner-offers** (`useRoom`): exactly one side offers first per
  pair — the joiner. On `role-assigned` when peers are present (`peerCount>=2`), the joiner adds its tracks
  (or recvonly audio/video transceivers if joining as a producer) and triggers the initial offer.
  Existing peers on `peer-joined` create the PeerConnection but do not add tracks up front; they call
  `setLocalStreamAfterFirstOffer(stream)`, which waits to add tracks until right after answering the joiner's
  first remote offer. This eliminates glare and candidate drops while preserving the presence gate
  (nobody offers into an empty room). The joiner also opens a `control` data channel before its first offer
  so every later recording channel opens without renegotiation (the first data channel on a connection is
  the only one that renegotiates, and that renegotiation would collide with the host's track offer and wedge the channels).
  The same channel carries chat (`lib/peer-chat.ts`).
- **Recording is Chromium + MP4 only (by design), and the codec is PROBED, never assumed.**
  Which codecs `MediaRecorder` can encode varies **by OS**, not by Chrome build. Measured on
  Chrome 151: **Linux has NO AAC-LC encoder — in the official `.deb` *and* the Chromium snap** —
  while H.264 is present in both. macOS/Windows have AAC. So `pickRecordingMime()`
  (`lib/recorder.ts`) walks `RECORDING_MIME_CANDIDATES` and takes the first supported entry:
  H.264+AAC first, H.264+Opus as the Linux fallback. **Never hardcode a mime string.**
  Each candidate is tried as **`avc3` before its `avc1` twin**: they are the same H.264
  bytestream, but `avc1` signals its parameter sets once, out-of-band, while `avc3`
  repeats them in-band on every keyframe. A resolution change mid-recording (a shared
  window resized, a camera switching mode) changes those parameter sets — under `avc1`
  every frame after the change decodes as garbage, under `avc3` it just decodes. The
  companion remux command (`sync-report.ts`) adds `-tag:v avc1` so the file an editor
  opens is always tagged `avc1`, whichever codec was actually recorded.
  Every candidate stays in the **MP4 container** on purpose — the host names the guest's `.mp4`
  before it has seen a byte of it, so a WebM fallback would put WebM bytes behind an `.mp4` name.
  Firefox can't record; Safari can't host, and a Safari guest is recorded as video only (no WAV);
  `recordCapability` and the lobby's browser notes say so before anyone records. It gives a producer no reason: the badge in the status
  bar (`RecBadge` `watching`) tells them in every phase without a take that they are watching and not recorded.
  WebM fallback was deliberately *not* added — WebM is a dead-end for video editors (no Final Cut
  import, flaky Premiere), and WebM→MP4 needs a lossy transcode.
- **Guest recording RAM is one timeslice, plus everything the host has not acked** — `sha256.ts`
  streams (incremental, O(1)) and `backup-recorder.ts` spills to OPFS, so the recorder itself holds
  one timeslice; but the retransmit buffer keeps every chunk that was not acked and reads no byte
  cap, and a backed-up DataChannel does not pause the recorder. The only bound is
  `STREAM_BACKLOG_CAP_BYTES` (256 MiB, `constants.ts`) checked in `ChunkSender.sendChunk`, after
  which that stream is abandoned and the guest's backup keeps the rest. A higher bitrate costs
  disk and upload, and fills that backlog sooner: about 85 s of a link that has stopped moving at
  the 4K preset's 25 Mbps, about 7 min at 1080p Standard (5 Mbps).
- `DiskFullError` surfaces as a `recordingError` **notice**, deliberately NOT `phase:'error'` —
  switching phase unmounts `CallStage`, which takes "End & save" with it, and that button is the
  only thing that closes the file handle. CallStage plays two short beeps and, if the tab is
  hidden and notifications are permitted, shows a system notification so the problem is noticed
  right away. The sentence of `useRoom` is the raw detail. The notice and the alarm both show the words of `drawnProblem`
  (`CallNotices`, from `problemWords` in `lib/problem.ts`), and the alarm the title alone where the text follows the phase, the copy on
  disk or who is in the call, because it sounds again at each new sentence. A full disk and a folder that is lost in a take ask for End & save, so they show only while `phase` is `recording`; a resume that
  fails before that shows the raw sentence. `diskFullTakes` keeps the number of every take that met a full disk, for the
  rest of the visit.
- Worker tests run on `@cloudflare/vitest-plugin`, which gives each test file its own storage
  but shares it between the tests in a file; reset DB state manually in tests.
- `@openmeet/protocol` resolves via tsconfig `paths` + vitest `alias` — breaking either breaks all
  consumers.
- **WAV master padding (`lib/pcm-recorder.ts`)**: `PcmRecorder` pads silence only for whole frames that
  both the jump in a frame's timestamp and the file's standing against the track's timestamps (`lagUs`)
  say are missing. The recorded track's timestamps do not drift against its samples; they step in
  render quanta, so a frame can be stamped up to 8 ms late and the next one early, and those steps
  cancel only when every gap is counted. A surplus is remembered for up to one second
  (`MAX_SURPLUS_FRAMES`). Silence added where nothing was missing is therefore bounded by the
  largest lateness the timestamps reach, so the WAV does not outgrow the take on a page that stalls.
  Once `stopAndFlush` was called nothing is padded: a frame that comes after a gap is dropped, and
  after the final header every frame is.
- **Stable stream for mid-take device switching (`lib/switchable-media.ts`)**:
  Removing or adding a track on a `MediaStream` that a running `MediaRecorder` is recording throws
  `InvalidModificationError` and kills the take. Furthermore, Chrome's AAC MP4 muxer and our `PcmRecorder`
  (WAV master) lock their sample rate on the first frame, so switching directly to a mic with a different
  sample rate (e.g. 44.1 kHz, 24 kHz, or 16 kHz Bluetooth) would corrupt both files.
  To solve this, `useRoom.join` constructs `SwitchableMedia` which wraps the lobby stream into ONE stable
  output stream handed to the preview, PeerConnection, ChunkRecorder and the camera BackupRecorder,
  and a microphone-only stream (`micStream`) handed to the WAV master and its backup.
  It is skipped for companions AND producers, which join with no camera or mic (wrapping an empty
  stream would conjure a silent audio track). A lobby stream with a microphone and no camera is
  wrapped, and its stable stream holds the audio track alone: the video generator is left out,
  because a video track that never carries a frame would keep the other side's player silent.
  That person has no camera for the whole call, so `switchCamera` opens nothing while the
  stream has no video track and `bar/DeviceKeys` disables their camera button (`noCamera`).
  - Video is a persistent `MediaStreamTrackGenerator({ kind: 'video' })` fed via `MediaStreamTrackProcessor`;
    switching cameras cancels the old reader and pumps frames from the new camera without changing the stable
    video track ID or interrupting the recorder (with `avc3` carrying updated SPS/PPS across resolution changes).
    Real camera settings, constraints (`getConstraints()`) and requests for new constraints
    (`applyConstraints()`) are delegated to the real track. A switched-to camera is asked for the
    frame rate the lobby camera was asked for (read once from that track's `getConstraints()`), and
    for its shape: portrait when the asked height is above the asked width. When those
    constraints carry no size (after a lobby Camera setting), the shape on a computer is read from
    the lobby camera's settings instead; a phone is never offered portrait, so it stays wide.
  - Audio is an `AudioContext` at 48 kHz (`WAV_SAMPLE_RATE`) recording one channel, or two when stereo
    was asked for at join and the microphone has two (`recordedChannels` in `lib/media.ts`),
    routing mic -> `MediaStreamAudioSourceNode` -> `MediaStreamAudioDestinationNode`; switching mics swaps
    the source node into the destination node, and Web Audio resamples smoothly with no track ID change.
    The same source feeds a second destination node with the same channel count, whose track is
    `micStream`: it carries the microphone and nothing else, follows a change of microphone the
    same way, and is switched off with the microphone. Without an audio graph (the fallback
    below) `micStream` is the stream itself.
    A switched-to microphone is asked for the echo cancellation the lobby microphone was asked
    for (read once from that track's `getConstraints()`, or from its settings when the browser
    gives no constraints back), so the lobby's answer holds for the whole call.
    When `SwitchableMedia` is given `onMicWarning` the mic source also feeds a `ChannelSplitterNode` and
    one `AnalyserNode` per channel, beside the path to the destination node and never in it; `watchMic`
    (`lib/mic-watch.ts`) polls them every 300 ms and reports `'silent'` once no channel has carried a
    sample above -80 dBFS for 10 s while the mic is on in the app (the raw track's `enabled`), reports
    `'clipping'` once three polls have seen a sample above 0.98 on any channel with no clean 10 s between
    them (0.98 is the level the lobby's preview uses for its microphone line, `MIC_CLIP_PEAK`), and `null` again when sound returns,
    the clipping clears or the mic is turned off (a silent microphone is a red notice that sounds no alarm: `MIC_WARNING_TEXT.silent` is
    its title; the clipping one is amber, "Your microphone is too loud", with what to do under it); and the tap reads the microphone as it arrives, before the
    destination mixes channels.
  - A camera or microphone that arrives after `stop()` is stopped and not used.
  - Camera changes run one at a time and so do microphone changes; the two do not wait for each
    other. A change asked for after `stop()` opens nothing; while a permission question is
    unanswered, the next change of the same kind waits.
  - **iOS Safari fallback**: where `MediaStreamTrackGenerator` is missing, raw tracks are kept directly,
    switching uses `PeerConnection.replaceCameraTrack` / `replaceAudioTrack` on senders (finding camera sender
    by current track to avoid colliding with screen share senders), and mid-take switching is refused with
    a "Switch after this take" prompt because iOS Safari cannot hot-swap tracks in MediaRecorder without breaking.
- **A `<video>` given a stream that lists a video track plays nothing, sound included, until that
  track's first frame.** When a connection is made while incoming video is stopped the track is
  taken out of the stream a few milliseconds after the tile was given it, and the frame never
  comes. `VideoTile` therefore listens for the stream's `removetrack` and gives the element the
  stream again while its `readyState` is still 0; an element that already plays is left alone,
  because loading it again would cut the sound.

---

## Known gaps

- **openMeet never frees a room name, and nothing reserves names.** An expired named room reads "Room
  not found or expired", and its name stays taken unless an operator deletes the rows in D1. The first
  connection to a room made with that name after that starts it as a new Room (see the Room Durable
  Object above). Any name that is not taken can be asked for.
- **A screen file can still end where the connection did.** A share continues in the same host
  file across a reconnect, but one stopped while its connection is down, one on a page that
  reloads, one whose stream was given up or is being sent later, one whose file the host no
  longer holds because it started another take or reloaded and resumed, and a ninth file waiting
  in one take end the file there and read incomplete on the host; the sharer's screen backup holds
  all of it.
- **A share that ends just as its connection is rebuilt can be lost while its first file is still opening.**
  The guest's page sends nothing on the new channel before that is open and the host has answered, one
  round trip later. When the guest stops presenting or the take ends in that time, the host has at most
  what came before the connection was lost: it is in the folder, marked as ended early, if the first file
  opened before the save closed the files. The guest's page keeps the share as unsent, and the sharer's
  screen backup holds all of it. The host is told nothing when the newer channel came but brought
  nothing, because End & save came first or the connection dropped again. The sharer reads only that part
  of the recording may not have reached the host, not which part.
- **A screen file whose sharer dropped and never came back stays open until the take ends.** The
  host keeps it for a return, and closes it with the other files at End & save.
- **A room of five to eight people is for the microphone only, and its pieces are still sized for
  four.** A browser keeps, per room, that its person joined with the microphone only, and the
  lobby opens that way again after a reload; a browser that blocks storage starts on the camera,
  and joining that way a room of five or more ends on "The room is full right now". The lobby's
  size figures and the take's 50 call-copy files (`CALL_COPY_MAX_FILES`) are still those of a
  four-person room.
- **A microphone-only seat can still present a screen to everyone.** The seat is held to
  sending no camera, not to sending no video: a shared screen, a photo or a video it presents
  arrives as one more stream and is shown like any shared screen. The hold is made by the page
  that receives, from the Room's `audioOnly` field, so a page changed to ignore that field
  still shows what such a seat sends.
- **Screen share reconnect starts a new segment rather than appending to the old file.** Camera
  (and WAV) recording resumes into the same host files via `resume_query`. Screen share instead
  finishes the old segment on disconnect and starts a new numbered segment on the rebuilt
  connection, with each segment backed up locally in OPFS.
- **Taking the host seat over mid-take ends the first tab's files.** A second tab in the
  host's browser asks before it joins while a take is live. If the host joins there anyway,
  the new tab takes the host seat (4006 to the old one); the old tab keeps its phase and
  shows "Press End & save to keep this recording", but its files stop at the takeover, and
  the rest of each guest's part exists only in that guest's backup. The new tab records
  only from its own new take. A **Present only** tab asks nothing: beside a host the Room seats
  it as a guest, and it ends nothing. The exception is a Present-only page that was the host
  itself, lost its connection and comes back after another tab took the seat: it takes the seat
  back like any host tab, and a take the other tab runs by then stops. A Present-only page that
  was the only host and is reloaded while the Room still holds its old, dead socket, or after a
  copy of it was seated in this call, is seated as a guest; opening the plain room link in that browser
  makes it the host. The first tab, the one the seat was taken from, opens no socket again, so
  it does not take the seat back. After its End & save it still shows the
  summary and offers **Record another take**, which would record that tab alone: nothing
  it sends reaches the room, and Leave call is the way on.
- **A guest whose tab the room closed during a take waits after Stop and save.** When a
  copy of the tab took its place (4006), or the room refused it after a reconnect (4001),
  the other people have closed their side of each connection. The save waits up to 30 s
  for a drain that cannot finish. The status bar then reads "Your recording may not have reached
  <host>", and an amber notice "Part of your recording may not have reached <host>" says where the safety
  copy is; both open the download links. Nothing offers it to the host from that tab. The copy holds
  all of it.
- **A screen share that is running when the host reloads is not recorded again until it is
  restarted.** Its channel arrived while no take was running and nothing binds it; the host is
  told whose share it is after the resume, and that person reads that it does not reach the host (see "A share that ran
  when the host reloaded", below). The part before the reload is put back from the crash
  copy. The host's own screen, if it was presenting, is likewise recorded only from the next
  share, and the lobby's Save does not copy the host's own screen backup into the folder.
- **A screen recording that finished before a reload reads as rebuilt and as ended early.** The
  crash cut the take, so no finish signal for it was kept; the file itself is whole when the
  guest had stopped that share.
- **The host's own camera file from before a reload can end a few seconds early.** It is copied
  from the host's backup, unless the file in the folder reaches further, and the audio master
  beside it runs to the reload. A pre-reload host camera file that was not saved or holds a header
  only reads incomplete ("The host’s recording from before the reload was not saved, or its file
  has no picture."). The backup asks for a
  key frame every two seconds and hands finished pieces to the browser's storage once a second, so
  the picture after the last key frame is lost. Measured in Chrome at 1080p30: a crash in about
  the first 4 s loses all of the picture, a later one about 0.3 to 2 s of it.
- **A share that ran when the host reloaded is not recorded after the resume until it is shared again.**
  Both are told: the host by name, and the sharer by the reason `screen-not-reaching` ("Your screen isn’t reaching <host>", "This
  browser still records it."), because `resumeRecording` closes the idle screen channel and the sharer's page (`watchShareChannel`)
  asks 500 ms later whether the connection lives on. Its recorder and Backup go on, so nothing there says that the screen is not
  recorded: `own-screen` is for a share whose recording never started. The notice goes when the share stops, when another one is
  recorded, when the host takes the running one on a rebuilt connection (it then gets a new file by itself), and after the take.
  The part that is missing is a sentence in `shareLost` (`unrecordedShareText`), kept in the crash copy, so the take reads
  "something is missing" also when the person shares again, and also when their copy is added later. Everybody whose channel
  came while the take waited is noted for it (`idleSharersRef`), so a sharer who stopped or left before the resume counts too.
  Not one who stopped before their connection to the reloaded page was made: nothing came from them.
- **"Sam lost connection" goes when somebody of the same name joins.** The host's page tells a person who is back by their name,
  so another Sam takes the notice, the line and the dimmed tile away although the first one is still gone.
- **After a resume the host's timer starts again from 0:00.**
- **Only the page whose save failed knows what its guests' files lack.** `endTake` keeps it in the entry of the take
  (`stillMissing`: a file that is not whole (`ChunkReceiver.isWhole`), because the folder refused a piece, which the crash copy then
  lacks too, or because its end had not come when the files were closed; a guest without a file; and what is in `shareLost`), so a save that is repeated from
  the call reads "needs attention" for it and not "saved". The crash copy holds only `shareLost`: after a reload, **Save to
  folder** in the lobby does not say whose file is cut or who has none. The sentence that the host's own uncompressed audio could
  not be recorded after a resume is carried too, although the repeated save copies that audio's Backup into the folder: the
  take then reads "something is missing" once more than needed.
- **After a save or a delete from the lobby the guests are stopped only when the host joins.**
  The lobby has no connection to the room, so until then a guest still reads that the host can
  resume, and keeps recording into its own backup.
- **Call-audio copies from before a reload are not listed in a resumed take's report.** The copy
  after the resume takes a new file name; the earlier file stays in the folder as the crash left it.
- **A file whose crash copy stopped on a commit that never answered still looks resumable.** Only
  a journal that gave up as a whole is marked; that file's guest was acknowledged from the folder
  write after the stop, so a resume of it cannot continue past the crash copy's end.
- **A crash copy trails the take by up to about two timeslices.** A guest's file is committed to it
  when a fragment arrives at least `CHUNK_TIMESLICE_MS` after the window that began with the first
  fragment, so a browser killed in the first seconds keeps little: measured with test cameras, a
  guest's WAV of a take killed at 5 s came back 0.5 to 3.4 s long, and its MP4 (one chunk every
  two seconds) not at all. Later in a take the same lag is a few seconds.
- **A crash copy can only be reached from the lobby of its own room.** If the room has expired
  the copy stays in browser storage until the site's data is cleared or the browser deletes it.
- **For a moment after Record, a lobby in another tab can remove an empty crash copy.** The take
  lock is held from the recording phase, and the copy's directory is created just before it; the
  take then says its crash protection stopped.
- **A flood of markers from other participants can keep the host's later markers out of the crash
  copy.** The notes hold at most `MAX_RELAYED_MARKERS` markers in all; the live take's own list is
  not affected, only what a resume or a save after a crash reads back.
- **A sharer who rejoins gets a new share of the screen entries in the crash copy.** The count of
  12 is kept per connection; the take's 48 still holds.
- **With several guests in the room, none is told when the host drops.** The "keep this tab
  open, the host can resume" line is shown to a guest left alone; with others still present the
  call simply continues, and their recordings carry on for a resume all the same.
- **Resume copies each guest file once more.** The folder's bytes are carried into the reopened
  file and the crash copy is replayed over them, so a long take takes a while to resume and needs
  the file's size free on the disk.
- **A resumed take's own track is more than one file, and openMeet does not join them.** The pre-crash part
  is recovered from the take's backup and the rest is written to `host-<name>_<id>_resumed.*`; all are
  listed with their offsets in `hostParts` and `aligned`, and an editor places them itself.
- **Sounds first chosen mid-take, microphone off:** what a pad plays while the microphone is off
  is not in that take's MP4 or backup, because the track that take records is switched off with
  the microphone: a pad fired then, and the stretch of a looping pad that was already playing.
  A host's mute is the same switch and does the same.
  It still plays live and drops its chapter marker, and takes started later record it either
  way. In that take a pad has the take's channel count, so a stereo pad is mono unless stereo
  was chosen at join; and where there is no stable stream (`isFallback`) that take has no pad
  audio at all. The WAV master is mic-only by design.
- **The media board is empty after a reload.** Pads are held in memory, so a pad that was
  looping stops when the tab reloads and the files have to be added again. **Sounds**
  first chosen after **Resume recording** is chosen mid-take: its pads are recorded in
  `host-<name>_<id>_resumed.mp4`, under the limits of the gap above.
- **A looping pad cannot be stopped from the waiting room.** When everyone else leaves and
  the tab shows "Everyone else left", **Sounds** is not on screen; the pad plays on
  until someone joins and the call is back, or until Leave.
- **A level set in Volume is forgotten when its person reconnects, and on a reload.** It is
  kept by `peerId` in the call screen, and the Room gives a returning connection a new id, so
  that person plays at full volume again. A fader only turns a person down from full volume,
  and the sound of a shared screen or a presented video has no fader.
- **M does not mark a moment while a fader or a list has the keyboard.** The marker keys skip
  every `<input>` and every `<select>`, as they do the teleprompter's sliders; a list takes a
  typed letter to choose an option. The Marker key and a guest's **Mark this moment** still mark.
- **A level meter is drawn only while Volume is open.** It shows what arrives, so it does not
  move with the fader, and it has one colour: nothing marks a person who is clipping.
- **A ready sound plays at the level it was made at.** A pad has no volume of its own: Chime
  and Rimshot peak at about 0.4 of full scale and Soft bed at about 0.13, mixed over the
  voice. Like every pad, a ready sound is gone from the board after a reload and is added
  again with one click.
- **Nothing bounds the number of ready sounds a site lists.** Each shipped recording is one
  more button in `SOUND_FILES`, and the notes under them move down by a line for every few.
- **A ready sound added twice.** A shipped recording is downloaded when its button is
  clicked. If another tool or tab is chosen and **Sounds** again before the download ends, the
  button is offered again and the new pad is not shown until something is pressed there or **Sounds** is
  chosen once more; a click on the button in between adds the sound a second time. A person's own
  file that is still being read then behaves alike: its pad is not shown until the next press, and
  an error about it is not shown at all.
- **A guest's offset is null when none of its clock-sync pings was answered before its
  recording ended:** the host never recorded while that guest did, or no answer came back
  within 1.5 s (`perPingTimeoutMs`) on a slow link. `sync.json` then says to align by
  waveform. An estimate that was sent into a connection as it dropped is not sent again.
- **A guest whose clock was seen set back before its first estimate has a null offset.**
  Its browser takes no estimate for the rest of that recording, because none would place
  the start it read earlier, and `sync.json` says to align by waveform. A new take
  measures afresh.
- **A computer clock that is set before a guest's first estimate can shift that guest's
  offsets by the size of the change.** A guest's start is read from `Date.now()` and placed
  on the host's clock by an estimate taken later, and the host's start is read the same
  way. A guest's page sees its own clock set back only when that happens between a ping
  and its answer. Set at any other moment after that computer's recording started and
  before the estimate, forward or back, a clock shifts that guest's offsets, and nothing
  in `sync.json` shows it: align by waveform a clip that sits wrong by a second or more.
  A clock set between a guest's two estimates does not move the offset of that guest's
  camera file and WAV.
- **A room's passcode is given at the door and shown nowhere else.** The host cannot read it back: a
  host who forgot it removes it and sets another; the person at the door sees what they type only
  after pressing Show. After 20 wrong tries everyone new, also someone
  with the right passcode, reads "Too many wrong tries" for up to ten minutes; the host and
  the people in the call are not affected, and the host can remove the passcode to let people in
  at once. The invite link does not carry the passcode, so the host sends it separately. A person
  asked for the passcode during their own running capture (their id was forgotten) keeps the call
  screen and sees no field: their backup keeps recording, and a reload after the take brings the
  field. The passcode does not hide that the room exists and does not stop TURN credentials
  being minted with the link.
- **A participant who rejoins gets a new id and a new share of the call-copy files,**
  so the take-wide limit can still be reached that way.
- Anyone with a room's invite link can mint short-lived TURN credentials
  (rate-limited to about 20 per minute per IP, per Cloudflare location) — the invite link is the only
  credential, so share it only with participants.
- A guest that leaves and rejoins gets a new `peerId` and so a fresh key allowance, so a
  determined guest can still use up the take's slots; a guest who reloads or joins late can
  then be refused, and their recording is kept only in that guest's own backup.
- Guest screen-share channels are not bounded per guest: each segment a guest opens becomes
  a file in the host's folder.
- **A returned backup is not held back during a take.** The host does not pause an incoming
  transfer while it records; a recorded guest's own tab waits, and a sender that does not wait
  makes the host write while it records.
- **A camera file can hold less than the bitrate its level names.** `cameraVideoBps` is what
  `MediaRecorder` is asked for, and `MediaRecorder` takes no frame rate. Chrome's software H.264
  encoder (the only one on Linux) gives each frame the asked figure divided by 60, so a file
  reaches the figure only at 60 fps: about half of it at 30 fps and 40% at 24 fps, measured on
  Chrome for Linux with a bare `MediaRecorder` as well as in the app. The levels keep their ratio
  (1 : 1.5 : 2). The lobby names the figure as "up to", and its size figures use it, so they
  overstate there. Not measured on macOS, Windows or a hardware encoder; asking for more to make
  up for it would double the files wherever the encoder does use the real frame rate.
- **50 and 60 fps were checked with test cameras only.** No take from a real camera running at
  50 or 60 fps has been inspected (`MANUAL-TESTING.md` row 8.19). A camera that stops at 30 fps is
  never offered them.
- **A take saved from the lobby after a crash holds what a guest sent before they were set as not
  recorded.** The lobby has no connection to the room; it rebuilds what the crash copy holds.
- **A guest whose browser blocks session storage is forgotten on a reload.** The Room remembers a
  guest set as not recorded by the tab's id, which lives in session storage (`lib/client-id.ts`);
  without it every reload is a new id, so the guest arrives as recorded and the host sets them
  again.
- **After a host reload the Room would accept a change to who is recorded while guests still
  capture the interrupted take.** Its `recording` flag is cleared when the last host socket
  leaves. The call screen does not offer the control while that take can still be resumed or saved
  (`resumeOffer`), so the host's page never sends it then. If the setting does arrive while a
  guest's browser is capturing, that capture ends there, as on the host's stop.
- **A guest can read "Your recording reached <host>" for a file that the host's folder did not keep.** The host
  confirms a piece once it is written, and a file reaches the folder only when it is closed. When that
  close fails, the host reads "Saving stopped part-way" and the guest is not told.
- **Resume recording does not put back the screen the host shared before the reload.** The host's own screen is in its
  Backup only. Save what was recorded and the lobby's Save to folder copy it into the folder, a resume does not.
- **A guest who presses Leave within about half a second after a take has ended can cut off the message
  that a file is complete.** The host then waits 45 s and calls that camera file incomplete, although it
  holds every byte. The backup stays with the guest.
- **A presented video keeps sounding while its presenter waits alone.** When everyone
  else leaves and the tab shows "Everyone else left", there is no **Stop** key on
  screen; on a computer the clip is heard until someone joins and the call is back, or
  until Leave.
- **Nobody is told that a participant has stopped incoming video.** The others still see
  that person's camera and get no sign that their own picture, or a screen they present, is
  not being watched. The choice is not remembered: a reload or a rejoin starts with video
  on. A producer and a Present-only device have no such control.
  When everyone else leaves, the waiting screen says nothing about the mode; it is kept,
  and the notice returns with the call.
- **A sender does not spend more on the people who still watch.** `sendEncoding` divides the
  live budget by everyone in the room, including a person who has stopped incoming video.
- **The producer, Present-only, microphone-only, view and record-alone links are offered only to
  the host, on the waiting screen and under Invite in the call's top bar.** The lobby
  offers the plain invite link alone, and during a count the top bar has none
  of them. Each is still the invite link plus `?producer=1`, `?present=1`, `?audio=1`, `?view=host`,
  `?view=stage` or `?solo=1`. A guest's view link is also in People, during a take as well. The
  stage view link is also in the host's **More** menu as **Use in OBS**, during a take as well.
- **A speaker that goes away, or that the browser refuses, is forgotten.** The call goes
  back to the system default at once, and plugging the device in again does not bring the
  choice back. A producer joins without microphone permission; a browser that refuses a
  remembered speaker for that reason forgets it for the next call as well.
- **The two warning beeps of a recording problem play on the system default output,**
  whatever speaker is chosen.
- **A pad, and a video heard by the person who presents it, reach that person through one
  more buffer than they reach the call.** An element fed from the audio graph plays them,
  so they follow the chosen speaker and the graph never depends on an output device. The
  delay on that one device was not measured.
- **A producer has no speaker picker.** It has no microphone menu, and without microphone
  permission the browser names no outputs. It hears the call on the system default, or on a
  speaker chosen earlier in the same browser. A Present-only device plays no call sound.
- **The lobby has no test sound for the speaker, and reads its list once.** The choice is
  first heard when someone speaks in the call, where the microphone menu can change it; an
  output plugged in while the lobby is open is listed after a reload.
- **Two tabs do not share a change of speaker while both are open.** Each reads the stored
  choice when it loads.
- **A marker or a note from a guest is lost while the host is not recording.** The host places
  every marker when it arrives and has no take to place it on after a reload and before
  **Resume recording**, or once it has dropped. One sent while that guest's own connection to
  the Room is down is lost too (`SignalClient.send` drops it). While the host is away or that
  connection is down, and while the host is back and has not resumed, the guest reads "Marker not
  added: the host can’t be reached." and nothing is counted.
- **A guest's note reaches every browser in the call.** It is a marker's `label`, and the Room
  passes a `marker` on to everyone else, as it does chat, and keeps nothing. Only the host's
  page keeps the note and no page shows it during the call. The host's own notes never leave
  its browser.
- **A note that is still being typed when the take ends is dropped.** The field closes with the
  take and nothing is saved before Enter or **Save**. A reload of the page loses it the same way.
- **A producer, and a guest whose browser cannot record, have no marker controls.** The Marker
  key, the two rows in **More** and both keys are there only while this tab's own capture runs.
- **A guest's note is placed when it reaches the host, not when the guest began typing.** The
  host's own note is placed at the moment its field opened. A guest's clock is not trusted and
  the `marker` message carries no time, so a guest's note sits a few seconds after its moment.
- **A view link is the invite link with a flag, so it is exactly as private.** Anyone who has it
  can watch. It shows the call's live picture, not the recording, and it adds one more connection,
  by which everyone's live budget is divided. It takes one of the two unrecorded slots; refused at
  the cap it reads "The room is full right now" until the source is reloaded.
- **The stage view's grid is fixed and has no names.** It carries the live picture of up to eight
  cameras and the shared screens, so on a weak link it is the first to stutter.
- **Two people of one name: the one listed first is shown by a view link.** The order is that of
  `remotePeers`.
- **A view page left open keeps the session going,** and with it the lock and the lists that end
  with the session. The viewed person is not told that a view is open, and a Help ask sent to a
  view does nothing. Opened on a computer that is in the call, its sound plays the person a second
  time: mute that tab.
- **A check link works only while its room does, and it is the invite link.** The checks
  run against the room, so an expired room shows "This room link doesn’t work"; opening a
  check link joins nothing and so does not extend the room's 30 days. Without `?check=1`
  it is the invite link, so it is exactly as private. The page starts on the browser's
  default camera and microphone, like the lobby, and no device choice is remembered for
  the day of the call.
- **Echo cancellation can only be chosen in the lobby.** The call has no control for it, and
  the host cannot switch it for a guest. A person who wants it on or off leaves and joins
  again, which ends their part of a running take.
- **Echo cancellation was checked with test microphones only.** No take from a person on real
  speakers has been listened to (`MANUAL-TESTING.md`, the echo cancellation row in section 8).
  Whether the browser still delivers two channels with it on is read from the microphone, not
  assumed: Stereo is offered only when the microphone reports two.
- **The lobby answer goes to every tab in the room.** Only the host's page shows it, on the
  name tag; the Room relays `recording-capability` to everyone, as it does the browser notes.
- **The answer on a name tag can be cut off.** A name tag truncates in a small tile; the whole
  text is in its tooltip. A guest on speakers gets no line of their own.
- **A take saved from its crash copy does not say whose audio was echo-cancelled.** The lobby's
  Save to folder and the call's Save what was recorded rebuild the report from the crash copy,
  which holds no such note. The files are the same; only the mark is missing.
- **After a resume, files from before the reload can miss the echo-cancellation mark.** The
  reloaded page knows only what was announced to it since: the host's own first file is never
  marked, and neither are the files of a guest who left before the reload.
- **The echo-cancellation mark does not reach a guest's own backup or the call-audio copy.**
  Both hold the same processed audio; the note in `sync.json` says so in words, and a returned
  backup's own `.json` does not mention it.
- **A script is sent once, to the people in the room at that moment.** Someone who joins
  afterwards is not sent it, and an offer nobody answered does not survive a reload of that
  person's page. The host sends it again, and everyone else is offered it again, also those
  who already used or ignored it. The host is not told who used it.
- **Using the host's script replaces the person's own for that room, with no way back.** The
  offer says so before the click, and shows the reading time but not the text. The reading
  time counts words by spaces, so a script in a language written without them reads as about
  a minute.
- **A take recorded alone is not listed under “Your last recording wasn’t saved” after a crash.** The crash
  copy holds guests' bytes and writes its notes only with them, so with no guest its
  directory stays empty and the next lobby removes it. The host's own camera file and WAV
  master are listed there under Backups on this device. After a reload the folder's own
  `host…wav` keeps the placeholder header a closing page leaves, and nothing repairs it.
- **A guest who joins a take that is already running sees no countdown,** only the notice
  and the REC pill, and is recorded from that moment. The host cannot set that guest as
  not recorded until the take ends.
- **A host recording alone whose connection to the room drops still ends the session,
  but the guests set as not recorded are kept** because the take is still open. The
  choice is still forgotten when everybody's connection drops while no take runs (for
  example between two takes), and when the host starts a take while their own
  connection is down and everybody else drops before it is back, because the room has
  not heard of that take.
- **Continue alone is not remembered.** After a reload the host is in the waiting room
  again, and the call screen is one press away.
- **A guest who joined a running take learns its id from `role-assigned.take.id`.** It falls back
  to the host's first acknowledgement only when `take` is absent or empty; before that fallback
  arrives, a re-announcement still looks new to it.
- **While the host's connection to the room is down, a guest who joins is not recorded.**
  The Room has no host to ask; the guest is started when the host is back.
- **The shortcut keys are fixed and exist only on the call screen.**
  A bare letter is read as the keyboard layout types it, so a layout without Latin letters has
  no A, V, C, T, M or N. A letter typed while no field has focus is a key press: text typed
  after clicking outside the chat field switches the microphone and the camera. No key works
  while any input has focus, a teleprompter slider included, with one exception: **?** closes
  the list from its switch. The waiting room has no keys. A key that presses a button does
  nothing while an open panel hides the control bar on a phone.
- **On a Present-only device in a window narrower than 640 px, single keys that are off cannot be
  turned on in the call.** Its **?** button is hidden there and it has no More menu; once the single
  keys are off, **?** is off too, so they come back on only from the lobby, a Leave and a Rejoin
  away, or in a wider window. Two tabs do not share a change while
  both are open: each reads the stored choice when it loads. In a browser that blocks storage
  the choice lasts until the page is reloaded, so one made in the lobby holds for that call.
- **On a keyboard without Latin letters, Alt+R and Alt+S are the keys where QWERTY has R and
  S.** A desktop or a browser that takes one of the chords for itself never passes it to the
  page. A guest's "Stop and save" has no key.
- **Alt+R and Alt+S have not been run on a Mac.** They rely on Option+R and Option+S reaching
  the page with the key codes of R and S (`MANUAL-TESTING.md` rows 8.51 and 8.52).
- **A removed participant can come back in another tab.** The Room remembers the tab's id
  (`lib/client-id.ts`, session storage), and the invite link is still the only credential for
  joining unless the host has turned the waiting room on: a new
  tab, a private window or another browser is a new id, a client that sends no id is closed but
  cannot be remembered, and a browser that blocks session storage sends a new id on every load,
  so that tab gets back in by reloading. The list is the session's: when the last person leaves,
  or a host who is alone in the room reloads, it is emptied and the removed tab can join again.
- **A waiting room is by tab too.** A host in a browser without the room's host token is a guest and
  waits like one; nobody can let it in from there. Anyone with the link can fill the eight
  waiting places with names of their choosing, and others then read "Too many people are waiting";
  the host refuses them or locks the room. A refused person can knock again, and their second
  device waits like anyone. A person whose reconnect is held while their own capture runs (their
  id was forgotten: everyone dropped at once) keeps the call screen and is told nothing until the
  host lets them in; their backup keeps recording. A page older than this Worker stays on
  "Connecting…" while it waits; a reload fixes it.
- **A lock is by tab, and ends with the session.** A person the Room seated before the lock
  presents the same client id on a reload and gets back in. One whose browser blocks session
  storage sends a new id on every load, so after a reload in a locked room they read "This
  room is locked" until the host unlocks. When every connection drops at the same moment the
  session ends and the lock with it, and the room is open again.
- **A mute is a request.** The Room passes it on and the muted person's own page carries it out;
  a page that does not know the message, or was changed to ignore it, stays unmuted. Removal is
  what the Room enforces.
- **A host's mute turns off a microphone and nothing else.** That person's media board pads and
  the sound of a video they present keep playing, in the call and in their files; the host can
  ask, or remove them. A mute is not remembered either: after the muted person reloads, their
  microphone is as their lobby left it.
  The one exception is a take that was already running when that person first opened the
  media board: what a pad plays while they are muted is not in that take's MP4 or backup.
- **A person muted while their page still reads "Connecting to <room>…" sees the mic button there as
  on.** The waiting view keeps its own switch. The call screen shows it off, with the note, as
  soon as it appears, and one press there turns it back on.
- **A participant removed during a take keeps recording in their own browser.** Their page holds
  the call screen, as for any terminal close during a take, and says "The host removed you from
  this call. Press Stop and save my recording to keep this recording."; until they press it, or
  Leave, their camera and microphone go on into their own backup and nothing more reaches the
  host. On the host their files end at the removal and read incomplete (no finish signal), and
  End & save does not wait for them. A capture that had started but not yet reached the host
  is ended for them instead, and they get the removed screen; its backup is in their browser.
- **A removed participant who presses Leave call instead of Stop and save gets the page of
  somebody who left.** The take is saved the same way and that page offers the backup. It does not
  say that the host removed them, and has no **Rejoin**, which the room would refuse. When the removal comes
  while the save that Leave started is ending, the page can still have it.
- **A backup a removed participant was sending back stays stalled on the host.** That person
  still finds it in the lobby of any ordinary room link, unless the browser clears it.
- **A guest whose connection to the host is broken while the host is still in the room reads
  "Sending your last few seconds to <host>." while the take is saved.** Nothing gets through: the page goes
  by who is in the room. A guest whose host has left, who was removed or who sends later reads "Saving your files."; one removed while the take still starts can read "Sending …" for a moment.
- **A present-only device removed during a take gets a download link only for a screen that is not
  whole in its browser's storage.** It has no camera backup. A screen that is whole there is listed
  in the lobby of an ordinary room link until it is deleted or the browser clears it.
- **Nobody else is told why a person left.** A removal reaches the other participants as an
  ordinary `peer-left`; its `reason` is `removed`, and all the host's page keeps of it is that it was not a lost connection.
- **Mute and remove are on the call screen only.** **Room access** and
  the rows for people at the door are also on the host's waiting screen, but a host whose
  page still reads "Connecting to <room>…" cannot mute or remove the person it is connecting to, and a
  removal cannot be undone from the panel: the removed person opens the link in a new tab.
- **After a host reload the rundown has lost its place.** **Resume recording** brings back the
  take's markers, not the segment that was running: the panel has no current row and reads
  "Next:" with the first segment until the host chooses the segment the show had reached in the list
  above the button and starts it. That start is one more marker with the segment's name,
  and the segment's clock counts from it.
- **A rundown is started by hand.** A take does not start its first segment, so that
  segment's marker is where the host pressed **Start segment**, and the chapter list opens with
  `0:00 Start` before it when the press came a second or more into the take.
- **A rundown cannot be changed during a take.** The editor is there between takes only, and
  only in the call: the lobby and the waiting room have none, so a host alone in the room
  cannot write one until someone else has joined. When everyone else leaves between takes
  and someone joins again, the panel is closed; the text is kept.
- **The rundown is the host's alone, in one browser.** Guests and producers have none and
  never see the host's, and a host whose browser cannot record has none. It is in no file
  except as chapter markers. Another browser starts empty, a second tab of the same room
  reads it once, when its call screen opens, and a room's rundown stays in the browser
  after the room has expired, until the site's data is cleared or the browser deletes it.
- **The rundown times one segment at a time.** The planned total is not held against the take's
  own clock, and a segment that runs over is said only in the panel and in the line on the host's stage: there
  is no sound and no notice. A length is written as minutes and seconds (`2:00`); written
  another way (`2 min`) it stays part of the segment's name, and one of an hour or more is
  shown with hours (`90:00` reads `1:30:00`). After a host reload the clock of the segment
  the host goes on with counts from the press that started it again, not from where that
  segment began.
- **Pop out floats one person, and never a shared screen.** The browser gives a page one
  such window: popping out a second person moves it. A screen someone presents has no item.
- **The popped-out window is the bare picture.** It has no name tag and no mic badge, and
  it does not show the initial a tile shows while that person's camera is off.
- **Someone who presents their entire screen shows the popped-out window too.** It lies on
  top of everything on that screen, so the call sees it and it is in that screen recording,
  a guest set as not recorded included. A shared tab or window does not contain it.
- **Pop out is not offered on a phone, to a producer or to a present-only device.** After
  a reload nobody is popped out, and the item is clicked again.
- **A popped-out window closes when its person reconnects, and is not opened again.** It
  holds that connection's stream, a rebuilt connection has a new one, and the browser
  opens such a window only on a click. The notice about a window that did not open stays
  until the next pop out or the next camera or microphone switch.
- **The framing guide divides the preview, which is not always the whole picture.** The
  lobby preview is a 16:9 box that crops any other shape, so with a camera that gives 4:3
  the recording has a little more above and below than the lines show. The guide is not
  offered on a phone, is not remembered from one visit to the next, and the call has none.
- **A camera that offers the browser none of the camera settings has no Camera settings… item.**
  The item is missing from the camera menu, as it is for a person who joined without a camera.
  Zoom, pan and tilt are listed only where the browser already lists them: a camera whose
  controls the browser opens only after its "use and move your camera" permission shows no such
  rows. Brightness, contrast, saturation, sharpness and focus have no control.
- **Background blur only where the computer does it.** openMeet runs no blur of its own, so Linux
  and most cameras have no row. A blur set in the system's own video menu has no row either, and
  it is in the recording all the same. A camera switched to during the call starts with its own
  blur setting.
- **After a camera setting is changed in the lobby, a camera switched to in the call is asked for
  the frame rate the lobby camera delivered, not the one that was picked.** Chrome drops the size
  and frame-rate entries from a track's constraints once a camera setting is applied to it
  (measured on Chrome 155), and the stable stream reads the asked rate from those constraints at
  join, then from the track's settings. The two differ only when the lobby camera fell short of
  the picked rate.
- **Camera settings are not remembered.** A change of camera, a reload or a rejoin starts from what
  the camera has, and **Reset** goes back to the values at the panel's opening, not to the camera's
  factory values. The waiting room has no panel: it is in the lobby before and in the call after.
- **A change of camera, quality, frame rate or echo cancellation in the lobby opens the camera again.**
  The sliders then show what the new capture has, not what was set on the one before.
- **A long exposure time can lower the frame rate the camera delivers, and the file follows.** The
  self-view is mirrored, so Pan moves the other way on screen than in the recording. While a slider
  has the keyboard, **M** and **N** mark nothing.
- **A calendar entry is offered only in the host's lobby (inside Room options).** The waiting room
  and the call have none, and a host in a browser without the room's host token is a guest
  there. The entry is one hour long with a fixed title and text; the calendar that opens it
  can change them. A start in the past is accepted.
- **The room knows nothing of a calendar entry.** It shows no countdown and sends no reminder.
  The entry holds the invite link, so whoever can read the calendar can join the room;
  **Add to Google Calendar** hands that link to Google and **Add to Outlook** hands it to
  Microsoft. Opened from a calendar in another browser on the day, the link makes the host a
  guest with no Record button: the host token is only in the browser that made the room, which
  the note says.
- **A session more than 30 days ahead cannot be put in a calendar from the lobby.** The entry
  is refused by the room's closing time as it stands, and a join only moves that to 30 days
  from the join. The host makes the entry within 30 days of the session, after joining the
  room once if it was last used longer ago than that.
- **A producer and a Present-only device cannot raise a hand:** they have no tile to show it on.
- **A raised hand stays up until its owner lowers it.** Nobody else can lower it, speaking
  does not, and it is still up when the call comes back after everyone else left. A reload
  lowers it. Hands are not kept in order: the tiles show who, not who was first.
- **While a screen is presented in a window narrower than 768 px only the first other
  person has a tile,** so another person's raised hand is not on screen there. A screen
  reader still reads it out.
- **A reaction is not read out by a screen reader,** and it is drawn only on a tile. A
  producer and a Present-only device have no tile and no reactions. A person whose own tile is not on screen (a screen is presented in a window
  narrower than 768 px) sees nothing of a reaction they send.
- **A reaction sent while the sender's connection to the Room is down is lost.** It shows on
  the sender's own tile and reaches nobody else (`SignalClient.send` drops it), and nothing
  tells the sender. The same holds against a Worker deployed before reactions: it ignores
  the message.
- **The Room passes on up to 200 reactions in ten seconds from one person.** They share the
  allowance for everything else. The limit of one a second from one sender is kept by each page that
  receives them.
- **A person who joins again starts with new allowances,** on the Room and on each connection, and
  nothing limits how often someone joins.
- **The allowances count what a page sends, also when somebody else made it send.** The host's page
  sends its look, presence and capability again for each join, and a page answers each offer. So a
  changed page that joins again and again, or sends many offers, can use up another person's
  allowance. Somebody who joins in those ten seconds may miss the logo; the others may see a wrong
  microphone, camera or hand until that person changes something again or somebody joins; that
  person's markers and reactions are lost; and a screen that person starts to share, or the
  connection to somebody who joins just then, may not come about until one of the two joins again.
- **Ended screen shares stay in later offers.** An offer reaches the 1,000,000-character limit
  (`MAX_MESSAGE_LENGTH`) after about 125 screen shares with sound on one unbroken connection. In a
  call of ten, the 8,000,000-character allowance for connecting is reached after about 55 shares
  when one is stopped and the next started within ten seconds. In either case the offer is dropped
  and that viewer sees neither that share nor a later one until one of the two joins again.
- **On a direct connection only chat lines are counted,** not other frames.
- **After an interruption the record of who was told keeps no times from before it.** The
  log is held in memory. A resumed take's `recordingNotice` starts at the resume and
  lists, under `fromCrashCopy`, the guests whose camera note in the crash copy carries a
  channel key; a take saved from its crash copy has only that list. A producer, a
  Present-only device or a guest set as not recorded who was there before the
  interruption and gone by the resume is in neither, and a guest whose camera file has
  parts but no note is not listed. A guest whose note had no key yet when the take was
  interrupted (the last seconds before it) is not listed either, and a resume does not
  take up that guest's waiting channel, so their line reads `confirmedAtMs: null`.
- **Only a recording channel shows that a page was told.** A producer, a Present-only
  device that is not presenting, a guest set as not recorded and a guest whose browser
  cannot record open none, so their lines in `recordingNotice` never get a
  `confirmedAtMs`. No acknowledgement is sent for them, and nothing shows that a person
  read the notice.
- **A person who reconnects has one line per connection in `recordingNotice`.** The Room
  gives a returning connection a new id and the record does not join the two. A take
  keeps 64 lines; past that it says `capped` and later connections have none.
- **A file sent from chat is judged by its name.** `lib/shared-file.ts` lists the extensions
  that may be sent and the host's page writes no other, but the bytes are not looked at: a
  file of a listed type can still be harmful to the program that opens it.
- **Only the host can be sent a file.** There is no way to send one to a guest, or from the
  host to anyone.
- **A file's sender cannot take the offer back,** and the host cannot stop one participant
  from offering again after **Not now**. The file's name and size are all that leaves the
  sender's device before **Save to folder**, and at most eight offers from one participant
  wait at a time.
- **The host is not asked about a file while its take records or saves.** The question
  appears when the take has ended. A file accepted before Record goes on arriving during the
  take when its sender's page records nothing (a producer, a guest set as not recorded, a
  guest whose browser cannot record), 100 MB at most; a sender whose page records, a guest's
  Present-only device included, waits for the take to end.
- **A file that was arriving when the host reloads is lost.** Its sender reads that the host
  did not save it, and sends it again. If the browser was killed before the page could end
  the file, an empty file of that name can stay in the folder.
- **A file sent from chat is in no take.** It is not listed in the **Take** panel, the sync
  file or the chat log, and the crash copy holds none of it.
- **A sender who waits alone is told nothing of a file that is still offered.** Neither
  "Everyone else left" nor the waiting screen has a line for it. The offer is kept and
  reaches the host when the host is back.
- **A guest's lobby opened in a second tab during a take ticks the copy that is still growing.** After Join there the
  host is offered its beginning. Nothing is lost and the copy is not marked **Delivered**, but once the host has saved that
  beginning, the whole copy is refused until the host reloads the page; it can still be downloaded.
- **A private message is not confirmed as delivered.** The sender's line appears the moment it
  is sent. A line that was not handed to a person, because the connection to them is not up yet
  or has failed, or because their page was loaded before this build, reads "Not delivered…" on
  the sender's screen and is not sent again. In the first moment of a connection, before the
  other page's hello has arrived, a line reads "Not delivered" to that person. A line handed to
  a connection in the moment it drops is lost and nothing says so. A Present-only device is
  never named in the note. A person whose connection to the Room dropped is not in the call
  until they are back, so a line sent meanwhile does not reach them, is not sent again, and
  its note does not name them; when they are back they have a new number.
- **A private message is kept from the other people in the call, and from the server, not from
  a shared screen.** It goes over the connection to that one person. Its pop-up shows its text, so someone who shares their whole screen, or the
  window the call is in, shows it to the call, and a recording of that screen holds it. The
  chat file never does.
- **A person who reconnects has to be chosen again.** The Room gives a reconnecting tab a new
  id, so the chat panel says the person left or reconnected and sends nothing until someone is
  chosen. Under **To** a person reads as the page's own words and a number, `Guest 2`; someone who
  comes back gets a number nobody had, never another person's number, and a present-only device
  is not listed.
- **A private message that arrives while chat is open does not move To.** An answer goes where
  **To** says, to everyone if nobody is chosen. And chat opened on Everyone is addressed to the
  sender of the newest private message that arrived while chat was closed, if that person is
  still in the call; a person already chosen is not replaced. That also holds when a message for
  everyone arrived after the private one: an answer goes to that person alone until **To** is
  changed.
- **A number under To is this page's own.** `Guest 2` on one person's screen is not `Guest 2` on
  another's, and a person who reconnects gets a new number. A display name is still its owner's
  text and can say anything; the words before it are the page's, and they are the ones to trust.
- **Every take is its own set of files.** `timeline.hostStartUnixMs` in each sync file places the
  takes on one timeline; nothing joins them. After a host reload the next take's files carry no
  `_take<n>`. In a tab that lost the host seat during its take, End & save saves that tab's files,
  and another take would record that tab alone. A host who is let in as a guest because its room
  was made again has its running take ended and saved by itself.
- **A guest whose page missed the stop stops when its connection to the room is back,** and its
  backup is offered to the host. If everybody had left the room by then, that guest goes on
  recording into their own backup until the host is back or the next take starts.
- **The rundown starts over with every take:** the host chooses the
  segment the show had reached in the list above the button and starts it, which marks
  it in the new take.
- **A guest whose first clock estimate arrives after a resume loses it if the host's
  browser closes again.** The receivers a resume builds do not write to the crash copy's
  notes, so a save after that second crash says to align that guest by waveform. A crash
  copy never holds a second estimate either: a take saved from one has no `end` in `clock`.
- **A real loss can be filled one frame short.** A gap is measured against the frame before it, and
  that frame's own timestamp can be up to 8 ms late. Measured in Chrome, 30 stalls that each lost 5
  frames got 135 of 150 frames of silence, so after many stalls the WAV is a little shorter than the
  MP4.
- **Where a track's timestamps run steadily early against its samples, real gaps go unfilled for a
  while.** The track the app records from showed no such drift. Where it happens, the surplus that
  builds up absorbs real gaps until it is used up, a second at most.
- **openMeet records no FLAC.** A FLAC copy of a WAV master is made afterwards, with the
  `ffmpeg` commands in the sync file, by whoever has the folder. A take still needs the
  WAV's full size on the host's disk and in each guest's upload while it records (24-bit
  at 48 kHz: about 520 MB an hour for a mono master, twice that in stereo). Nothing
  deletes a WAV; the person does, after the check.
- **A WAV that reads Empty still has FLAC commands.** As with its pairing command, the
  report lists them for every audio master it names. A WAV that holds only its header
  gives a FLAC with no samples and a check that prints two equal MD5 lines, those of no
  audio; `ffmpeg` says the file is missing only for a name that is not in the folder.
- **A WAV backup a participant downloads has no FLAC command on their screen.** Their
  page gives the file; the two commands are in the README.
- **A returned backup's two commands are only in its `.json` note.** There the quotes are
  escaped, and no screen shows the commands with a copy button.
- **A WAV master past 4 GiB is RF64.** Its header is an RF64 one with 64-bit sizes, which
  ffmpeg and most audio editors read in full; Python's `wave` module and other tools that
  read only plain WAV refuse it. A WAV whose 44-byte header has no reserved chunk still
  declares 4 GiB past that point, and only ffmpeg reads it to the end.
- **Microphone only is kept per room, not across rooms or browsers.** The choice is
  stored in this browser under `om_mic_only_<slug>`, so a person with no camera presses it
  once for each room. While it is pressed the lobby's storage figure still
  counts a camera file, so it overstates what that person's recording needs. A person
  whose camera never started gets no Speaker row in the lobby after pressing it; the
  call's microphone menu has one.
- **A person who joined with the microphone only cannot turn a camera on in that call.**
  A running recorder cannot be given a video track, so the stream keeps the shape it was
  joined with. They leave and join again with a camera. The host is not told before a take
  that such a person has no camera: their tile shows an initial, as it does for a camera
  that is turned off. On a computer the others' More menu still lists **Pop out** for
  that person; choosing it opens no window and shows the notice about a window that did not
  open.
- **A file recorded with no camera sits in the camera file's place.** The health panel
  lists it as "Camera", a returned backup of it is named `…_camera_…`, the page shown after
  leaving offers it as "Download recording", and a take saved from the lobby after a crash
  lists it as a camera file. Each is an MP4 that holds sound and no picture.
- **A guest with no camera whose browser cannot record a WAV master** (Safari) is recorded
  as that MP4 alone, plus the host's call-audio copy. Not tested: recording is
  Chromium-only.
- **A take saved from the lobby after a crash, and the host's own part from before a
  reload, list a file recorded with no camera as a camera file.** Neither has the file
  check that says otherwise, so the sync file of a take saved from the lobby still prints
  a pairing command for such a file, which `ffmpeg` refuses (the file has no video
  stream). The aligned-copy command for such a file is labelled "aligned copy of the
  video", because the label follows the file check, which these takes lack; the command
  itself works on it. A file whose check says it has no picture is labelled "aligned copy
  of the audio".
- **A guest's file recorded with no camera is named as audio only only when that guest's
  take finished cleanly.** The guest says so in its finish message. A guest that left
  early, that the host removed, whose stream was abandoned, or whose take was saved from
  the lobby after a crash never sent it, and its file is listed as a camera file. It is
  the guest's own word: a guest that says it for a file with a picture gets that one file
  listed as audio only.
- **A backup is offered by itself only after the host's stop.** A guest who leaves during a
  take, whose tab the room closed, or whose take a new take ended, has the backup listed in its
  lobby under **Safety copies in this browser** with **Send to host**, unless the browser clears it. A backup of which no chunk reached
  the disk (browser storage unavailable, or a directory that took none) is in memory only and is
  not in the lobby: the done line sends the guest to the download link and does not say to
  rejoin. The end of a take says only whether the camera and the WAV arrived: a screen recording
  that fell behind while those two arrived is not offered, and neither is a present-only
  device's; it has a download link in the tab. A guest the host set as not recorded offers nothing.
- **A backup offered after a take travels on the uplink the call is on.** It starts when
  the host presses **Save to folder**, waits while this guest's next take records, and is
  the whole take again, also when only its last seconds were missing on the host.
- **A guest with more than eight offers waiting is turned away.** After several takes the
  host has not answered, the next take's backups are refused and the guest reads that the
  backup was not saved on the host's computer; the lobby lists them until they are deleted or
  the browser clears them.
- **A take sent later leaves the host without that guest's full-quality files until the
  backup is saved.** The host's `guest…mp4` and `.wav` for that guest stay in the folder empty
  (or end where the switch was turned on) and read Empty or Incomplete in the summary and the
  sync file, with the advice to ask for the backup. The whole take is the returned backup,
  `backup_<name>_…`, which the sync file does not list and whose own `.json` says to align
  it by waveform; the call-audio copy of that guest is on the host's timeline. If the guest
  leaves or closes the tab before the host has saved it, or the host answers **Not now**,
  the backup is only in that guest's lobby. If browser storage fails during such a take,
  the backup goes on in memory under the existing warning, and from there on that guest's
  camera and WAV are held nowhere else. A screen recording of such a take is held in memory
  the same way, with the same warning: until the host has saved the offer, closing the tab
  loses it.
- **No page offers a download of a screen backup that is held in memory only.** The done line
  has links for the camera and the WAV backup, and the lobby lists only backups on disk, so a
  screen backup whose storage was refused or did not answer is lost when the tab closes.
- **When every guest sends later, a host reload leaves no take to resume.** The crash copy
  writes its notes with the guests' bytes, and none arrived, so the host is offered neither
  **Your last recording wasn’t saved** nor **Resume recording**. When the host is back the guests' pages
  stop by themselves and offer their backups, and the host's own camera and WAV from before
  the reload are in its lobby under **Backups on this device**. With one streamed guest, or
  a switch turned on during the take, the take resumes as usual.
- **Turned on during a take, Send my recording later does not call back what the browser
  already holds.** Up to 16 MiB a channel was handed to the browser before the switch and
  still goes out, and the host writes it.
- **Send my recording later is the guest's alone and is not remembered.** The host is not
  asked, and is told only by the **Tracks** tab ("Stopped", "Their browser may have the rest."). A
  reload or a rejoin starts with it off, and a guest who reloads during a take is streamed
  again from there. A present-only device has no such switch, and neither
  has the waiting room: the choice is kept while a guest waits alone and its line is back
  with the call.
- **A take sent later is still encoded twice.** The recorder that feeds the stream keeps
  running with its output dropped, so the switch spares the connection, not the processor.
- **The host's Tracks tab can misread a screen share of a take sent later.** The share's
  stop is said once, as soon as its backup's storage has answered, which can be before
  the host is reading its channel, and is not said again: the row then reads "Not
  arriving", or "Behind …", instead of "Stopped". No file is affected.
- **The summary does not say that a guest chose to send later.** That guest's rows read
  "Incomplete. The upload from <name> stopped before the end, so this file ends early. Their
  backup has the rest.", which is true of a stream that fell behind as well as of one kept
  back, so the two are not told apart.
- **A screen stretch that already reached the host whole is offered again.** After a take
  whose backups are offered, every screen stretch's backup is offered, also one whose stream
  was finished, and it travels a second time if the host saves it.
- **For as long as a take sent later records, the status bar's line on the host's page reads
  "Check <guest>’s track".** The guest's own reads "Your recording is offered to <host> after the take".
- **A deck is pictures or one PDF.** The Share menu's **Present slides (PDF or pictures)** picker
  offers images and PDFs. A PDF picked with anything else, or several PDFs, presents
  nothing and the menu closes; a slides file such as a .pptx picked anyway is left out of a
  set of pictures, and when nothing is left nothing is presented and the menu closes. Both
  show `Pick one PDF, or one or more pictures.` The
  slides are turned with the two buttons or the four slide keys.
- **A PDF with a password, or a broken one, presents nothing.** The call shows a notice
  saying why, as for a file that is too big (over 100 MB): `This PDF is over 100 MB.`,
  `This PDF has a password. Save a copy without one and present that.`, or
  `Could not open this PDF.` There is no password prompt, and no notice while a PDF is opening.
- **A page that takes over 10 s to draw, or fails, is a black slide.** `show` still moves to it.
- **Pages past 1000 are not in the deck.**
- **A picture over 50 megapixels inside a PDF, and a JPEG 2000 picture, can be missing from
  its page.**
- **Text in a font the PDF does not embed is drawn with a font of the computer.** Nothing
  is fetched to replace it.
- **The PDF's links and text are not usable.** Everyone receives the page as a picture.
- **A page is drawn on the presenter's main thread,** so a heavy page can cost a recording
  tab a moment of work.
- **A picture that cannot be decoded is a black slide.** `show` still moves to it, and the
  count includes it.
- **The Previous and Next row is not always on screen.** While the presenter waits alone
  ("Everyone else left") the call screen is unmounted and there are no buttons; the deck
  keeps its slide and the row is back, on that slide, when the call is. On a phone the
  chat sheet can lie over it.
- **Only the presenter turns the slides.** Nobody else in the call can, and a slide change
  drops no chapter marker.
- **The slide keys do nothing while a field, a fader or a list has the keyboard,**
  the message box of chat among them.
- **With incoming video stopped only the first screen carries the note and Show video.** The
  other screens are black tiles under their names, which still play their sound. With four or
  more screens on a phone each tile is small, and nothing enlarges one.
- **A portrait picture is the middle of the camera's wide picture.** A 1080p camera gives
  608 x 1080, not 1080 x 1920, and the lobby's "Capturing" line shows the real size. It is
  encoded at the chosen quality's bitrate, which is more than that many pixels need. It is not
  offered on a phone, has no framing guide, cannot be changed during a call, and was checked
  with test cameras only.
- **The host is not told the answer to a help request.** "Asked <name>" reads the same whatever
  the person does; the host sees a restart as that person's tile leaving and returning.
- **A page the Room never seats does not give up.** With its WebSocket blocked, it has no role and stays on
  "Connecting to <room>…". And when the host leaves and comes back while another guest keeps the page in `connecting`,
  the first start still counts, so the page can give up soon after the host is back; **Try again** is there.
- **A help request reaches a page still on "Connecting to <room>…" but is drawn only on the call screen.**
  The page keeps it and shows it when its call screen appears.
- **A restart gives that person a new id.** A screen they present starts a new file, and their
  Volume fader and the chat's **To** are forgotten, as on every reconnect.
- **A page that does not know `peer-help` shows nothing.** A Worker deployed before this
  message drops it too. In both cases the host's line still reads that the person was asked.
- **Nothing limits how often the host asks.** After **Not now** the same question can be sent
  again at once.
- **The host does not see which device a person is on or what they have.** The microphone and
  camera asks name no device, and the host names the one it wants by voice.
- **A person who joined with the microphone only gets the camera ask.** Their camera menu then
  reads "You joined without a camera. To use one, leave and join again."
- **A producer and a present-only device are not asked about devices.** The host's row offers
  them **Restart connection** alone, and a page without device menus drops a device ask.
- **Where a browser cannot switch a device mid-take, the opened menu reads "Switch after this
  take".**
- **A title is not remembered and cannot be changed in the call.** It is typed in the lobby
  for one visit; a person who wants another leaves and joins again.
- **A producer and a Present-only device have no title.** Their lobby has no field and they
  have no tile to show it on.
- **A small tile shows the name alone.** In a tile narrower than 320 px the title is hidden;
  its owner's tag still holds it in the tooltip.
- **A title is its owner's own text and nobody checks it.** Only its type and length are
  checked, and the only file it is written to is the sync file's `nameTags`.
- **A take saved from its crash copy has no `nameTags`.** Its sync file lists names only, in
  `guests[]`.
- **After a host reload `nameTags` holds only the titles of people in the room after it.** A
  guest who left before the reload is listed by name only, or not at all when nobody else has a
  title.
- **`nameTags` leaves some people out.** A guest set as not recorded, a producer and a
  Present-only device have no file of their own, so they are not listed.
- **The look can only be chosen in the host's lobby.** A change needs the host to leave and
  join again, which ends the host's part of a running take.
- **While the host is away, a person who joins sees the plain look.** The people already there
  keep the last one.
- **The waiting room and the lobby preview have the plain look: no colour and no logo.**
- **The look is the host's in one browser.** Another browser starts without it.
- **A Worker deployed before `look` passes nothing on.** Guests then see the plain look.
- **The logo passes through the signalling server like every `look`.** It is relayed and never
  stored, and it is sent again to everyone each time someone joins.
- **Someone who shares their entire screen shows the logo,** and that screen recording holds it.
  The logo is drawn by the page, so no recording of a camera or a microphone holds it.
- **A notice at the top of the stage can cover the logo on a phone.**
- **A room's colour and logo stay in the host's browser after the room has expired.** The look
  is kept under `om_look_<slug>` in `localStorage` and is not removed with the room, so it
  stays until the site's data is cleared or the browser deletes it.
- **The program command shows cameras only.** It has no screen recording, no names on the tiles
  and one fixed grid; `leftOut` in the sync file names each file it does not read.
- **A resumed take's host tile shows one part.** After End & save the program command places the host's
  camera file from after the last reload, and the tile is black until then. A take saved from the lobby
  has the first part there, and its last picture stays. When that file holds no picture, the next part
  that does is shown. `leftOut` says it of each other part; the host's sound is whole.
- **A returned backup is not in the program command.** It reads the files the take wrote, and a
  person whose file ended early stays as a still picture from there.
- **A camera file with no sound track and no WAV makes the program command stop.** ffmpeg says the
  stream specifier matches no streams; the sync file's note says to take that file's input and
  its `adelay` out.
- **A camera file that holds no picture and is not marked audio only makes the program command
  stop.** A guest recorded without a camera whose take did not finish cleanly, and any take saved
  from its crash copy, have such a file; ffmpeg says `:v` matches no streams, and the sync file's
  note says how to take that file out.
- **In a resumed take with a host part that has no WAV, or an empty one, the host's voice of that part
  is not in the program file.** The sound is read per person, so the other parts' WAVs stand for the host.
- **During a deploy, a page loaded before it sends its chat through the server and does not read
  chat sent directly.** Its person does not see lines from pages of this build. Pages of this
  build still show that page's lines, which the Room relays.
- **During a deploy, a page loaded before it is not told that a line above the limit was dropped.**
  The Room lets 20 of its chat messages through in ten seconds and does not answer the rest, so the
  line looks sent.
- **The server still relays connection setup.** Chat goes over an encrypted connection between the
  browsers, but SDP and ICE pass through the Room, so a person who changes the server's code could
  place it between two browsers.
- **The record-alone page does not extend the room's 30 days.** It opens no socket to the room,
  so a room nobody joins for 30 days expires and cannot receive the take. The files stay in the
  browser, with **Download**.
- **A browser may clear its storage under pressure.** A take recorded alone is kept in browser
  storage, and **Download** is the second copy.
- **A take recorded alone holds the channels the microphone delivers.** The lobby asks for two
  as `ideal`, and the mono or stereo choice of the call does not apply to the page.
- **The record-alone page has no microphone warnings during the take.**
- **A host page loaded before a take recorded alone existed refuses the offer of its files.** The
  guest reads that the file was not saved.
