# openMeet

Studio-quality remote recording that never uploads your footage.

Each person's camera, microphone and shared screen are recorded locally at full quality
and streamed peer-to-peer to the **host's own disk**. No media server, no cloud bucket,
no upload step, no storage bill — no server keeps a recording. Files are saved on the
host's disk; each browser also keeps temporary safety copies until they are deleted or
the browser clears them. Self-hostable on a free Cloudflare account. MIT licensed.

> **Requires a Chromium browser** — Chrome, Edge, Arc or Opera on desktop (Brave works as host only after enabling brave://flags/#file-system-access-api).
> The host needs the File System Access API to write files, and every recorded
> participant needs `MediaRecorder` MP4 support. Firefox can do neither, so a Firefox
> guest joins the call but isn't recorded. Safari can't host; a Safari guest is recorded
> as video only (no uncompressed WAV), which is untested. Phones present a photo/video or the
> rear camera; a real screen comes from a second device joined with "Present only".

## Set it up with one command

```bash
curl -fsSL https://raw.githubusercontent.com/pranshhu/openMeet/main/install.sh | sh
```

That is the whole setup. It checks for `git` and Node, installs pnpm if it is missing,
clones the repo, installs the dependencies, opens a browser to log you in to Cloudflare,
creates the database, deploys the Worker, builds the site against it and deploys that to
Pages, then asks whether you want to store a TURN key. It ends by printing your own
address, `https://<your-project>.pages.dev`. You need a free Cloudflare account, `git` and
Node 22.12 or newer, and a terminal (the login and the two questions it asks need one).
Only want to look around first? This sets it up on localhost and deploys nothing:

```bash
curl -fsSL https://raw.githubusercontent.com/pranshhu/openMeet/main/install.sh | sh -s -- --local
```

[More options](#get-your-own-instance).

## Live demo

Try it at **<https://openmeet.pages.dev>** before you self-host. It is deployed from
`main`. Recordings go straight to the host's own disk, as on any instance; nothing is
uploaded, and the server's database keeps only room metadata, such as the room name, including one
you chose, and the times of each call, join and take, with no end date. The server's own logs
can hold internet addresses and browser descriptions (the user agent text) for up to 7 days.
Versions before 0.2.0 also store display names and browser descriptions in the database. The
demo may still run one, and names it has stored stay until they are deleted (see the
[data map](docs/privacy/data-map.md#kept-by-this-sites-server)).

It's one shared public instance on Cloudflare's free-tier limits, so it can hit them.
For real work, [run your own](#get-your-own-instance). The sponsor strip on its landing
page funds the project.

---

## Why this exists

Every hosted recording tool meters the same thing: how much footage you can pull back
out. That's because storing and serving multitrack video is their real cost, so it's
what they charge for.

openMeet has no such cost, because it has no storage. Bytes go from `MediaRecorder`,
over a WebRTC DataChannel, to the host's disk via the File System Access API. The
server sees signalling messages and a few rows of metadata — never a frame of video.

That also means the privacy of your footage is structural rather than promised: no recording
is kept on a server, so there is no retention policy for recordings to trust. The few rows of
metadata are kept, with no end date, and the
[data map](docs/privacy/data-map.md#kept-by-this-sites-server) lists them.

---

## What you get

**Recording**
- Separate full-quality file per participant — nobody's track is degraded by anyone
  else's connection
- **Uncompressed 24-bit WAV** master per person, alongside the MP4, at 48 kHz
  whatever rate the microphone itself runs at — mono unless that person picks
  Stereo in the lobby
- Screen share recorded as its **own** track, one file per sharing stretch, with the
  shared tab's audio (when the browser offers it) and a crash-safe backup on the sharer
- Selectable capture quality: 720p / 1080p / 1440p / 4K, at 24, 25, 29.97 or
  30 fps, and 50 or 60 where the camera offers them, and on a computer a portrait
  (9:16) shape for vertical video
- Raw audio — echo cancellation, noise suppression and AGC are all **off**, unless
  someone ticks **I’m on speakers (reduce echo)** in the lobby, which turns echo
  cancellation on for their own microphone (see [Headphones](#headphones-really)).
  A shared tab or screen's sound is stereo and untouched in Chrome, Edge or another
  Chromium browser, version 141 or newer, on Windows 11 or a Mac; everywhere else
  shared sound is recorded as before: one channel, with echo and noise removal and
  automatic volume
- Host-driven: the host presses Record once and everyone in the room is captured,
  except anyone the host has set as not recorded
- A three-second countdown on everyone's screen before each take, which the host can cancel
- No camera needed: **Use microphone only** in the lobby (inside **Trouble with camera or mic?**
  for guests, under the preview for hosts) joins a person with their microphone alone
- Record alone: a host with nobody else in the room presses **Continue alone** and
  records from the call screen; anyone who joins during the take is recorded from then on
- Record alone as a guest: open the room link with `?solo=1`, press **Start recording** and
  record your own camera and microphone, with the teleprompter, and nobody else present. The
  take is then only in your browser, and the browser can delete it by itself. In Chrome and Edge
  on a computer, press **Save to folder** to keep a copy on it; elsewhere, download it. Then send it
  soon: from the room's ordinary link, open **Safety copies in this browser**, press **Send to
  host** on it and join while the host is there

**During the session**
- Up to **4 recorded participants**, or **8** when everyone recorded, the host too,
  joined with **Microphone only**, plus 2 unrecorded slots shared by **producers**
  (who run the session without appearing in any file) and **Present-only** screens —
  see [Producers and Present only](#producers-and-present-only)
- Host controls in **People**: turn a participant's microphone off for the call (they
  are told, and turn it back on themselves), ask someone to restart their connection
  or to switch microphone or camera (they decide on their own screen), or remove
  someone from the room
- Teleprompter, chapter markers, and a media board (**Sounds**) for stingers, ad reads and
  looping music beds, side by side in the call's **Show** tab with a volume for each person
- A typed note on a chapter marker: press **N** during a take, or **Add note** after a
  marker, type a few words and press Enter, and the note is that marker's line in `chapters.txt`
- Keyboard shortcuts: **A** microphone, **V** camera, **C** chat, **T** teleprompter,
  **M** marker, **N** marker with a note, and for the host **Alt+R** to record and
  **Alt+S** to end and save; **Keyboard shortcuts** in the call's **More** menu lists them, and a
  switch in that list or a switch in the lobby turns the single keys off for people who use
  speech input
- A rundown for the host: list the show's segments, step through them during a take,
  and each one becomes a chapter marker with its name
  (give a segment a planned length and its clock shows when it runs over)
- Three ready sounds on the media board (a chime, a rimshot and a soft looping bed),
  made in your browser: nothing to bring and nothing downloaded
- Multiple takes in one session, without a second folder prompt
- Take a break with **End & save**: the take so far is saved and closed, nothing is recorded
  during the break, and **Record another take** records the next part in the same folder
- A **check link** for each room (**Copy check link** under **More ways to join** in the host's
  lobby): a guest tests camera, microphone and connection days ahead, on the green room's own
  checks, without joining; the page answers in one sentence whether the setup works or what to
  check, copies a one-sentence summary for the host with no device names, room slug, or display
  name, and shows no join form or consent block
- Green room: mic level, codec, free disk and TURN reachability checked before joining
- **Test mic** in the green room (inside **Trouble with camera or mic?** for guests): five seconds of your own microphone, played
  back to you and then deleted
- A framing guide in the lobby: a rule-of-thirds grid over your preview, on your own
  screen only and never in a recording (computers)
- **Room options** in the host's lobby makes a calendar file (.ics), a Google Calendar entry,
  or an Outlook entry for the session, with the room link and a short checklist for the guest
  (pressing Google or Outlook sends the room link and the times to that company)
- A host can choose the room's link on the home page (`/r/my-show/`). New guests wait
  until the host lets them in, and the link lasts while it is used at least once every
  30 days.
- Chat that goes directly between the browsers in the call, with a pop-up for each new
  message while the panel is closed, presence, and screen share; a photo or a video file
  can be presented too (phones present those or the rear camera), and so can a deck of
  slides, a set of pictures or one PDF, turned with Previous and Next or the arrow keys,
  and several people can present at once
- **Send a file to the host** from chat (a headshot, a bio, slides): the host is asked
  first, and a file it accepts goes peer-to-peer into the recording folder
- Private messages: with three or more in the call, a chat message can go to one
  person instead of everyone, and is left out of the take's chat file
- **Send my recording later**, in a guest's **More** menu, for a weak connection: the take
  stays on the guest's device while it records and is offered to the host when it ends
- Switch camera or mic mid-take without breaking the files (Chromium; on Safari and
  iPhone, switch between takes)
- Choose the speaker or headphones the call plays through, in the lobby, from the arrow
  beside the mic button or, for a guest on a phone, from **More**; remembered per browser
- A sound when a recording problem appears during a take, and a system
  notification when the tab is in the background
- A note in the call when your own microphone has sent no sound for 10 seconds
  (unplugged, muted on the device, wrong input) or keeps clipping
- **Volume**, in the **More** menu: see how loud each person arrives and turn one down for
  your own ears; what the others hear and what is recorded do not change
- **Raise hand**, in the **More** menu: one click puts a mark on your tile for everyone, so
  a panel can take turns without talking over the recording
- **A title under your name**: type it in the lobby and it shows as a second line on your
  name tag, on your tile and on everyone's screen
- **A colour and a logo for the show**: the host picks a colour in the lobby and every
  name tag in the call carries a bar in it; the host can also add a logo, which sits in
  the top left corner of the call for everyone and is not drawn into any recording
- Quick reactions (thumbs up, clap, laugh, heart) under **Raise hand** in the same menu:
  the picture shows on your tile for a few seconds, silently, for everyone (a phone held
  upright shows them and has none to send)
- Screen kept awake during a take, REC badge when the tab is hidden, and
  warnings if the tab was in the background or the battery is low
- A notice during a take when this device is struggling to keep up, with a low-power
  mode that sends the others a smaller live picture and leaves the recording alone
- **Stop incoming video** on a weak connection: the others stop sending you their
  cameras and shared screens, you still hear everyone, and your recording goes on
- **Pop out** one person into a small window that stays on top of everything else and
  put it just under your webcam, so looking at them is looking at the lens (computers)
- **Camera settings** in the call's camera menu: exposure and colour temperature for the
  camera you are on. It lists only what your camera offers the browser (zoom, pan and tilt
  only where the browser lists them without a further permission), and the change is in the
  call and in your recording. **Background blur** is there too, where your computer offers it
  to the browser (Linux has none), and it is in your recording as well. In the lobby, the
  host has it on the gear on the preview; guests and the check page have it in the closed
  **Trouble with camera or mic?** row
- During a take a red border around the stage, the size of each person's recording on their
  tile on the host's page, and one line that says whose recording is not arriving. The host
  presses that line for the **Tracks** tab: every camera, studio audio and screen file with its
  size, whether it is arriving, and the folder it goes to. A guest reads whether their own
  recording is reaching the host, with the list of their own files behind the line

**Afterwards**
- One line that says whether everything was saved, and beside the stage which file needs
  attention, whose it is and what to ask that person, with one-click **Record another take**
- `sync.json` with the start-time offset between tracks, the size of every file and a
  verdict on whether it is complete, and ready-to-run `ffmpeg` commands for remuxing,
  for pairing each video with its WAV master and for aligned copies that start at
  00:00, saved in the folder; when people gave a title, each recorded person's
  name and title with their files, ready for lower thirds
- Smaller audio masters when you want them: an `ffmpeg` command per WAV that writes a
  lossless FLAC copy beside it, and one that checks the copy before you delete the WAV
- One `ffmpeg` command that mixes a take with two or more people into a single video:
  the cameras in a grid and everyone's audio mixed. It re-encodes, so it is slow, and
  openMeet renders nothing itself. A take where nobody has a camera gets a command that
  mixes everyone's audio into one WAV instead
- `chapters.txt` if anyone dropped markers

**Optional**
- A sponsor strip on the landing page, backed by your own Polar account. Off unless
  you configure it — see [Sponsor strip](#sponsor-strip-optional)

---

## How it works

```
GUEST browser  ──WebRTC (media tracks + recording DataChannels)──▶  HOST browser
  getUserMedia                                                        getUserMedia
  MediaRecorder ──chunks──▶ DataChannel ──▶ ChunkReceiver ──▶ FileWriter ──▶ host disk
       │                                                                  │
       └────────── WebSocket signalling (SDP/ICE/presence) ───────────────┘
                                    │
              Cloudflare Worker (REST) + Durable Object (per-room hub) + D1 (metadata)
```

Chunks carry an absolute byte **offset**, not a sequence number, so the receiver writes
each one straight to its final position. Nothing is reassembled in memory on either
side, and retransmits are idempotent. The browser puts a file in the folder only when it
is closed, so a take cut short by a crash is rebuilt from a copy kept in the browser: see
[If the host's browser crashes](#if-the-hosts-browser-crashes).

| Package | What |
|---|---|
| `apps/worker` | Cloudflare Worker — REST API, `Room` Durable Object (WebSocket hub), D1 |
| `apps/web` | Next.js app — landing, lobby, call UI, recording engine |
| `packages/protocol` | Shared types: WS messages, chunk headers, tuning constants |
| `migrations` | D1 schema |

---

## Get your own instance

```bash
curl -fsSL https://raw.githubusercontent.com/pranshhu/openMeet/main/install.sh | sh
```

One command, start to finish. It clones the repo, installs everything (pnpm too, when
it is missing), opens a browser to log you in to Cloudflare, creates the D1 database,
deploys the Worker, creates the Pages project, builds the web app against your own
Worker URL, deploys it, and offers to store a TURN key. You end up at
`https://<your-project>.pages.dev`.

**All you need is a Cloudflare account** — the free tier covers it — plus `git`,
Node ≥ 22.12 and pnpm. If pnpm is missing, the installer enables it with corepack
when your Node ships corepack; otherwise install it first with `npm i -g pnpm@9`.
wrangler comes in with the dependencies; apart from that pnpm shim, the installer puts nothing
on your PATH.

You'll be asked what to name the project (or pass `--project NAME`) and, at the end,
for a TURN key (press Enter to skip). Safe to re-run — every step reuses whatever it
already created. `OPENMEET_WORKER=<name>` names the Worker if `openmeet-worker` is
already taken in your account. If your Cloudflare login can see more than one
account, name the one to use:

```bash
curl -fsSL https://raw.githubusercontent.com/pranshhu/openMeet/main/install.sh | CLOUDFLARE_ACCOUNT_ID=<account-id> sh
```

### Just want to try it first?

```bash
curl -fsSL https://raw.githubusercontent.com/pranshhu/openMeet/main/install.sh | sh -s -- --local
```

Sets up a checkout in `./openMeet` to run on localhost. No Cloudflare account,
nothing deployed. Then, in two terminals:

```bash
cd openMeet && pnpm --filter @openmeet/worker dev   # API + signalling on :8787
cd openMeet && pnpm --filter @openmeet/web dev      # web app on :3000
```

Open <http://localhost:3000>, click **New Room**, allow camera and mic, then open the
invite link in a second browser profile. Both peers join a live P2P call; the host gets
a **Record** button.

<details>
<summary>Or by hand</summary>

```bash
git clone https://github.com/pranshhu/openMeet.git && cd openMeet
pnpm install
pnpm --filter @openmeet/worker db:migrate:local
```
</details>

---

## Self-hosting

The [installer above](#get-your-own-instance) does all of this for you. This section is
what it's doing, for anyone who'd rather run the steps themselves or is deploying from
CI where the interactive login isn't available.

Everything fits inside Cloudflare's free tier. TURN relay is the only metered resource,
and only calls that can't find a direct path use it at all.

<details>
<summary>The same thing by hand — and what the script is doing</summary>

Run these from a checkout where `pnpm install` has finished.

**0 — Log in**

```bash
pnpm --filter @openmeet/worker exec wrangler login
```

In CI, skip the login: export `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
instead, and wrangler uses them.

**1 — Create the database and apply the schema**

```bash
pnpm --filter @openmeet/worker exec wrangler d1 create openmeet_db
```

Paste the printed `database_id` into `apps/worker/wrangler.toml`, then:

```bash
pnpm --filter @openmeet/worker db:migrate:remote
```

**2 — Create the Pages project and point the Worker at it**

```bash
pnpm --filter @openmeet/worker exec wrangler pages project create <your-pages-project> --production-branch main
pnpm --filter @openmeet/worker exec wrangler pages project list
```

The list shows the project's `*.pages.dev` domain; Cloudflare may add a suffix if
the name is taken. In `apps/worker/wrangler.toml`, set `PAGES_ORIGIN` to that exact
origin (`https://<domain>`). CORS is strict single-origin — scheme and host must match
exactly, or every browser request is blocked.

**3 — Deploy the Worker**

```bash
pnpm --filter @openmeet/worker run deploy
```

The Worker is deployed under the `name` on the first line of `apps/worker/wrangler.toml`
(`openmeet-worker`). If your account already has a Worker with that name, change it first
(step 4's `NEXT_PUBLIC_API_BASE` then uses the new name), or this deploy replaces that Worker.

**4 — Build and deploy the web app**

`NEXT_PUBLIC_API_BASE` is **inlined into the bundle at build time**, so it goes on the
build command, not on the host:

```bash
NEXT_PUBLIC_API_BASE=https://<your-worker>.workers.dev pnpm --filter @openmeet/web build
pnpm --filter @openmeet/worker exec wrangler pages deploy ../web/out --project-name <your-pages-project> --branch main
```

Get this wrong and every symptom is silent — the deploy succeeds, every asset serves
200, the page renders, and the only evidence is `ERR_CONNECTION_REFUSED` in a browser
console. The build refuses to run without the variable, so that mistake can't ship.

wrangler runs from `apps/worker`, hence `../web/out`. `--branch main` makes it the
production deployment rather than a preview.

</details>

Either way, `apps/worker/wrangler.toml` ends up holding your own database id and
origin. Keep them out of commits, especially on a public fork:
`git update-index --skip-worktree apps/worker/wrangler.toml`. If a later `git pull` refuses
because upstream changed that file, run `git update-index --no-skip-worktree
apps/worker/wrangler.toml`, stash your edit, pull, then reapply it and skip it again.

### TURN — optional, but the difference between "connects" and "doesn't"

The installer asks for it as its last step but cannot create it: the key is made in the
Cloudflare dashboard (Realtime, TURN) and only you can copy it. Press Enter to skip, and
add it later with the commands below. Without TURN, two people behind symmetric NATs
cannot connect at all. Either let Cloudflare mint credentials:

```bash
pnpm --filter @openmeet/worker exec wrangler secret put TURN_APP_ID      # the TURN key's Token ID
pnpm --filter @openmeet/worker exec wrangler secret put TURN_API_TOKEN   # the TURN key's API token
```

…or bring your own, which removes the last metered dependency — see
[Self-hosted TURN](#self-hosted-turn) below.

### Sponsor strip (optional)

Off by default. Until it's configured, the landing page is the plain one: the
headline, **New Room**, and a link to the source. Nothing is fetched from Polar.

Turned on, the landing page gets one quiet row under the page: the logo or name of
every sponsor you've approved, all the same size, the highest total first, each linked
to their site if they gave one, then a "Sponsor openMeet" link to your checkout. It
runs on **your own** [Polar](https://polar.sh) account, so the money goes to you.

To turn it on:

1. **In Polar**, create a product for sponsorships and a checkout link for it. Give
   the checkout custom fields with these exact keys: `sponsor_name` (required — a
   sponsor without one never shows), `sponsor_website` and `sponsor_logo_url` (both
   `https://` only; anything else is dropped). Optionally set the checkout's success
   URL to `https://<your-site>/?sponsored=1`, which shows the sponsor a thank-you note.
2. **In `apps/worker/wrangler.toml` `[vars]`**, set `POLAR_PRODUCT_ID` to the
   product's id and `SPONSOR_CHECKOUT_URL` to the checkout link. Neither is a secret.
3. **Create a read-only Polar access token** with only the `orders:read` and
   `customers:read` scopes, and store it as a Worker secret, never in a file:

   ```bash
   pnpm --filter @openmeet/worker exec wrangler secret put POLAR_ACCESS_TOKEN   # paste the token at the prompt
   ```
4. **Redeploy the Worker:** `pnpm --filter @openmeet/worker run deploy`.

The strip stays off until all three values are set. After that:

- **Nobody appears until you approve them.** In Polar, set `sponsor_approved` to
  `true` in the customer's metadata.
- **A sponsor needs at least $25 in total**, across their paid orders for the
  product, net of refunds.
- **Changes can take up to about 20 minutes to show** — the Worker caches the list for
  10 minutes, and a returning visitor's browser can keep its copy another 10.
- **The Worker never passes on emails or amounts** — only each sponsor's name,
  links and the order (highest total first).
- To test against Polar's sandbox, set `POLAR_API_BASE = "https://sandbox-api.polar.sh"`
  in `[vars]` and use a sandbox token.
- **The strip's words**, with "Sponsor openMeet", are in
  `apps/web/components/SponsorStrip.tsx`; change them there to collect under your own name.

**Privacy:** with the strip on, every visitor's browser loads each sponsor's logo
straight from the URL the sponsor gave (with no referrer), so that host sees the
visitor's IP address. Look at a sponsor's logo URL before you approve them.

### Error reporting and analytics (optional)

Off by default: a build sends nothing to anyone unless you set a variable for it. Like
`NEXT_PUBLIC_API_BASE`, each is inlined at build time, so it goes on the build command.

| Variable | Turns on |
|---|---|
| `NEXT_PUBLIC_SENTRY_DSN` | Error reports and page-load timings, sent to your own [Sentry](https://sentry.io) project |
| `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN`, with `NEXT_PUBLIC_POSTHOG_HOST` for your region | Page views, sent to your own [PostHog](https://posthog.com) project |

Both report on the web app only. Neither is given audio, video, chat or files, and
recordings still go nowhere but the host's disk. Before anything leaves the browser the
room link becomes `/r/[slug]` and the query string is dropped, so a report cannot be used
to join a room and carries no name from a view link. A page address that does not exist
reports nothing. The reporting code is downloaded only on a site built with a key, and an
error or a call to the server's API in the first moments of a page, before that code has
loaded, is not reported. Sentry
is told to keep no IP address or user identity, and the labels it uses to describe a clicked element (`aria-label`,
`title`, `name`, `alt`) are blanked, since they can hold a guest's name. PostHog runs
with click capture, heatmaps, session replay, feature flags, page-leave events and device model
off, and stores nothing in the browser. It counts each day's visitors on its own server with a
daily hash. Switch on "cookieless tracking" in PostHog's project settings first, or PostHog
throws every page view away. PostHog receives the visitor's IP address with each request, uses
it for the daily hash and does not store it. It is not told which page a visitor came from.

For readable Sentry stack traces, also give the build `SENTRY_ORG`, `SENTRY_PROJECT` and
`SENTRY_AUTH_TOKEN`; `pnpm build` then uploads the source maps.

The lobbies (under the recording notice where there is one), the home page footer, and the
404 footer always link to [docs/privacy/data-map.md](docs/privacy/data-map.md) (as `Privacy`
when neither key is set); when either key is on, they also tell visitors what is reported.
Neither asks for consent, so check that this is enough where you run the instance.

### Ready sounds of your own (optional)

The media board offers three ready sounds that are made in the browser. To offer
recordings of your own beside them (a jingle, applause), put each audio file in
`apps/web/public/sounds/`, list it in `apps/web/lib/sound-files.ts` with the license
that lets you hand it out and where it came from, then build and deploy the site as
usual. A file is downloaded only when someone adds its sound to their board. Keep
each file at 1 MiB or less: `pnpm -r test` fails on a larger file, on a file in the
folder that is not listed, and on an entry with no license or source.

---

## Recording notes

### Headphones, really

openMeet captures raw audio: echo cancellation, noise suppression and automatic gain
control are all **off**. That processing is baked irreversibly into the master and is
exactly what a studio recorder exists to avoid. The trade is that anyone listening on
speakers is echoed into the other person's file. Every serious remote-recording tool
makes the same trade.

A shared tab or screen is recorded in stereo and untouched only in Chrome, Edge or
another Chromium browser, version 141 or newer, on Windows 11 or a Mac, where the
browser can leave the call's own sound out of an entire-screen share with system
audio. Everywhere else, shared sound is recorded as before: one channel, with echo
and noise removal and automatic volume, and the voices of the call can still end up
in a shared screen's sound.

Someone on speakers can tick **I’m on speakers (reduce echo)** in the lobby: the
browser then takes the other voices out of that one person's microphone, for the call
and for every recording of it, so their files hold processed audio, not raw. Noise
suppression and gain control stay off. The answer is given before joining and
remembered in that browser; to change it, leave the call and join again.

The host sees a ticked box on that person's name tag in the call: "on speakers, echo
cancelled", or "on speakers" when their browser did not turn echo cancellation on. An
unticked box shows nothing. Nobody else's screen shows the answer.

After a take, the session summary marks that person's camera and audio files with "echo
cancellation on", and `sync.json` lists them under `echoCancellation`. A microphone
switched during the call is opened the same way as the one chosen in the lobby.

### Producers and Present only

A room has 4 recorded seats (8 when every recorded person joined with **Microphone
only**), and a returning host is always let in, as one person too many until somebody
leaves. It also has 2 unrecorded slots, shared by these three:

- **Producer.** Add `?producer=1` to the invite link
  (`https://<your-site>/r/<room>/?producer=1`). A producer joins with no camera or
  mic, sees and hears everyone, and can chat and present. Their camera and voice are never
  recorded, and what they present isn't either; only their name and chat are saved, with the
  take. Their top bar says so while no recording runs, and **People** shows them who is in the
  call. The host finds
  everything about inviting in one card, while alone in the room and behind **Invite** in
  the call's top bar. **Copy invite message** and **Copy link only** always use the plain
  link; **More ways to join** copies this link (**Invite someone to watch**), the
  Present-only link, the microphone-only link, the host view link, the stage view link
  (**Use in OBS**) and the record-alone link.
- **Present only.** On a computer, open **More ways to join** and choose **Present only** in the lobby (or open the
  invite link with `?present=1`) to join just to share that device's screen, with no
  camera or mic. That link asks for a name for the device and then has **Join and share
  screen**. The others see the screen as "Maya’s laptop · Present only". It's for a
  phone-plus-laptop setup: the phone carries your face and voice, the laptop the screen.
  The screen is recorded; it takes no recorded seat. While it shares, that device says whether
  its screen reaches the host and whether it is being recorded, and the host sees **Screen
  recorded** on the picture while the file is being written.
- **View link.** Copy it from **More ways to join** under **Invite** (the host's own view
  and the stage view) or from **Copy view link** in the menu on a guest's row in **People**; or add
  `?view=host` or `?view=guest&name=<name>` to the invite link
  (`https://<your-site>/r/<room>/?view=guest&name=Ana`) yourself. Use it as an OBS browser
  source or on a second screen. The page joins by itself and shows that person's camera
  and sound alone on a black page, with no buttons and no name. It takes an unrecorded
  slot, is never recorded, and is as private as the invite link: anyone who has it can
  watch. `?view=stage` shows everyone's camera and every shared screen in one grid, with
  everyone's sound, and leaves out a guest you set as not recorded.

For a room of 5 to 8, add `?audio=1` to the invite link: the lobby opens on
**Microphone only** (with **Use camera** beside it), so nobody's camera comes back on. The host copies this link from
**More ways to join** under **Invite**. A browser also remembers, per room, that a
person joined with the microphone only, and opens that room's lobby that way again.

### What lands on disk

All in the one folder the host picks, per take:

| File | Contents |
|---|---|
| `host_<id>.mp4` / `guest-<name>_<id>.mp4` | H.264 video + compressed audio |
| `host_<id>.wav` / `guest-<name>_<id>.wav` | Uncompressed 24-bit PCM master — **edit from this** |
| `guest2-<name>_<id>.*`, `guest3-<name>_<id>.*`, and onward | The same pair for the second and later guests, numbered in the order they were first given a file: up to `guest8-<name>_` in a take, and higher numbers after reconnects |
| `host_screen_<id>.mp4` / `guest-<name>_screen_<id>.mp4` | One per screen-share stretch; later stretches get `_2`, `_3`, …, and a later take's end in `_take<n>` (`guest-bob_screen_<id>_2_take2.mp4`) |
| `call<n>_<id>.m4a` | The host's own copy of a recorded guest's live call audio, at call quality: a fallback for a guest track that stops arriving or ends short. It starts once that guest's own camera recording reaches the host, so a guest whose recording never starts gets no copy. One per stretch of a guest's connection, numbered in the order they start; `.webm` where the browser cannot encode MP4 audio |
| `sync_<id>.json` | Start-time offsets, a size and a verdict for every file, and remux commands |
| `backup_<name>_<kind>_<UTC start>.<ext>` | A guest's leftover backup, sent to the host from the lobby; its `.json` beside it says how to align it and that its SHA-256 matched |
| `shared_<name>_<file name>.<ext>` | A file a participant sent the host from chat (a photo, a document, slides, audio or video, 100 MB at most), saved after the host accepted it and its SHA-256 matched; `_2`, `_3` when that name is taken |
| `chapters_<id>.txt` | Chapter markers (when marked) |
| `chat_<id>.txt` | Chat log from the take window (when messages sent); leaves out private messages and the messages of anyone set as not recorded |

`<id>` is new for every take, and files from the second take on also
end in `_take<n>` (`host_<id>_take2.mp4`, `host_screen_<id>_take2.mp4`, `sync_<id>_take2.json`). `sync.json` names whose screen each
screen file is. Every person's camera file and WAV carry that person's name after the role, cut down
to letters, digits and hyphens: `host-ana-maría_<id>.mp4`, `guest-bob_<id>.wav`; the host's screen
files carry it too (`host-ana-maría_screen_<id>.mp4`), and a guest's screen file carries the name of whoever
shared it (`guest-bob_screen_<id>.mp4`). A name with no letter or digit in it leaves
the bare role. The MP4's audio track is the convenience copy; the WAV is the master.

For a break, end the take with **End & save** and start the next one with **Record another
take**: a session with a break is one take per part. Each part's sync file (`sync_<id>.json`, then `sync_<id>_take<n>.json`)
holds its start on the host's clock (`timeline.hostStartUnixMs`), which places the parts
on one timeline with the real breaks between them.
A person who joined with **Microphone only** has the same two files under the same
names. Their `.mp4` holds the compressed audio and no picture; the WAV is the master,
as for everyone.

Codec is probed at runtime, never assumed. H.264 + AAC where available; on Linux there
is no AAC encoder in any Chrome build, so H.264 + Opus is used instead. Both are MP4,
recorded as `avc3` (in-band parameter sets, so a resolution change mid-recording — a
shared window resized, a camera switching mode — doesn't corrupt the file) and re-tagged
to `avc1` by the remux commands below, which is what editors expect.

---

## Recording and consent

The host starts recording for everyone. From the arrow beside Record the host can
set a guest as not recorded before a take: that guest stays in the call, and their
camera, microphone, screen and chat messages are left out of every take until the
host changes it or everyone has left the room with no take running. Their browser
records nothing and the host saves no file from them, from the next take on,
though a backup of an earlier take that they send back, and a file they send from
chat, are still offered to the host. The choice also stays when everybody loses
the connection during a take. If the host never ends that take, the choice ends
when the room expires, 30 days after the last join. It is still forgotten when
everybody's connection drops between two takes, or when the host started a take
while their own connection was down and everybody else dropped before it was back.
Everyone in the call is told who is not recorded. A recorded participant who listens on speakers,
or who shares a screen with its sound or with the call window on it, can still
pick up that guest's voice or picture. Participants see a pre-join disclosure, a
three-second countdown before each take, and an on-screen notice and REC pill. Someone
who joins while a take is already running, for example after the host started recording
alone, gets the notice and the REC pill as they join and no countdown, and is recorded
from that moment.
Files (including in-call chat) land only on the host's disk, plus a backup in each
participant's own browser storage and a crash copy of each take's guest recordings in
the host's browser storage. openMeet removes that crash copy after the host ends the
take, unless saving failed or, when the take was resumed, the folder did not take back
all of a guest's recording (see [If the host's browser crashes](#if-the-hosts-browser-crashes)).
Nothing is uploaded. During a take the host also records each recorded guest's live call audio
into the host's folder, a copy that starts only after that guest's browser has begun
its own recording. **The host is responsible for getting consent where the law requires
it** (all-party-consent jurisdictions, GDPR).

The host can turn a participant's microphone off from **People** in the call. That
person is told at once and turns it back on with their own microphone button. While
it is off their recording has no sound from the microphone, exactly as when they turn
it off themselves; nobody can turn another person's microphone on. The host can also
ask a participant to restart their connection, or to switch microphone or camera, and
that person decides on their own screen. For a device the participant picks it from
their own list; the host is not shown the participant's devices.

The host can also remove a participant from **People**. That person is told the host
removed them. What reached the host before the removal stays in the host's folder and
ends there; the rest is in that person's own browser backup, if the browser could store
it and has not cleared it. If they chose **Send my recording later**, their camera and
sound files stay empty on the host (or end where the switch was turned on, after
anything already on its way), a shared screen held back from its start leaves no file,
and the whole take is in that backup. The host still has its copy of their live call
audio up to the removal. If a take was running, their browser can keep recording into
that backup until they press **Stop and save**; their page then offers any camera and
sound as a download. What that browser could store is also listed there, in the lobby of
any ordinary room link.

The host can also open **Room access** in **People** and choose **Nobody new**. Nobody new
can join until the host makes another choice; the people already in the call can reconnect.
The lock ends with the session, and it does not remove anyone who is already in the call.

Each take's `sync_<id>.json` holds a record of who was told (`recordingNotice`): when the
host's browser announced the take, everyone the room listed then or who joined while it
ran, and for each of them the moment their own recording channel reached the host. A
participant's page opens that channel only after it was told that a take is running,
which is also what puts the notice on its screen, so that moment shows the page was
told. A producer, a Present-only device that is not presenting, a guest set as not
recorded and a browser that cannot record open no such channel: for them the record
shows only that they were listed, and a guest set as not recorded is listed without a
name. It does not show that anyone read the notice, and nothing more is kept on the
server.
After an interruption the record starts again when the take is resumed, and names the
guests whose recordings had reached the host before it; a take saved from the crash
copy lists those guests only, without times.

---

## After the session

`sync_<id>.json`, `chapters_<id>.txt` and `chat_<id>.txt` are saved in the recording
folder next to the recordings. When the folder did not take them, the **Take** panel beside the
stage says so and has the links (**Download sync.json**, **Download chapters**, saved as
`openmeet-<room>-take<n>-sync.json` and `…-chapters.txt`). If the host leaves the call,
the screen that follows offers them too.

1. **Remux:** Run the `+faststart` remux commands in `sync.json` (`seekability`) so clips are seekable:
   `ffmpeg -i "<file>.mp4" -c copy -tag:v avc1 -movflags +faststart "<file>_seekable.mp4"`
2. **Timeline:** Import everything and offset each guest clip by its `offsetMs` in `timeline.guests` (`timeline.guestMinusHostMs` in a two-person session); screen segments carry their own offset in `timeline.screenSegments`. For a take whose host reloaded, `hostParts` lists the host's own files, each with its offset from the start. If an offset is null, align by waveform.
   Or run the aligned-copy commands first (`aligned` in `sync.json`, also under
   **Commands for ffmpeg** in the **Take** panel): each writes an `_aligned` copy that starts at the host's
   start, so the copies and the host's files all go at 00:00. WAV copies get real silence;
   MP4 copies are not re-encoded (the delay is stored in the file), and an editor that
   ignores it still needs the offset. Call-audio copies are listed under
   `callCopies.files`, each with its own `offsetMs`; they were recorded on the host, so
   no clock sync applies.
   Or run the one program command (`program` in `sync.json`, the last row under Editor
   commands, for a take with two or more people): it writes a single `_program.mp4` with
   every camera in a grid and everyone's audio mixed, each file placed by its offset. It
   re-encodes, so it is slow. It leaves out screen recordings, call-audio copies and a
   person whose start is unknown; `program.leftOut` lists each file it does not read. A
   take where nobody has a camera gets a `_program.wav` with everyone's audio mixed
   instead.
   `clock` in `sync.json` says, for each guest, when the estimate behind its offset was
   taken and the round trip of the exchange it came from; the offset can be wrong by up to
   half of that plus 2 ms.
   When a take ends normally each guest's browser takes a second estimate, and `clock`
   then also gives an end offset, how far the two computers' clocks moved in between
   (`movedMs` over `spanMs`) and how far off that figure can be (`errorMs`). It compares
   the computers' clocks only: it is not a measurement of how the audio or video inside
   the files keeps time.
   A computer clock that is set between a guest's two estimates does not move the offset
   of that guest's camera file and WAV: `clock` shows a `movedMs` of about that size, or
   no `end` for that guest. A guest whose browser saw its own clock set back before its
   first estimate has no offset. Any other change of a clock after its recording started
   and before that guest's first estimate puts the offset off by up to that amount and
   nothing shows it, so align by waveform a clip that sits wrong by a second or more.
3. **Backups:** A participant's own backup copy comes from a separate recorder and the offset does not apply to it.
   Leftover backups are listed in the lobby, with Download and Delete: under **Backups on this device** for a host,
   and behind **Safety copies in this browser** for a guest. There each one reads **Delivered** when the host's page
   confirmed all of it, and **Not confirmed** otherwise, and **Delete delivered copies** clears the first kind.
   A copy of a take that this browser recorded as the host and saved well reads neither, and cannot be sent.
   A guest who reopens the room link in the same browser reads **Part of your last recording may not have reached
   the host** when the newest such take is not confirmed. **Send it to the host when I join** is already ticked, so
   the guest only has to join while the host is in the room; the host presses
   **Save to <folder>** in the in-call notice, and the file lands in the recording folder as
   `backup_<name>_<camera|audio|screen>_<UTC start>.<ext>` (`_2`, `_3` when that name is taken; a take a guest
   recorded alone is `solo_<name>_<camera|audio>_<UTC start>.<ext>`), with a `.json`
   beside it once its SHA-256 matched. The offsets in `sync_<id>.json` do not apply to it — its own `.json` says how
   to align it. A returned backup with no `.json` beside it did not finish. A guest's backup is not
   safe for good: the guest downloads it, or sends it to the host, soon after the take. The host's own
   backup of a take that was saved without trouble is listed for seven days after the take began, and the first
   lobby opened in that browser after that deletes it. After trouble in the take or a crash it stays until the
   host deletes it. The browser can delete either sooner. Check the files in the folder soon after the take.
   When part of a guest's take did not reach the host while it recorded, that guest's page offers its backup
   by itself as soon as the host ends the take: the host gets the same **Save to <folder>** question, with no rejoin.
   A take a guest recorded alone from the `?solo=1` link is listed and sent the same way, and its `.json` says
   `"recordedAlone": true`. It is never ticked by itself. The `?solo=1` page lists the takes kept in that browser too, under
   **Backups on this device**, with Download and Delete. A take just recorded there also has **Save to folder**, for the
   guest's own copy: `openmeet-solo-<room>-take<n>_<UTC start>.mp4` and `.wav`.
4. **Constant frame rate (only if needed):** The files can have a variable frame rate. `sync.json` (`frameRate`) lists the rate cameras are asked for by default and, where known, the rate each one reported, with two commands per video file: `measure` shows how much the frame intervals vary, and `conform` re-encodes the file to a constant rate. Conforming is not lossless and is slow; run it only if an editor drifts or refuses a file.
5. **Smaller audio masters (optional):** openMeet records WAV. `sync.json` (`flac`) and
   **Commands for ffmpeg** in the **Take** panel give two commands for each WAV master. The first
   writes a FLAC beside it, the same samples in a file that is usually smaller:
   `ffmpeg -i "<file>.wav" -c:a flac "<file>.flac"`
   The second decodes both files and prints two `MD5=` lines:
   `ffmpeg -v error -i "<file>.wav" -i "<file>.flac" -map 0:a -c:a pcm_s24le -f md5 - -map 1:a -c:a pcm_s24le -f md5 -`
   Delete a WAV only when its two lines are the same; when they differ, or ffmpeg prints
   an error, keep it and encode again. Run the pairing and aligned-copy commands first:
   they read the WAV. Both commands work on any WAV openMeet wrote, mono or stereo, a
   WAV backup you downloaded included. A master past 4 GiB is an RF64 file, which
   ffmpeg reads in full.
   A returned WAV backup's own `.json` holds the two commands for that file, under `flac`.

### If the host's browser crashes

Chrome keeps File System Access writes in a temporary file until the file is closed, so
after a crash the host's files are missing or empty. The lobby then lists the take under
**Your last recording wasn’t saved**: **Save to folder** rebuilds the guests' files from this browser's
crash copy, copies in the host's own camera file and WAV master from its backups, and
writes `sync_<id>.json` and the chapters beside them. If a file cannot be written in full
(a full disk, a folder that lost permission), the lobby names it. After **Save to
folder**, openMeet removes the browser's copy only once everything it holds is in the
folder. Until then you can try again. The last few seconds before
the crash may be missing (up to about eight when it comes in the first seconds of a
take), and a guest's own backup still holds the rest — the participant
copies are listed in the guest's lobby, in **Safety copies in this browser**, with
**Download**, or **Send to host** to return one while the host is in the room. If the guests are still in the call, the host does not
have to save at all: **Resume recording** in the in-call notice continues the same take
under its own id, and the guests' files carry on from where they stopped. What the folder
already held of each file is kept, the chapter markers from before the reload stay, and
screen recordings from before it are put back and listed. Each guest's file is still checked
against what that guest sent when the crash copy kept the checksum state for it; otherwise
it reads "not verified" and says why, and a file with a known hole reads "Incomplete". A
screen share that was already running when the host reloaded is recorded again only once
that person stops sharing and shares again; the host is told whose it is. The host's own
camera and WAV master become a second file after a resume, `host-<name>_<id>_resumed.mp4` and
`host-<name>_<id>_resumed.wav` (`_resumed_2` after a second one, and so on); the part before the crash is copied into the folder from the take's
backup in the background and listed in the summary once it is there; it comes from the host's
own backup, so its camera file can end a few seconds before the reload. If the host presses
**Save what was recorded** instead, the guests' recording stops and each is pointed to the
backup their own browser kept; after a save or a delete from the lobby that happens when the
host next joins the room. **Record** is off until the host has chosen one of the two. When saving stops
part-way at **End & save** itself, because the disk is full or the folder is gone, the call offers
**Save what was recorded** at once, into any folder; **Leave it for later** turns **Record** on again and
keeps the take for the lobby. While a take
runs, the guests' bytes are also kept in this browser every few seconds, so the copy is a
few seconds behind, usually three to four and up to about eight at the very start of a
take; a take that cannot keep that copy, or loses it part-way, says so on screen until the
take ends and records as usual. A take whose copy stopped part-way is not offered in the call after
a reload; the lobby still lists what the copy holds. After the host ends the take,
openMeet removes the copy. If the browser refuses, openMeet tries again for up to 20 s
while the page is open, and then each time a lobby is opened in that browser; until it
works, the room's lobby lists the copy with **Delete** only. When saving failed, or when
the folder did not take back all of a guest's recording at a resume, the copy stays, and
the room's lobby lists it with **Save to folder** and **Delete**.

An unsaved recording holds the guests' camera, microphone and screen recordings, their
names and the chapter markers, in this browser on the host's computer. It is not on
the server. Save it soon: the browser can delete it by itself. It can also be deleted in the
lobby of the room it was recorded in, or by clearing the site's data.

A take recorded with nobody else in the room has no guest files to rebuild, so after a
crash it is not listed under **Your last recording wasn’t saved**. Look for the host's own camera file and
WAV master in the lobby, under **Backups on this device**, and download them soon: the
browser can delete them.

---

## Self-hosted TURN

TURN relay is the one metered resource: 1,000 GB/month free from Cloudflare, then
$0.05/GB. A fully-relayed recording burns roughly 5–7 GB/hour, because the recording
DataChannel shares the PeerConnection — so the chunks relay too.

To depend on Cloudflare for nothing in the media path, point the Worker at your own
[coturn](https://github.com/coturn/coturn):

```bash
pnpm --filter @openmeet/worker exec wrangler secret put TURN_URLS        # turn:turn.example.org:3478,turns:turn.example.org:5349
pnpm --filter @openmeet/worker exec wrangler secret put TURN_USERNAME
pnpm --filter @openmeet/worker exec wrangler secret put TURN_CREDENTIAL
```

These take precedence over the Cloudflare mint. `TURN_URLS` is comma-separated;
username and credential may be omitted for a STUN-only list.

<details>
<summary>Minimal <code>turnserver.conf</code></summary>

```
listening-port=3478
tls-listening-port=5349
realm=turn.example.org
lt-cred-mech
user=openmeet:CHANGE_ME
cert=/etc/letsencrypt/live/turn.example.org/fullchain.pem
pkey=/etc/letsencrypt/live/turn.example.org/privkey.pem
min-port=49160
max-port=49200
no-multicast-peers
```

Open 3478/udp+tcp, 5349/tcp and the 49160–49200/udp relay range. TLS on 5349 matters —
it gets through firewalls that block UDP entirely.
</details>

**The trade:** self-hosted TURN means running a server with real bandwidth, which is
the cost Cloudflare was absorbing. Recording bytes still never touch it as *storage* —
a relay forwards, it doesn't keep.

---

## Status and limitations

Working and verified end-to-end with a real two-browser recording (see
`apps/web/e2e/two-browser-recording.mjs`): the call, host-driven recording, per-person
MP4 and WAV files, chunk transport with a matching SHA-256 on both sides, and clock
sync between tracks. Screen-share recording, three- and four-person calls with
producers, and a guest's recording resuming after a full reconnect have also been
exercised end-to-end in real Chrome.

Known gaps, listed below:

- **Some screen shares still end their file early.** A share that is being recorded
  continues in the same file when its connection drops and comes back. One stopped while the
  connection is down, one on a page that reloads, one that is being sent later, and one
  whose file the host no longer holds end the file there; the session summary marks it
  incomplete and the sharer's screen backup holds all of it.
- **Taking the call over in a second tab during a take ends the first tab's files.**
  A second tab in the host's browser asks before it joins while a recording is running.
  If you join there anyway, the first tab's files end at the takeover (it shows "Press
  End & save to keep this recording"), and the rest of each guest's part exists only in
  that guest's in-browser backup. The new tab records only from its own new take.
- **A pad played with your microphone off isn't recorded in a take that was already
  running when you first chose Sounds.** It is heard in the call and drops its
  chapter marker, and a looping pad drops out of that take's MP4 for as long as the
  microphone is off; turn the microphone on to record it, or play it in the next take,
  where it is recorded either way. In that one take pads are also recorded in mono
  unless you chose Stereo, and on Safari or an iPhone they are recorded only from the
  next take. The WAV master is mic-only by design.
- **Clock sync needs one answer from the host while the guest is recording.** A guest's
  browser keeps asking until it gets one. If none comes before that guest's recording
  ends (the host never recorded meanwhile, or the link is too slow for an answer within
  1.5 s), `sync.json` has no offset for that guest and says to align the tracks by
  waveform.
  The same goes for a guest whose browser saw its computer's clock set back between a
  question and its answer, before it had a first estimate: that browser asks no more
  for that recording.
- Anyone with a room's invite link can mint short-lived TURN credentials
  (rate-limited to about 20 per minute per IP, per Cloudflare location) — the invite link is the only
  credential, so share it only with participants.
- **Removing a participant keeps out that tab, not that person.** The room refuses the
  removed tab until everyone has left, but the invite link is the only credential for joining
  (unless the host has set a passcode or turned the waiting room on): a new tab or another
  browser joins again.
  The host can lock the room against new joins, which keeps out a new tab for as long as it is
  locked; the lock ends with the session, and a tab that was in the call can still reconnect.
  With the waiting room on, a new tab waits until the host lets it in or refuses it.
  With a passcode set, a new tab is asked for it before it joins; the Room keeps only a digest
  of it, limits the tries, and the passcode does not gate the TURN credentials a link mints.

See [SECURITY.md](SECURITY.md) for the trust model and how to report a vulnerability.

---

## Tests

```bash
pnpm -r typecheck
pnpm -r test
```

CI runs both plus a build on every pull request. Note that **a green check does not
mean the call works** — `getUserMedia` and `RTCPeerConnection` can't run headless, so
the media paths are covered only by the two-browser test, which needs real Chrome.
To run it from the repo root (Playwright is not a workspace dependency, so this
installs it into `apps/web/e2e` without touching any `package.json`):

```bash
npm i --prefix apps/web/e2e --no-save playwright
apps/web/e2e/node_modules/.bin/playwright install chrome   # skip if Google Chrome is installed
pnpm --filter @openmeet/worker db:migrate:local
pnpm --filter @openmeet/worker dev   # terminal 2
pnpm --filter @openmeet/web dev      # terminal 3
node apps/web/e2e/two-browser-recording.mjs
```

It exits non-zero on failure and leaves the recordings in `apps/web/e2e/recordings/`.
[MANUAL-TESTING.md](MANUAL-TESTING.md) covers what it doesn't.

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the checks to run, and the
repo-specific traps worth knowing before your first change.

## License

[MIT](LICENSE)
