# Guide

[README](../README.md) · **Guide** · [Recordings](RECORDINGS.md) · [Self-hosting](SELF-HOSTING.md)

Everything openMeet does in a call, and what to know before you record. What to do with the files
afterwards is in [Recordings](RECORDINGS.md).

## Browsers

**Requires a Chromium browser** — Chrome, Edge, Arc or Opera on desktop (Brave works as host only after enabling brave://flags/#file-system-access-api).
The host needs the File System Access API to write files, and every recorded
participant needs `MediaRecorder` MP4 support. Firefox can do neither, so a Firefox
guest joins the call but isn't recorded. Safari can't host; a Safari guest is recorded
as an MP4 with sound, without the uncompressed WAV, which is untested. Phones present a photo/video or the
rear camera; a real screen comes from a second device joined with "Present only".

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
- Teleprompter, a media board (**Sounds**) for stingers, ad reads and looping music beds,
  and a volume for each person, all in the call's **Show** tab, which shows one tool at a
  time; and chapter markers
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
  the picture shows on your tile for a few seconds, silently, for everyone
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

## Headphones, really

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

After a take, the **Take** panel marks that person's camera and audio files with "echo
cancellation on", and `sync.json` lists them under `echoCancellation`. A microphone
switched during the call is opened the same way as the one chosen in the lobby.

## Producers and Present only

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
  and sound alone on a black page, with no controls and no name. Only when the browser holds the sound back does it show one button,
  **Turn on sound**, and a room with a passcode asks for it first. It takes an unrecorded
  slot, is never recorded, and is as private as the invite link: anyone who has it can
  watch. `?view=stage` shows everyone's camera and every shared screen in one grid, with
  everyone's sound, and leaves out a guest you set as not recorded.

For a room of 5 to 8, add `?audio=1` to the invite link: the lobby opens on
**Microphone only** (with **Use camera** beside it), so nobody's camera comes back on. The host copies this link from
**More ways to join** under **Invite**. A browser also remembers, per room, that a
person joined with the microphone only, and opens that room's lobby that way again.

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
all of a guest's recording (see [If the host's browser crashes](RECORDINGS.md#if-the-hosts-browser-crashes)).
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

## Status and limitations

Working and verified end-to-end with a real two-browser recording: the call, host-driven recording, per-person
MP4 and WAV files, chunk transport with a matching SHA-256 on both sides, and clock
sync between tracks. Screen-share recording, three- and four-person calls with
producers, and a guest's recording resuming after a full reconnect have also been
exercised end-to-end in real Chrome.

Known gaps, listed below:

- **Some screen shares still end their file early.** A share that is being recorded
  continues in the same file when its connection drops and comes back. One stopped while the
  connection is down, one on a page that reloads, one that is being sent later, and one
  whose file the host no longer holds end the file there; the **Take** panel marks it
  incomplete and the sharer's screen backup holds all of it.
- **Taking the call over in a second tab during a take ends the first tab's files.**
  A second tab in the host's browser asks before it joins while a recording is running.
  If you join there anyway, the first tab's files end at the takeover (it still asks you to
  press **End & save**), and the rest of each guest's part exists only in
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

See [SECURITY.md](../SECURITY.md) for the trust model and how to report a vulnerability.

## The live demo

Try it at **<https://openmeet.pages.dev>** before you self-host. It is deployed from
`main`. Recordings go straight to the host's own disk, as on any instance; nothing is
uploaded, and the server's database keeps only room metadata, such as the room name, including one
you chose, and the times of each call, join and take, with no end date. The server's own logs
can hold internet addresses and browser descriptions (the user agent text) for up to 7 days.
Versions before 0.2.0 also store display names and browser descriptions in the database. The
demo may still run one, and names it has stored stay until they are deleted (see the
[data map](privacy/data-map.md#kept-by-this-sites-server)).

It's one shared public instance on Cloudflare's free-tier limits, so it can hit them.
For real work, [run your own](SELF-HOSTING.md#install-with-one-command).
