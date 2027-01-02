# Self-hosting

[README](../README.md) · [Guide](GUIDE.md) · [Recordings](RECORDINGS.md) · **Self-hosting**

Only the person who sets openMeet up needs this page. Guests open the room link in their browser, with
no account and nothing to install.

## Install with one command

```bash
curl -fsSL https://raw.githubusercontent.com/pranshhu/openMeet/main/install.sh | sh
```

One command, start to finish. It checks for `git` and Node, clones the repo, installs everything (pnpm too, when
it is missing), opens a browser to log you in to Cloudflare, creates the D1 database,
deploys the Worker, creates the Pages project, builds the web app against your own
Worker URL, deploys it, and offers to store a TURN key. You end up at
`https://<your-project>.pages.dev`.

**All you need is a Cloudflare account** — the free tier covers it — plus `git`,
Node ≥ 22.12 and a terminal: the login and the installer's two questions need one. On Windows, run it in
Git Bash, which comes with Git for Windows. If pnpm is missing, the installer enables it with corepack
when your Node ships corepack; otherwise it installs pnpm with `npm i -g pnpm@9`.
wrangler comes in with the dependencies; apart from pnpm, the installer puts nothing
on your PATH.

You'll be asked what to name the project (or pass `--project NAME`) and, at the end,
for a TURN key (press Enter to skip). Safe to re-run — every step reuses whatever it
already created. `OPENMEET_WORKER=<name>` names the Worker if `openmeet-worker` is
already taken in your account. If your Cloudflare login can see more than one
account, name the one to use:

```bash
curl -fsSL https://raw.githubusercontent.com/pranshhu/openMeet/main/install.sh | CLOUDFLARE_ACCOUNT_ID=<account-id> sh
```

## Try it on your own computer first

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

## Install by hand

The [installer](#install-with-one-command) does all of this for you. This section is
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
`git update-index --skip-worktree apps/worker/wrangler.toml`.

## Update your instance

Choose a time when nobody is in a call. Go into the `openMeet` folder that the installer made, or
into your own checkout, and run:

```bash
git update-index --no-skip-worktree apps/worker/wrangler.toml   # only matters if you hid that file from git
git stash    # sets your own values aside; the installer writes them again
git pull
sh install.sh --project <your-project>
```

`<your-project>` is the name you gave the project, or `openmeet` if you pressed Enter at that
question. It can differ from your address, because Cloudflare adds a few characters when a name is
taken (`openmeet-2ab.pages.dev`). To see it, run
`pnpm --filter @openmeet/worker exec wrangler pages project list`. **A wrong name makes a second site,
and your old one stops working.**

With the right name, your rooms, their links and your TURN key stay. To check the update, open the
address the installer prints after "API" with `/api/health` added: it shows the new version. Ask
people to reload openMeet tabs that were open.

- **You changed anything else?** For example, you turned the server's logs off in `wrangler.toml`, or
  added your own sounds. `git stash` sets that aside too, and the installer doesn't put it back.
  After `git pull`, `git stash show -p` lists your changes; make them again before you run the installer.
- **You named the Worker or the database yourself?** Put the same `OPENMEET_WORKER=<name>` or
  `OPENMEET_DB=<name>` in front of `sh install.sh`. Without it you get a second, empty one.
- **Your Cloudflare login can see more than one account?** Put `CLOUDFLARE_ACCOUNT_ID=<account-id>` in
  front as well.
- **Your site has its own domain?** The installer writes the `pages.dev` address, so your domain stops
  working until you put it back: set `PAGES_ORIGIN = "https://<your-domain>"` in
  `apps/worker/wrangler.toml`, with no slash at the end, then run
  `pnpm --filter @openmeet/worker run deploy`.
- **You run your own TURN server?** The installer still asks for a Cloudflare TURN key. Press Enter;
  your own settings stay.
- The one-line `curl` command doesn't update: it uses the copy you already have.
- **From 0.1.0:** you need Node 22.12 or newer. That version stored display names and browser
  descriptions, and they stay in your database until you empty them; the
  [data map](privacy/data-map.md#kept-by-this-sites-server) has the statement.

## TURN: optional, but the difference between "connects" and "doesn't"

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

### Self-hosted TURN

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

## Ready sounds of your own (optional)

The media board offers three ready sounds that are made in the browser. To offer
recordings of your own beside them (a jingle, applause), put each audio file in
`apps/web/public/sounds/`, list it in `apps/web/lib/sound-files.ts` with the license
that lets you hand it out and where it came from, then build and deploy the site as
usual. A file is downloaded only when someone adds its sound to their board. Keep
each file at 1 MiB or less: `pnpm -r test` fails on a larger file, on a file in the
folder that is not listed, and on an entry with no license or source.

## What the AGPL asks of you

In short; the [full text](../LICENSE) is what counts:

- You may use, host, change and sell openMeet.
- If you give someone a copy, you must also give them its source code under the AGPL. A site that
  runs openMeet gives every visitor a copy of the web app, so keep the **Source** links on the home
  page and in the lobbies.
- If you change openMeet and let others use it over a network, you must offer all of them the source
  code of your version, your own staff and guests included. Point the **Source** links at your code:
  `REPO` in `apps/web/components/PrivacyLink.tsx`.
- What you record is yours. The license covers the program, not your recordings.

If the AGPL's rules don't suit you, there is a paid [commercial license](../COMMERCIAL.md). Neither
license lets you use the openMeet name or logo for your own product.
