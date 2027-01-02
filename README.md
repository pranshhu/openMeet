<h1 align="center">openMeet</h1>

<p align="center">
  <b>Studio-quality remote recording that never uploads your footage.</b>
</p>

<p align="center">
  <a href="https://github.com/pranshhu/openMeet/actions/workflows/ci.yml"><img src="https://github.com/pranshhu/openMeet/actions/workflows/ci.yml/badge.svg?branch=main" alt="Checks on main" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License: AGPL-3.0" /></a>
</p>

<p align="center">
  <a href="#install">Install</a> &middot;
  <a href="#features">Features</a> &middot;
  <a href="#how-it-works">How it works</a> &middot;
  <a href="#documentation">Documentation</a> &middot;
  <a href="#questions-and-ideas">Questions</a> &middot;
  <a href="#support-openmeet">Sponsor</a>
</p>

<p align="center">
  openMeet is free. If you like it, please <b>star this repository</b> and
  <a href="https://github.com/sponsors/pranshhu"><b>sponsor the project</b></a>.
</p>

---

openMeet is a video call in the browser. Each person's camera, microphone and shared screen are
recorded on their own device at full quality and streamed to the **host's own disk** during the call.

You run it yourself on a free Cloudflare account. Your guests only open a link: no account, nothing to
install.

## Why openMeet

