# Security Policy

## Reporting a vulnerability

**Please do not open a public issue or discussion for a security vulnerability.**

Report it privately through GitHub's private vulnerability reporting:
<https://github.com/pranshhu/openMeet/security/advisories/new>. That is the only
channel for security reports.

Please include what the issue is, how to reproduce it, and what an attacker
could achieve. A proof of concept helps a lot.

This is a small volunteer-maintained project, not a funded product. Expect an
acknowledgement within about a week. There is no bug bounty. Fixes ship on a
best-effort basis, and you'll be credited in the release notes unless you'd
rather not be.

## Trust model

Worth understanding before deciding whether something is a vulnerability.

**Recording bytes never touch a server.** Each peer records its own local track;
during a take the host also records each recorded guest's incoming live call audio
into the same folder, a copy that starts only once that guest's browser has begun
recording its own track. The guest streams chunks to the host over a WebRTC
DataChannel, and the host writes them straight to local disk via the File System
Access API. Each browser also keeps temporary safety copies: every participant's
browser a backup of that person's own part, and the host's browser a crash copy of
the guests' parts of the take
([data map](docs/privacy/data-map.md#kept-by-this-sites-server)). There is no
upload, no object storage, and no server-side copy — by design, and it's also why
the project costs nothing to run.

**The server sees metadata only.** The Cloudflare Worker and its Durable Object
handle REST and WebSocket signaling. The Durable Object is a dumb relay: it
forwards SDP and ICE between peers and never inspects them. D1 stores
room, session, participant and recording metadata (one row per take, written
only by the authenticated host) — never media, and from version 0.2.0 no display name
and no browser description (the user agent text). D1 does store the room name,
including one you chose, and the times of each call, each join and each leave. The
[data map](docs/privacy/data-map.md#kept-by-this-sites-server) lists every field.

**TURN relay traffic is opaque to the operator.** When symmetric NAT forces a
relay, the bytes crossing it are SRTP/SCTP-encrypted end to end. A TURN operator
sees packet sizes and timing, and the internet address that a browser calls from, not
content.

**A room holds up to 4 recorded participants (8 when everyone recorded joined with the microphone only) plus 2 unrecorded slots.** The caps
are per role: a 5th recorded participant (a 9th when everyone is on microphone only) is rejected even when an unrecorded slot
is free (`MAX_RECORDED_PEERS` and `MAX_AUDIO_ONLY_PEERS` in `packages/protocol/src/constants.ts`), and so is
a 3rd unrecorded one (`MAX_PRODUCERS` in `apps/worker/src/do/Room.ts`), but a
returning host is always let in, as one person too many until somebody leaves. The
unrecorded slots are shared by producers and Present-only screens. Both flags are
client-declared and nothing authenticates them, so anyone with the link can join
as a producer (in the call, never written to a file) or as a Present-only screen
(no camera or mic, but its screen is recorded to the host's disk).

**Rooms live 30 days, and every join pushes the expiry out another 30.** A link
that stays in use never lapses. A room is marked `consumed` on first join, but
nothing reads that flag, so the link keeps working as long as a slot is free.
Treat an invite link as a live secret, not a one-time ticket.
A check link (the invite link with `?check=1`) is the same secret: whoever holds it can
join the room.

**Chat lines and private messages go over the call's encrypted connection between the
browsers, and the server never receives them.** Other things still pass through the server in
plaintext, not end-to-end encrypted. These are the main items.

Only passed on:

- presence, with a raised hand and a title
- reactions
- chapter markers and their notes
- the teleprompter script
- the host's colour and logo
- the countdown
- what each browser can record
- whether a person is on speakers
- the host's requests to one person: mute, or check a device or the connection
- connection setup. It holds each person's internet addresses, and the others in the call
  receive it
- display names. Versions before 0.2.0 store them in D1

Also leaves something behind (the
[data map](docs/privacy/data-map.md#kept-by-this-sites-server) says for how long):

- start and stop of a recording: the host's start writes the take's row in D1, and the room's
  own storage holds whether a take runs, the last take's random number and whether the host
  has ended it
- the tab id: the room's own storage holds the ids of tabs that were let in, removed or set as
  not recorded
- the host token, from the host's browser only: with the join, when a take ends, and as a cookie
  where the browser keeps one; the server stores it, in D1 and in the room's own storage
- the room passcode: the room's own storage holds only its digest
- the host's choice of who is recorded: held in the room's own storage
- the host's room controls (lock, waiting room, letting in, removing): the room's own
  storage holds whether the lock and the waiting room are on (plus the entries for letting in
  and removing noted above)
- browser descriptions: the server's logs can hold them, the room name and the internet address
  for up to 7 days. Versions before 0.2.0 also store browser descriptions in D1

The server relays connection setup, so whoever runs a changed server could place it between
two browsers. A page loaded before this release still sends its chat through the server.

**The signaling socket accepts only the site's own origin.** A WebSocket handshake
whose `Origin` isn't the deployment's `PAGES_ORIGIN` gets a 403, so another website
can't open a socket into a room from a visitor's browser. A client that sends no
`Origin` (not a browser) is let through; the room slug still gates it.

**The web app ships security headers.** `apps/web/public/_headers` gives every page a
Content-Security-Policy, `X-Frame-Options: DENY` (no framing), a Permissions-Policy
that keeps camera, microphone and screen capture to the site itself, `nosniff` and a
strict referrer policy. The static export needs inline scripts, so the CSP restricts
where code, fonts and media load from rather than blocking inline script.

**A presented PDF is opened in the presenter's own tab.** PDF.js reads it in a worker
served from the site itself, with code evaluation switched off and nothing fetched, and
only the presented picture of a page leaves the page.

**Room names and the times of calls are stored in D1 and never deleted.** D1 keeps
the room name, including one you chose, and any person's name in it. There is no retention
policy or cleanup job today. From version 0.2.0, display names pass through the server
during a call and are not stored. D1 does not keep browser descriptions either (the
server's logs can: see "browser descriptions" in the list above). Older versions, and
rows written before the update, keep both until the operator deletes them; the
[data map](docs/privacy/data-map.md#kept-by-this-sites-server) has the statement for that.

## Known limitations

These are documented rather than hidden. Reports about them are welcome, but
they're already known:

- **The host token is a bearer credential.** A room never has two hosts: the
  newest connection that proves the token becomes host and the previous host tab
  is closed (code 4006). That is what lets a host reconnect or switch tabs, and it
  also means a leaked token lets its holder take the host seat over.
- **`POST /api/turn-cred` is unauthenticated.** Any valid, unexpired room slug
  mints credentials — the invite link is the only credential, so share it only
  with participants. Rate-limited to about 20 requests per minute per IP
  (`TURN_CRED_LIMITER`). Cloudflare's limiter counts per location and is
  approximate: on the demo a burst of 60 requests got its first 429 at about
  the 47th. Harmless while TURN runs in STUN-only stub mode, and bounded once
  relay credentials are live.
- **Room-creation rate limiting is per Cloudflare location**, not global
  (10 per minute per IP, `ROOM_CREATE_LIMITER`), and fails open if the binding
  is missing — a speed bump rather than a hard limit.
- **Room slugs carry ~47 bits of entropy** and are the sole capability for
  joining a room as a guest, unless the host has set a passcode or turned the waiting room
  on. Treat an invite link as a secret. A named room's slug can be guessed, so a room with a new
  name starts with the waiting room on; a host who turns it off makes the name the only credential.
  Anyone can check whether a name exists (`GET /api/rooms/:slug`, or a 409 from `POST /api/rooms`).
- **A room passcode is a digest in the room's Durable Object storage.** The host
  sets it in the room controls and guests type it before they join. The Room keeps only
  the SHA-256 of the slug and the passcode, compares it in constant time, and writes the
  passcode itself to no storage, database row or log. Tries are limited, to five wrong ones
  per socket and twenty per room in ten minutes, after which everyone new is turned away,
  also with the right passcode, until the window ends. The passcode is as short as six
  characters, so it slows guessing and does not stop a determined one. It does not gate
  `POST /api/turn-cred` or `GET /api/rooms/:slug`, and it does not hide that the room exists.
- **Removing a participant keeps out that tab, not that person.** The room refuses
  the tab the host removed until everyone has left, but the invite link is still the
  only credential for joining, unless the host has turned the waiting room on: a new tab, a
  private window or another browser joins again. A
  host's mute is a request the muted person's own page carries out; it can turn no
  microphone on, and a page that ignores it stays unmuted. The host can also lock the room
  against new joins: the Room then refuses any tab it has not seated in this session, but
  the lock ends with the session, and a tab that was seated can reconnect. It removes no one
  who is already in the call. With the waiting room on, a new tab is held until the host lets
  it in; anyone with the link can fill its eight places with names of their choosing.
- **The limits on how much one person can send slow a flood down; they do not end it.** The
  room passes on only so many messages, and so much text, from one person in ten seconds, and
  each page sends at most 20 chat lines in ten seconds to one person and takes at most 40 from one
  person on the direct connection. What stays open: a person who joins again starts from zero,
  and nothing limits how often someone joins. The limits count what a page sends, also when
  somebody else made it send, so a changed page that joins again and again, or asks again and
  again for a connection, can use up another person's share: somebody who joins in those ten
  seconds may miss the logo; the others may see a wrong microphone, camera or hand until that
  person changes something again or somebody joins; that person's markers and reactions are lost;
  and a screen that person starts to share, or the connection to somebody who joins just then, may
  not come about until one of the two joins again. On the direct connection between two browsers
  only chat lines are counted, and no other data. And while an update is rolled out, a page loaded
  before it is not told that a line above the limit was dropped.

## Scope

**In scope:** the Worker and Durable Object (`apps/worker`), the web client
(`apps/web`), the shared protocol (`packages/protocol`), and the D1 schema.

**Out of scope:** vulnerabilities in Cloudflare's platform (report those to
Cloudflare), browser vulnerabilities, and anything requiring an attacker to
already control the host's machine or browser profile.