- **Your footage stays with you.** The server never gets a frame of video. It passes on connection
  messages and keeps a few rows of data, such as room names and times, with no end date. Its logs can
  hold internet addresses for up to 7 days. The
  [data map](docs/privacy/data-map.md#kept-by-this-sites-server) lists everything.
- **A bad connection doesn't lower the quality.** Each person is recorded on their own device, not from
  what arrives over the call. If a part doesn't reach the host, that person can send the safety copy
  from their browser.
- **No storage bill.** Hosted tools charge for footage because storing it costs them money. openMeet
  stores none, and every feature is in this repository.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/pranshhu/openMeet/main/install.sh | sh
```

You need a free Cloudflare account, `git` and Node 22.12 or newer. On Windows, run it in Git Bash, which
comes with [Git for Windows](https://gitforwindows.org).

The installer logs you in to Cloudflare, sets everything up and prints your own address,
`https://<your-project>.pages.dev`. Open it in Chrome, click **New Room**, send the link to your guests
and press **Record**.

At the end, the installer asks for a TURN key. You can skip it and add it later, but without one, people
on some strict networks can't connect at all. [Self-hosting](docs/SELF-HOSTING.md) explains TURN,
installing by hand and updating.

**Only want to try it?** Use the [live demo](https://openmeet.pages.dev), one site that everyone shares
([what to know](docs/GUIDE.md#the-live-demo)). Or set it up on your own computer only, and then
[start it with two commands](docs/SELF-HOSTING.md#try-it-on-your-own-computer-first):

```bash
curl -fsSL https://raw.githubusercontent.com/pranshhu/openMeet/main/install.sh | sh -s -- --local
```

## Features

- **Separate files for each person:** an MP4, and an uncompressed 24-bit WAV to edit from
- **Up to 4K and up to 60 fps**, where the camera offers them, and a portrait shape on a computer
- **Shared screens as their own track**, with the tab's sound when the browser offers it
- **4 recorded people, you included, or 8 with microphones only.** 2 more places are for producers
  (never recorded), extra screens (the screen is recorded) and OBS
- **Host controls:** one Record button for everyone, a countdown, several takes, a waiting room, a
  passcode, and guests you choose not to record
- **Show tools:** teleprompter, sound board, rundown and chapter markers
- **A check before the call:** microphone, connection and disk space, and a link that lets a guest test
  days ahead
- **Safety copies** in each person's browser, and a way to
  [get a take back after a crash](docs/RECORDINGS.md#if-the-hosts-browser-crashes)
- **Ready for your editor:** each track's start time, and ready-to-run `ffmpeg` commands
- **OBS:** a link that shows one person, or everyone together, as a browser source

[Everything it does](docs/GUIDE.md#what-you-get)

## Browsers

| Browser | Host | Guest |
|---|---|---|
| Chrome, Edge, Arc or Opera on a computer | Yes | Recorded |
| Safari, on an iPhone too | No | Recorded without the WAV (not tested yet) |
| Firefox | No | In the call, but not recorded |

In Brave, the host has to [turn on a setting](docs/GUIDE.md#browsers) first. Guests can join from a phone,
but must keep the page open and in front: phones can stop recording in the background.

## Before you record

- **Wear headphones.** openMeet records the raw microphone, so speakers put the others' voices into your
  file. [More](docs/GUIDE.md#headphones-really)
- **Ask for consent.** Everyone sees when a take runs, but the host is responsible for getting consent
  where the law requires it. [More](docs/GUIDE.md#recording-and-consent)
- **Share the room link only with the people you invite.** It is the key to the room, unless you set a
  passcode or turn on the waiting room.
- **Check the files soon after each take.** The safety copies are temporary: a browser can clear them.
- **Know the gaps.** [Status and limitations](docs/GUIDE.md#status-and-limitations) lists them.

## How it works

The browsers in a call connect to each other (WebRTC), directly, or through an encrypted relay when a
network blocks that. Each one records its own camera and microphone and sends the recording in small
pieces to the host's browser, which writes them to the host's disk. A small Cloudflare Worker only helps
the browsers find each other. [The full picture](docs/ARCHITECTURE.md#architecture-data-flow)

## Documentation

| Page | What is in it |
|---|---|
| [Guide](docs/GUIDE.md) | Every feature, headphones, producers, consent, limitations |
| [Recordings](docs/RECORDINGS.md) | The files you get, editing them, recovery after a crash |
| [Self-hosting](docs/SELF-HOSTING.md) | Install, update, TURN, your own sounds |
| [Architecture](docs/ARCHITECTURE.md) | How the code works |
| [Data map](docs/privacy/data-map.md) | What is stored, where, and for how long |
| [Security](SECURITY.md) | What is protected, and what is not |
| [Changelog](CHANGELOG.md) | What changed in each version |

## Questions and ideas

- **Ask a question or get help:** [Q&A](https://github.com/pranshhu/openMeet/discussions/categories/q-a)
- **Talk over an idea:** [Ideas](https://github.com/pranshhu/openMeet/discussions/categories/ideas)
- **Something is broken:** [open an issue](https://github.com/pranshhu/openMeet/issues/new/choose)
- **A security hole:** [report it privately](SECURITY.md)

Want to change the code? Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Support openMeet

openMeet is free to use. There are two ways to help it along:

- **Star it.** Press **Star** at the top of this page. Stars help other people find openMeet.
- **Sponsor it.** [Sponsor openMeet on GitHub](https://github.com/sponsors/pranshhu), every month or once.
  Your money pays for the time to fix bugs, test on more browsers and phones, and build what people ask
  for. A company, or a question first? Write to
  [contact@openmeet.dev](mailto:contact@openmeet.dev?subject=Sponsor%20openMeet).

A sponsorship is a thank-you. It doesn't include a [commercial license](COMMERCIAL.md).

<p align="center">
  <a href="https://www.star-history.com/?repos=pranshhu%2FopenMeet&type=date&legend=top-left">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=pranshhu/openMeet&type=date&theme=dark&legend=top-left" />
      <img src="https://api.star-history.com/chart?repos=pranshhu/openMeet&type=date&legend=top-left" alt="Chart of openMeet's GitHub stars over time" width="600" />
    </picture>
  </a>
</p>

## License

Copyright © 2026–2027 Pranshu Gupta

openMeet comes under two licenses, and you choose one:

- **[GNU AGPL, version 3 only](LICENSE)** (`AGPL-3.0-only`): free for everyone, companies included.
  [What it asks of you](docs/SELF-HOSTING.md#what-the-agpl-asks-of-you)
- **[Commercial license](COMMERCIAL.md)**: paid, for those who can't or don't want to follow the AGPL's
  rules.

What you record is yours. The packages, icons and fonts that openMeet uses keep their own licenses.

Everything published before the change from MIT to the AGPL in January 2027, `v0.1.0` included, stays
under the MIT License.
