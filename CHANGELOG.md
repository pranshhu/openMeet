# Changelog

All notable changes to openMeet are recorded here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project aims to follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Security fixes are listed here too, crediting whoever reported them unless they'd
rather not be named. To report one, see [SECURITY.md](SECURITY.md).

## [Unreleased]

### Added

- When saving stops part-way at **End & save**, the host is told whether the recording is still kept
  in the browser or only in this tab, and saves it from there with **Save what was recorded**, or with **Leave it for
  later** from the lobby another time. Before, the call said only that saving did not finish. The host's own shared
  screens are saved with it. When the browser has no copy to save from, the files that only this tab holds stay on offer
  as downloads after the next **Record**.
- While a take runs, the host reads what a full disk or a lost folder means for it: some files have
  stopped, or the recording has. When every file has stopped, the status bar says "Stopped" with the
  time it stopped at, instead of "Recording" with a clock that went on.
- The host can now choose the recordings folder in the lobby before joining, so pressing
  **Record** in the call starts the countdown with no dialog. While a refusal is shown,
  **Ready to record** is off; the message goes away when another folder is picked or when the
  host joins, and a folder chosen earlier is kept.
- **Add to Outlook** in the host lobby's calendar entry (under **Room options**); pressing
  **Add to Google Calendar** or **Add to Outlook** sends the room link and session times to
  that company.
- The home page shows the newest room you made in this browser, with **Back to your room**,
  until that room expires. Anyone who uses the same browser profile sees its name there.
- Optional error reporting to your own Sentry project and page-view analytics to your own
  PostHog project. Both are off unless the build sets `NEXT_PUBLIC_SENTRY_DSN` or
  `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN`; room links and query strings are removed from
  everything sent, and the page "This page doesn’t exist" reports nothing. PostHog is not told
  which page a visitor came from. Their code is downloaded only on a site that uses them. When
  either is on, the lobby and the home page footer say so, with a link to what is sent.
- The host copies the record-alone link from the arrow beside **Copy invite link**; a
  recording made alone lands in the folder as `solo_…` with a note saying so.
- Guests can record on their own from the room link with `?solo=1`, with the teleprompter. The page
  is dark like the lobbies and shows a clock and a red ring while it records. The recording is only
  in their browser until they press **Save to folder** (Chrome and Edge on a computer), download it, or
  send it to the host from the lobby. A second visit never replaces the files of the first.
- Present a PDF as slides: pick one PDF in the Present menu and turn its pages like a deck
  of pictures. It is read in your own browser and never sent.
- A PDF or a set of files that cannot be presented as slides says why: too big, a password,
  or a file that does not open.
- A room can have a link you choose, such as `/r/my-show/`, for a show that sends every
  guest the same link. New guests wait until you let them in.
- The host copies view links from the arrow beside Copy invite link and from each guest's row
  in People.
- A view link shows one person's camera and sound on a black page with no controls, for an
  OBS browser source or a second screen; it joins by itself and is never recorded.
- A stage view link shows everyone's camera and every shared screen in one grid, with
  everyone's sound.
- A take where nobody had a camera gets one `ffmpeg` command that mixes everyone's
  audio into a single WAV.
- A microphone-only invite link (`?audio=1`), copied from the arrow beside **Copy invite
  link**; the lobby also remembers, per room, that you joined with the microphone only.
- A room seats up to 8 recorded people when everyone joins with **Microphone only**; with a
  camera in the room it seats 4, as before.
- The host can add a logo in the lobby; it sits in a corner of the call for everyone. It
  is not drawn into any recording.
- The host can pick a colour for the show in the lobby; everyone's name tags carry it
  during the call.
- The sync file lists each recorded person's name and title with their files, ready for
  lower thirds.
- A title under your name: type it in the lobby and everyone in the call sees it on
  your name tag.
- A room passcode: the host sets one in the room controls, and anyone joining with the
  invite link is asked for it first.
- A waiting room: with it on, a person who opens the invite link waits until the host
  lets them in or refuses them. The host sees who is waiting on the call screen and
  while waiting alone.
- The host can lock the room from the People panel: nobody new can join until it is
  unlocked, and the people already in the call can still reconnect.
- The host can ask a participant to restart their connection from **People**.
  The participant sees the request and decides; nothing restarts without their
  press.
- The host can ask a participant to switch microphone or camera from **People**.
  The participant picks the device on their own screen; the host is not shown
  their devices.
- On a computer the lobby offers a portrait (9:16) picture shape for the camera, for
  people who record for vertical video.
- When two or more people present at the same time, everyone sees the other people's
  screens on the stage, each under its presenter's name. Each was already recorded to
  its own file.
- Slides are turned with the arrow keys, or Page Up and Page Down, which is what a
  presentation clicker sends.
- Present a deck as slides: pick one picture per slide and turn them with Previous and
  Next. Everyone sees the slide, and during a recording the deck is saved like any
  presented screen.
- **Camera settings** in the call's camera menu: exposure and colour temperature for
  the camera you are on, where your camera offers them to the browser. The change is
  in the call and in your recording.
- **Camera settings** under the lobby preview, and on the check link: set exposure
  and colour before you join.
- **Background blur** in Camera settings, where your computer can blur the camera
  itself. The blur is in the call and in your recording.
- Opening the room in a second tab of the host's browser while a recording is
  running asks before that tab takes the call over, instead of ending the first
  tab's files.
- A sound when a recording problem appears during a take, and a system
  notification when the tab is in the background.
- Keep the screen awake during a take via Screen Wake Lock, prefix the document
  title with `● REC ` while hidden, and warn when the tab was in the background
  or the battery is low.
- A notice during a take when the device is not keeping up: audio was skipped, or
  the browser reports its video encoder limited by the processor.
- Low-power mode, offered when the device is struggling during a take: the others
  get a smaller live picture and the recording is unchanged.
- A public demo environment: `[env.demo]` in `apps/worker/wrangler.toml`, deployed with
  `pnpm --filter @openmeet/worker run deploy:demo` (migrations with `db:migrate:demo`).
  Self-host installs never read it.
- Take session files saved directly into the recording folder next to recordings:
  sync JSON (start-time offsets and remux commands), chapter markers (if marked), and
  in-call chat from the take window.
- Frame-rate choice in the lobby (24, 25, 29.97 or 30 fps), remembered per
  browser.
- 50 and 60 fps in the lobby's frame-rate picker on cameras that can deliver
  them, recorded at a higher bitrate (the bitrate picker shows it), with a note
  about the larger files and the heavier load.
- `sync.json` gains a `frameRate` section: the frame rate cameras are asked for by
  default and, where known, the rate each one reported, plus two `ffmpeg` commands per
  video file, one that measures how variable its frame rate is and one that
  re-encodes it to a constant frame rate.
- Every file of a take gets its own size and verdict in the session summary and the
  sync file: complete, complete but not verified, or incomplete with what is missing
  and where the backup is. WAV masters and screen recordings are checked against
  what the guest sent, as camera files are.
- Aligned copies: `sync.json` (`aligned`) and the session summary give an `ffmpeg`
  command for each file that starts after the host's, except call-audio copies, which
  carry their own `offsetMs`; it writes a copy starting at the host's start, so every
  track can be placed at 00:00. WAV copies get real silence; MP4 copies are not
  re-encoded.
- A note during the call when your own microphone has sent no sound for 10
  seconds (unplugged, muted on the device, wrong input) or keeps clipping.
  Turning the mic off in the app does not count, and the note can be
  dismissed.
- **Levels**, in the call's control bar: a fader for each other person sets how
  loud your browser plays them. Only you hear the difference; what the others
  hear and every recording are unchanged.
- **Levels** shows a meter beside each fader: how loud that person arrives,
  whatever their fader is set to.
- A live track panel during a take: beside the Recording pill, the host sees every
  participant's camera, WAV and screen file growing and which one has stopped getting
  data, and each guest sees whether their own tracks are reaching the host or how much
  is still waiting to be sent.
- The host keeps a call-audio copy of each recorded guest's live audio in the
  recording folder (`call<n>_<id>.m4a`): a call-quality fallback for a guest
  track that stops arriving or ends short, listed in the session summary and in
  `sync_<id>.json`.
- After the browser closes on a take, the lobby says **Your last recording wasn’t saved** and
  **Save to folder** rebuilds the files and their sync file from the browser’s copy.
- While a take runs the guests' bytes are also kept in this browser, so a crash
  loses at most the last seconds, and a take that cannot keep that copy, or loses
  it part-way, says so on screen until it ends and records as usual.
- A guest can send a leftover backup straight to the host: press **Send to host**
  in the lobby and join. It travels peer-to-peer into the host's recording folder,
  is checked by SHA-256 and saved as `backup_<name>_<kind>_<time>` with a note on
  how to align it.
- Coming back to a room where the guests are still connected, the host is offered
  **Resume recording** to continue the interrupted take under the same id, or
  **Save what was recorded** to rebuild it in the folder instead.
- After a resume the host's own camera and WAV master are recorded to a second
  file (`host_<id>_resumed.mp4`/`.wav`); the part before the crash is copied into
  the folder from the take's backup in the background and listed once it is there.
- An interrupted or resumed take's `sync.json` names the files of the host's own
  track that reached the folder, each with its offset from the start.
- A guest's file from a resumed take is still checked against what that guest
  sent when the crash copy kept the checksum state of the bytes it holds; when
  it did not, the file reads "not verified" and says why, and a file with a
  known hole reads "Incomplete".
- A camera switched to during the call keeps the frame rate picked in the
  lobby.
- The lobby shows the frame rate the camera delivers exactly (29.97 rather than a
  rounded 30) and says when it is not the rate picked.
- A bitrate choice in the lobby: Standard, High or Maximum (4K has Standard
  only). Your camera and its backup are recorded at the level you pick, and the
  disk estimates follow it.
- The lobby's size figures (per-hour estimates, bitrate labels, storage and
  folder checks) follow a camera that delivers 50 or 60 fps.
- A Stereo choice in the lobby for a person with a stereo microphone, remembered
  in that browser. Without it audio is recorded in mono.
- The host can set a guest as not recorded before a take, from the arrow beside
  **Record**: that guest stays in the call, their browser records nothing and the
  host saves no file from them, from the next take on; a backup of an earlier take
  that they send back is still offered to the host, and everyone is told who is
  not recorded.
- A computer can present a photo or a video file to the call, from the arrow
  beside **Present**. It is shown, and recorded during a take, the way a shared
  screen is.
- A media board pad can loop: press **Loop** under it and it repeats until it is
  stopped. The switch works on a pad that is already playing.
- A media board pad can fade: press **Fade** under it and it comes in over a
  second and a half when fired and goes out the same way when stopped. A second
  click cuts it.
- The host's screen counts down the three seconds before a take: "Recording
  starts in 3".
- Everyone in the call sees the countdown before a take, not only the host; it
  covers the stage and the host can cancel it before anything is recorded.
- A person who presents a video from a computer hears it too. A phone and a
  Present-only device stay silent, so the sound is not picked up again by a
  microphone.
- A presented video is sent to the call as video, at its own frame rate, instead
  of at the few frames a second a shared screen gets. A presented photo and a
  shared screen are unchanged.
- The lobby has a box, **I’m on speakers (reduce echo)**. Ticking it turns echo
  cancellation on for your own microphone; your recording is then processed
  audio, not raw. The answer is remembered in that browser.
- The host sees on a person's name tag that they ticked the speakers box in the
  lobby, and whether their echo cancellation is on.
- The session summary and `sync.json` say which files were recorded with echo
  cancellation on, and a microphone switched during the call keeps that choice.
- **Test mic** in the lobby: five seconds of your own
  microphone are recorded, played back to you and deleted. The clip never leaves
  the browser.
- A **check link** for a room (**Copy check link** in the host's lobby, or `?check=1`
  on the invite link): a guest tests camera, microphone and connection ahead of the
  call, on the lobby's own checks, without joining the room.
- **Copy result** under the lobby's readiness checks: the checks as plain text, with
  the names of your camera and microphone, to paste into a message to the host. It
  goes to the clipboard and nowhere else.
- Ready sounds on the media board: **Chime**, **Rimshot** and **Soft bed** go
  on the board as pads with one click. They are made in the browser, so no
  audio file is downloaded, and the bed arrives set to loop and fade.
- A site can ship recordings of its own as ready sounds for the media board:
  put the file in `apps/web/public/sounds/` and list it, with its license, in
  `apps/web/lib/sound-files.ts`. A file is downloaded only when someone adds
  its sound to their board. This repository ships none.
- The host can copy the **producer link** and the **Present-only link** from an
  arrow beside **Copy invite link**, in the waiting room and in the call, each
  with a line saying what it is, instead of adding `?producer=1` or `?present=1`
  by hand.
- **Stop incoming video**, in the call's camera menu, for a weak connection: the
  other participants stop sending you their camera and shared screen. You still
  hear everyone, they still see you, and no recording is affected. It stays off
  for someone who joins later, after a reconnect, and for a screen share that
  starts while it is on. A line above the stage says it is on, and a screen
  someone presents is covered by a note; both offer **Show video**.
- Private messages: in the chat panel, choose one person under **To** and the
  message reaches only them. Both screens mark it as private, and it is left out
  of the take's chat file.
- The host can turn a participant's microphone off, from **People** in the call's
  control bar. That person is told at once and turns it back on with their own
  microphone button; during a take their recording has no sound until they do.
- The host can remove a participant, from **People** in the call's control bar,
  after a confirmation. The room keeps that tab out until everyone has left; what
  the person recorded stays in the host's folder up to the removal, and in their
  own browser's backup beyond it. The screen that tells them they were removed offers the
  backups their tab holds as downloads. Removed during a take, their **Stop and save**
  saves the recording at once. Their page then becomes that screen, with the backup links.
- Keyboard shortcuts in the call: **A** switches the microphone, **V** the camera,
  **C** opens chat and **T** the teleprompter. The **?** button in the top bar, or
  the **?** key, lists them. No key does anything while you type in a field.
- **Alt+R** presses Record for the host and **Alt+S** presses End & save while a take
  runs (Option on a Mac). Neither does anything while its button is greyed out or
  not on screen.
- The single-key shortcuts (**A**, **V**, **C**, **T**, **M**, **N** and **?**) can be
  turned off, for people whose speech input types letters: switch off
  **Single-key shortcuts** in the list the **?** button opens. The browser remembers the
  choice, and **Alt+R** and **Alt+S** stay on. The list names **N** as well.
- While the single-key shortcuts are turned off, no button names one in its tooltip or
  its name, and the list says they are off. The lobby has a switch for the same
  choice, so it can be reached on a window too narrow to show the **?** button.
- Record alone: a host with nobody else in the room presses **Continue alone** in the
  waiting room and records from the call screen. Anyone who joins during the take is
  recorded from then on.
- The teleprompter's editor shows how long the script takes to read aloud.
- The host can send their teleprompter script to everyone else in the call, from
  the teleprompter's editor. Each person uses it in their own teleprompter or
  ignores it, and nobody's own script is replaced without their click.
- A chapter marker can carry a typed note: during a take press **N**, type and
  press Enter. The note is that marker's
  line in the chapters file and its label in `sync.json`, and a take that is resumed
  or recovered after a reload keeps it. The host's own note is placed at the moment the
  note field opened. A note with no space in it, such as a pasted link, wraps in the
  summary's chapter list.
- A speaker picker, in the lobby and in the call (the arrow beside the mic button):
  everyone's voice, a presented screen, the media board's pads and a video you
  present play through the output chosen. The choice is remembered per browser,
  and a chosen speaker that is unplugged falls back to the system default.
- **Send a file to the host**, in the call's chat: anyone but the host picks a photo, a
  document, slides, an audio or a video file of up to 100 MB, and the host is asked
  before any of it is sent. A file the host accepts goes peer-to-peer into the recording
  folder as `shared_<name>_<file name>`, checked against what was sent; one that is
  stopped, cut off or fails the check is not kept. Other file types are refused on both
  sides.
- `sync.json` gains a `recordingNotice` section: when the host's browser announced
  the take, everyone the room listed then or who joined while it ran, and when each
  one's own recording channel reached the host, which shows their browser had been
  told. A note in it says what each line proves and what it does not. Nothing more
  is kept on the server.
- After an interrupted take the `recordingNotice` record starts again when the take
  is resumed and names the guests whose recordings had reached the host before the
  interruption; a take saved from the crash copy lists those guests only.
- **Raise hand**, in the call's control bar: a mark appears on your tile for everyone
  until you lower it, and someone who joins later sees it too. Nothing of it is
  recorded. A phone held upright shows the hands and has no button.
- Quick reactions, from the arrow beside **Raise hand**: a thumbs up, applause, a laugh
  or a heart shows on your tile on everyone's screen for about three seconds, without
  a sound. Nothing of it is recorded.
- A calendar entry for the session, in the host's lobby under **Room options**: pick a
  start time and download a calendar file (.ics) or open Google Calendar with the entry
  filled in. The entry is one hour long and carries the room link and a short checklist
  for the guest (browser, headphones, a quiet room). It is made in the browser: nothing
  about it is stored or sent to the server.
- The calendar entry's form says until when the room stays open (30 days after its last
  call) and makes no entry for a session that would end after that.
- **Pop out**, in the call's camera menu on a computer: one other person's
  picture floats in a small window that stays on top of your other windows. Put
  it just under your webcam and looking at them is looking at the lens. Their
  sound, the speaker you chose, Levels and every recording are unchanged. The
  window closes by itself when that person leaves or reconnects and while
  incoming video is stopped.
- **Framing guide**, on the lobby's camera preview on a computer: a
  rule-of-thirds grid to frame yourself by. It is drawn on your own screen only
  and is never in a recording.
- A **rundown** for the host: write the show's segments in the call, one per line, and
  step through them during a take, one press a segment. Each segment that starts is a
  chapter marker with its name, so the take's chapters file is the rundown with the
  real times. It is kept in the host's browser, one per room, and never sent to anyone.
  A line can end in a planned length (`Interview 20:00`): the running segment's clock
  counts against it and says by how much the segment is over.
  Any segment can be started next from the list beside the button, which is how a take
  resumed after a reload goes on with its rundown.
- When part of a guest's recording did not reach the host during a take, the guest's
  page offers its backup to the host as soon as the host ends the take, with no
  rejoin; the host gets the usual **Save to folder** question.
- **Send my recording later**, in a guest's camera menu, for a weak connection: the
  take stays on the guest's device while it records, so it does not compete with the
  call, and is offered to the host when the take ends.
- **Microphone only**, under the lobby's preview: join with your microphone and no
  camera. For a person who has no camera, whose camera is blocked or busy, or whose
  computer struggles with video. Pressing it again opens the camera as well. It is off
  while the camera and microphone are still being opened.
- A person who joined with the microphone only is heard by everyone and shown by their
  initial, and is recorded like everyone else: the WAV master, and an MP4 under the usual
  name that holds their compressed audio and no picture; their in-browser backup is the
  same pair. Their camera button is off for that call, and its menu says how to
  get a camera: leave and join again. The session summary and `sync.json` (`audioOnly`)
  name such files as audio only, print no pairing or frame-rate command for them, and
  name a guest's once that guest's recording has finished cleanly.
- A lossless **FLAC copy** of each WAV master, usually a smaller file: `sync.json` (`flac`)
  and the session summary give an `ffmpeg` command per WAV that writes a FLAC beside
  it, and one that checks the copy against the WAV (two equal MD5 lines) before the
  WAV is deleted. openMeet still records WAV, and converts and deletes nothing itself.
  A take saved from a crash copy lists the host's WAV, and its commands, only when the
  file is in the folder.
- The `.json` note beside a returned WAV backup holds the same two `ffmpeg` commands for
  that file: one writes a lossless FLAC copy, one checks it before the WAV is deleted.
- `sync.json` gains a `clock` section: for each guest, the clock estimate its start
  offset comes from, the round trip that bounds its error and when the host received it.
- A guest's browser measures the clock difference to the host again as its recording
  stops. `sync.json` (`clock`) then gives a start and an end offset for that guest, how
  far the two computers' clocks moved in between and within what error. It compares
  the computers' clocks, not how the audio or video in a file keeps time.
  Its note says what a computer clock that is set during a take shows as.
- A take resumed after a host reload keeps each guest's clock estimate from before the
  reload as its start, so `sync.json` (`clock`) covers the whole take, and a take saved
  from its crash copy says when its estimate was taken.
- **Pause** for the host during a take. The take is saved and closed exactly as with
  End & save, so nothing is recorded during the break and the part so far is safe on
  disk. The page reads "Paused", and **Continue** records the next part as a new take
  in the same folder, after the usual countdown and with the recording notice shown
  again. A paused session is one take per part, not one file with a gap in it.
- After a take with two or more people, the summary and `sync.json` give one `ffmpeg`
  command that mixes the take into a single video: the cameras in a grid and everyone's
  audio mixed, each placed by its start offset.
- A chat message that could not reach someone, because their connection was not up,
  says "Not delivered to …" under it.

### Changed

- Every screen, from the home page to the page after a call, has one look: the same colours, letters, keys and
  focus ring. On the screen where you wait for the others, a crossed icon says that the microphone or the camera
  is off, as in the lobby, and no longer a red key. The preview of a new chat message, the **Framing guide** button
  and the **?** button follow.
- The amber and the quiet notices in a call are short, use the host's first name and have what to do beside them:
  **Unmute** when the host muted you, **Turn off** for low-power mode. Those about the battery, a device that struggles,
  a take a browser crash would lose and a device that did not switch can now be sent away with **×**, and come back when
  it happens again; a browser's own error text is no longer shown. A crash copy that is missing, and a studio audio file that
  is, no longer sound the alarm, and a guest now reads about the first in the status bar too. When somebody raises a
  hand, everybody else reads who for 8 seconds; "Saved 4 files to your folder." goes away by itself.
- A guest who sends the host a file sees that it waits, with its name and size, and that a running take comes
  first. The host is asked with the guest's initials, and a file that was not saved is an amber note instead of a red one.
- When some of the host's recording is only in the open tab after a save that failed, **Leave it for later** keeps those files
  on offer as downloads, over the next take too. After a save that then succeeds the page names the folder that was chosen for
  it, and the tab closes without a question.
- A quieter note, such as a crash copy that is missing, no longer takes the place of a red notice that still holds.
- A red notice in the call says what happened to a recording, whose it is, and gives the one thing to do as a button:
  **Save my recording** or **End & save** after being disconnected or removed, **Download my copy** when a part may not
  have reached the host, **Choose microphone** for a microphone that has been silent, **Try again** for each person who
  cannot be reached. A guest no longer reads what the browser said about an error: **Copy a message for** the host copies
  it, and the host opens it with **Show details**. A save of an interrupted take is green when every file is in the folder,
  and one red notice that names the missing files, and keeps **Save what was recorded**, when not.
- The page after **Leave call** says what became of the recording. A host reads that it is saved, in
  which folder, how many files, and what came of each take, or which take needs attention, what is
  wrong with it and what to do. A guest reads "Your recording reached <host>", or that part of it may
  not have, and how to send it. **Download recording** and **Download studio audio** carry the size of
  the file and are large buttons when the file is needed; they were called "Backup video" and "Backup
  audio (WAV)". A producer reads "Your camera and voice weren’t recorded."
- A guest on a phone has one row of five large keys, each with its word: **Mic**, **Camera**,
  **Chat**, **More** and **Leave**. Sharing and **Stop sharing** are in **More**, and so is
  **Microphone options**. **Stop and save my recording** has a line of its own above the keys. The
  top bar is one row: the openMeet mark, the recording badge and the number of people. Two people
  on a phone fill the screen, one over the other, and stay in view side by side above an open chat.
- On a phone a line above the pictures says in words how your recording does, during a take and after
  it, and asks a guest who is recorded to keep the tab open and in front. The words were hidden there
  behind a mark beside the clock. A warning stands above the keys, off the other person's face. The note
  about a phone's tab that was in the background says that the phone may stop recording there.
- The clock of the **Tracks** tab changes together with the one on the recording badge.
- On a guest's phone **More**, the camera's menu and the microphone's menu open as sheets above the keys,
  in larger rows and with **Close**, and the pictures and the notices stay in view above them. The four
  reactions can now be sent from a phone too. **Share** is a second step in **More**, the camera's sheet has
  **Front camera** and **Back camera** where the browser says which way a camera looks, and the
  teleprompter shows and scrolls the script in its own sheet; **Top** moves it to the top of the screen.
- The line under **Send my recording later** reads "Offered to" the host "after the take. Keep this tab
  open." It said that the recording goes to the host by itself.
- The sounds you play into the call and the volume of each person are in the **Show** tab at the side,
  beside the teleprompter and the rundown, and on a phone in a sheet above the bar. They were a panel
  over the pictures and a strip above the bar. A sound that plays says "Playing", also after another
  tool was chosen or the panel closed. Opening the tab changes nothing about a recording: the sound
  board is made only when **Sounds** is chosen.
- A producer reads at the top of the call, whenever no recording runs, "You’re watching · camera and
  voice not recorded", and has **People** to see who is in the call. A device that joined with **Present
  only** says on its screen whether what it shares is recorded and saved on the host’s computer, and at
  the top whether it reaches the host. It no longer says that it will be captured. On the host’s page
  somebody else’s shared screen carries **Screen recorded** while its file is being written.
- The host finds everything about inviting in one place. While alone in the room the page is headed
  "Invite your guests", and in the call the key **Invite** at the top opens the same card, also during
  a take and after it: the link, **Copy invite message**, **Copy link only**, **Who can join** and
  **More ways to join** with the links to watch, to present, for OBS and to record alone. It replaces
  **Copy invite link**, the arrow beside it and, on the waiting page, the row **Room access**. A host
  who is alone also picks the recordings folder there, and reads who asks to join at the top of the
  page.
- In **People**, the second press of a double-click on **Let in** or **Refuse** no longer answers the
  next person, everyone reads "Not recorded" when the host's browser can't record, and the question
  about muting somebody goes when they turn their own microphone off.
- After a take a guest reads in one line whether the recording reached the host, by name: "Your
  recording reached Maya", or "Your recording may not have reached Maya". The line opens **Your safety
  copy** with every download. A notice says the same once, and says where the safety copy is.
- A host who presses **Not now** on a safety copy no longer gives the guest a red error: the guest
  reads "Maya will take it later" and how to offer it again.
- The offer of a guest's safety copy names the take it is of and the folder it goes to. When the copies
  that were saved stand in for everything that was cut in a take, the host's line reads
  "Take 4 saved · Sam’s copy added". The **Take** tab goes on saying what was cut.
- While a take is being saved, the call says so to everyone: "Saving Take 2…" for the host and
  "Saving…" for a guest at the top, with "Keep this tab open" beside it. **End & save** stays in its
  place, reads "Saving…" and keeps the keyboard focus, which then goes to **Record**. **Leave** says
  why it is off: "Leave is available once saving finishes." A guest reads the host's name in
  "Sending your last few seconds to Maya", and no longer reads it when the host has left, after
  being removed, or with **Send my recording later** on.
- **People** shows the host at one glance who waits at the door, who is in the call, whether their
  microphone and camera are on and whether they are recorded. Everything the host does about a person
  is in one menu on their row: message them privately, mute them, ask them to switch a device or
  restart their connection, copy their view link, remove them. During a recording **Mute** asks
  first, because it silences that person's recording. While **People** is open, somebody who asks
  to join is listed there and no longer covers the pictures.
- Each chat message says who wrote it and when: a chip with the person's number, their name and
  the time. A private message is in a box with a lock. While a message is for one person, a chip
  over the field names them, the field reads "Message Sam privately", and **Back to everyone** goes
  back without touching what is typed. In the panel at the right, chat now says too that it is saved
  with the recording while a take runs, and that private messages are not.
- After a take the host reads one line in the status bar: "Take 2 saved", or "Take 2 needs attention"
  when a file is not whole, something is missing or the sync file is only in this tab. A press opens
  the **Take** tab of the panel at the right, in place of **Summary**. It names each file that was cut
  short and whose it is, and **Copy a message for Sam** copies what to ask that person: their browser
  may still have the rest. **Files** and **For your editor** are folded away below, and **Takes this
  session** says how each take went. On a phone the panel is a sheet. After a save that failed, the
  line holds the downloads, and that take is in the list too.
- **Record** is off while a take that was not saved waits for the host's choice, and says why. Before,
  a press started the next take and the offer to save the last one was gone from the call.
- When a connection drops, each person reads whose it is and what it means for the recording. A guest
  first reads "Connection unstable. Reconnecting…" in amber, which can be dismissed, and after a
  minute "Connection lost" in red. The tile of the person who cannot be reached is dimmed with
  "Reconnecting…". The host reads "Sam Rivera lost connection" when a guest drops out of a
  recording, also with others still in the call, and "Sam Rivera’s recording isn’t reaching you",
  with **Ask Sam to restart**, when nothing has arrived for 15 seconds. Until now one red message
  for everybody told nobody whose connection it was.
- When everyone else leaves during a recording, the host sees a card in their place that says who
  left and that the recording is still running, with **End & save** and **Keep recording alone**.
  The status bar reads "Recording alone", and the card comes back when somebody returns and leaves
  again. It replaces the alert "The other person disconnected".
- The host chooses who can join from one list, **Room access** in **People** and on the waiting
  page: **Anyone with the link**, **Ask me first** or **Nobody new**. It replaces the boxes
  **Lock the room** and **Waiting room**. Choosing **Anyone with the link** while somebody waits
  first asks "Let everyone in?". The passcode is under **Advanced**, behind the switch **Ask
  guests for a passcode**, which says that nobody is asked until **Set passcode** is pressed;
  what the host types can be hidden with **Hide**.
- **Leave** asks first while you are being recorded. The host reads "End Take 2 and leave?", a guest
  "Leave the call?", and **Stay** keeps everything running. Outside a take Leave still leaves at once.
- A press of **Marker** or **M** says that it landed: "Marker at 12:31" for the host, with **Add
  note** to type a note on that marker, and "Marker added" for a guest. The pencil button is gone,
  and the note's button reads **Save**. A guest who is being recorded finds **Mark this moment** and
  **Mark with a note** in **More**. From 640 px up the note field is at the bottom of the stage.
- Chat, People and the last take share one panel at the right of the call, with a tab for each. It
  is always 360 px wide, so the pictures keep their height, and the control bar goes on under
  it. Left, Right, Home and End move between the tabs and Escape closes the panel. Opening People
  no longer covers a picture, and the teleprompter and the sounds stay open beside it. On a
  phone People opens as a sheet, as chat does. A take's panel that opens at its end no longer
  replaces the People panel while you are using it.
- The teleprompter and the rundown are in the panel at the right, on a new tab **Show**, and only what you read during
  the call lies on the stage. **Read on stage** puts the script over the pictures, scrolling, and **Move to bottom** and
  **Move to top** take the place of dragging it. The host's **Send to guests** says by name who gets a copy. The
  rundown lists every segment with its length during a take, **Start segment** starts the next one, and the host
  sees the running one with its time at the top of the stage, amber when it is over. On a phone they are a
  sheet with the control bar still under it. A place the teleprompter was dragged to is no longer kept.
- While a take runs the host presses the line in the top bar for **Tracks**, a tab of the panel at
  the right (on a phone, a sheet): the take and its time, a row for each person's camera, studio
  audio and screen with its size and "Receiving", "Saving", "Behind 15 s", "Not arriving", "No data
  15 s" or "Stopped", and the folder the files go to. A row says what the person's tile says. Of a
  guest's file that stopped it now says "Their browser may have the rest." A guest's list stays
  behind their own line and names the host: "Reaching Maya". "WAV master" reads "Studio audio" in
  both, and sizes are written as on the tiles.
- Pages load less: the browser no longer downloads the old font, which nothing used any more.
- The producer page and the Present-only page are dark like the other lobbies and say what will
  happen before anything starts. A producer reads that their camera and microphone stay off and
  that only their name and chat are saved, with the take, and presses **Join to watch**. The
  Present-only page asks to **Name this device**, shows the name as the others will see it, and
  its button is **Join and share screen**.
- A view link that waits says who it waits for and what will appear, in larger text that wraps.
  An incomplete one says that the host can copy it again in the call. **Turn on sound** is larger.
- On the page of a closed door, **Try again** no longer moves when **Copy a message for the
  host** changes to "Copied".
- A long room name no longer cuts "You’re joining …" in a guest's lobby.
- Somebody who cannot get into a room reads why, with **Copy a message for the host** first:
  it copies who they are, the room's link and what to ask for, also when the room is locked or
  full. A person the host did not let in reads the name they asked with. View links, which run
  in OBS, get no such button.
- A room link that does not work says that it may have expired or be incomplete, and what to do.
- A guest who leaves before getting into the call reads "You left the waiting room", with
  **Join again**.
- A guest the host removed gets **Download my copy** as the main button when the tab holds
  their recording.
- A tab whose call was opened somewhere else says "This call is open in another tab or device"
  and leads with **Back to home**; **Use this tab instead** stays beside it.
- "Can’t reach openMeet" says that openMeet itself may be down for a moment when the
  connection works.
- While a take runs the stage has a red border, and on the host's page each recorded person's
  tile shows how large their recording is, or "Behind 15 s", "Not arriving" or "Stopped"; a
  small tile shows only the dot with its mark. The status bar says it in one line: the host
  reads "All tracks receiving" or whose track to check, "Check Sam’s track", and a guest
  "Your recording is reaching Maya" or "Your recording isn’t reaching Maya". The list of files
  is still behind that line. A guest who chose **Send my recording later** reads "Your
  recording is offered to Maya after the take", no longer "Stopped".
- While a take runs that is not saving what you share, no sentence beside the red message
  says any more where the share is saved.
- While somebody shares a screen, everyone still sees everyone: the people are a column beside
  the screen on a computer and on a phone held sideways, and one row of small pictures under it
  on a phone held upright, where only one person was shown before and was heard twice. No
  picture goes black when a share starts or ends. The screen says who shares it, "Sam is
  sharing their screen".
- Whoever shares a screen, slides, a photo, a video or a rear camera reads whether it is being
  recorded and where it is saved: "Maya is recording. Your slides are saved on Maya’s
  computer.", or "Your screen isn’t recorded." **Previous** and **Next** stand under the
  slides. **Stop presenting** is now **Stop sharing**, and a Present-only device is named
  "Maya’s laptop · Present only".
- Everyone in a call is shown at the same size, other people first and you last. When somebody
  joins or leaves, the pictures only change size: none goes black, and no sound breaks off. In
  a call of two, the small picture in the corner and the click that swapped it are gone.
- While a guest connects, the page says which room it connects to, and after about 10 seconds
  that it is still trying. A guest who cannot reach the call is told so after 25 seconds, "We
  couldn’t connect you to the call", with what often helps, **Try again** and the technical
  reason under **Details**, and their camera and microphone are turned off. A guest who is being
  recorded is never stopped by this.
- The check-setup link (`?check=1`) is now a dark, verdict-first page that waits for the
  connection check and microphone sound before saying **You’re all set**, lets visitors open
  **Trouble with camera or mic?** straight to **Microphone** when the mic needs attention, and
  copies a one-sentence summary for the host with no device names, room slug, or display name.
  The hidden join form and consent block are removed while keeping host check links.
- On a phone (`iPhone`, `iPad` in the user agent, `iPod`, or `Android`), the guest lobby
  puts **Join now** near the top of the screen, followed by the optional title field (still
  linked to the join form with `form="join"`), the early-link line, the recording consent
  once, the browser note, **Trouble with camera or mic?** and the checks, **More ways to
  join**, and a two-line **Before you join** section (omitting "Use Chrome or Edge on a
  computer."). Computers, narrow computer windows, phones in desktop-site mode, and iPads
  reporting as Macs keep the consent block above **Your name**. Device pickers wrap by
  available width so they stay readable in a narrow column on wide phones and tablets, the
  checks jump link stays visible on wide phones and tablets, and the waiting-for-permission
  preview text stacks above its status strip below `16rem` container width so every line
  stays readable at doubled browser text size.
- A guest's lobby says when **Part of your last recording may not have reached the host**, with
  **Send it to the host when I join** already ticked for that take. **Safety copies in this
  browser** opens the list of every copy, each marked **Delivered** or **Not confirmed**, with
  **Delete delivered copies**. A copy counts as delivered only when the host's page confirmed
  all of it, and it then has no **Send to host**. Deleting says first whether the host has the
  copy, and a copy that could not be deleted stays in the list with a message, for hosts too.
- On the guest, check, and record-alone lobbies, the device pickers, **Test mic**,
  **Camera settings**, **Use microphone only**, recording settings, and capture notes are
  folded into one closed **Trouble with camera or mic?** row. Every lobby preview keeps the
  **Microphone only** chip, **Use camera**, and **Use microphone only** on a blocked preview
  so the way back is never hidden. Guests get **Present only** inside **More ways to join**
  and one browser warning callout (**Copy link to open in Chrome** when the browser cannot record
  or is desktop Safari; absent on phones that can record). The readiness panel no longer draws **Test mic** or
  a duplicate **Wear headphones.** line, and the unused `formatPerHour` and
  `guestRecordingGuidance` helpers are removed.
- The guest's lobby is dark, like the host's. Above **Your name** it says what a recording
  saves and where, and what is missing when this browser can't record, beside a sample of the
  red REC badge. The **Present only** page says it for the shared screen and the chat. The preview says why the browser asks for the camera and the
  microphone. **Join now** can be pressed without a name and then points at the field. The
  invite message and the calendar entry end with "and a red REC badge shows while recording."
- The host's lobby folds what is not needed every time into three closed rows:
  **Recording settings** (quality, frame rate, shape, audio and bitrate, with the size of
  an hour on the closed row), **Room options** (title or company, name tag colour, logo,
  calendar entry and the single-key switch) and **More ways to join** (**Present only** and
  **Copy check link**).
- The lobby says in one kind of notice what is wrong and what to do: a blocked camera or
  microphone (**Try again** keeps the notice until the browser has answered), a last recording
  that was not saved (first on the host's page, with **Save to folder** and **Delete**), and, for a
  host, a browser that cannot save recordings, with **Copy openMeet address** and **Join without
  recording**. The host's microphone-only mode is a chip on the preview with **Use camera** beside it.
  Setup checks are shown only when one warns or fails; **Copy result** still copies them all, with
  a line about the microphone. The line on the preview says when the microphone is too loud,
  and when one that was heard goes dead. The mic
  test's button is **Test mic**. The estimate of the recording folder's size per hour is gone.
- **Choose your own link** on the home page opens in place without moving the headline, with
  the site's address before the input and the 30-day rule above the other hints. When a room
  cannot be created, the page says why: a taken or invalid name under the field, anything
  else in a notice with **Try again**. While a room is being created, the button says
  "Creating your room…" and a second press does nothing.
- The home page no longer makes a room in a browser that cannot host it (no folder picker,
  or blocked site storage). It explains why, and a browser without the folder picker can
  copy the home page's address. Before the page is left, it checks that the host token was
  stored.
- Sponsors on the home page stand in one quiet strip under the page instead of a wall beside
  it: every tile is the same size, the highest total first, with a **Sponsor openMeet** link.
  With no sponsors yet it says that $25 or more puts a logo there. A window narrower than
  640 px shows the strip only to someone who comes back from the checkout, and then only a
  thank-you line.
- The home page says "Up to 4 on camera, or 8 on microphone only" and "Video, plus studio
  audio in Chrome, Edge or Arc", in place of two lines that promised more than openMeet does.
- **Record** and **End & save** are pills with their words on them at every width, and the
  marker key reads **Marker**. The arrow beside **Record** lists who is recorded, names the
  folder the take is saved to, with **Change**, and says that a countdown comes first.
  Record stays off for a second after a save, so a double press on End & save starts nothing.
- **Pause** is gone: it ended and saved the take, as End & save does. For a break press
  **End & save**, then **Record another take**; the next part is a new take in the same folder.
- The Worker builds and deploys with wrangler 4, so openMeet now needs Node 22.12 or newer.
  The two rate limits are wrangler 4's own `[[ratelimits]]` bindings, which `wrangler dev`
  also enforces locally.
- Chat messages and private messages go directly between the browsers in the call, over
  its encrypted connection; the server does not see them.
- A guest's camera file and WAV master carry that guest's name, like the host's:
  `guest-bob_<id>.mp4`, `guest2-ana_<id>.wav`, and a guest's screen recording carries the name of
  whoever shared it (`guest-bob_screen_<id>.mp4`).
- A screen share that is being recorded continues in the same file after the
  presenter's connection drops and comes back, instead of starting a second file.
  When the host no longer has that file, the share is recorded in a new numbered
  file instead.
- A camera picture that is taller than wide, such as a phone held upright, is shown whole in
  its tile instead of as a band across its middle.
- Audio is recorded at 48 kHz for everyone. A microphone that runs at another
  rate (44.1 kHz, or 16 kHz over Bluetooth) is resampled, so every WAV master
  and camera MP4 has the same sample rate.
- After a take, one warning says how many files are not complete, replacing the
  single integrity line about the guests' camera files and the "ended early"
  notes. In the sync file, `integrity` and `guests[].integrity` carry the new
  wording; the `endedEarly` flags are unchanged.
- Each camera backup is encoded at the same bitrate as the file it backs up
  (it was 5 Mbps at every resolution).
- Audio is recorded in mono by default, which halves the uncompressed master
  (about 518 MB per hour per person). A take started with the media board open
  has a two-channel audio track in its camera MP4, so stereo pads keep their
  stereo; the voice is the same on both channels and the WAV master stays mono.
- The host's recording files carry the host's name after the role:
  `host-ana_<id>.mp4` instead of `host_<id>.mp4`.
- The recording folder is asked for with write access when it is chosen, so the
  browser does not ask again when the first file is saved; and if the browser
  later refuses to write to that folder, the next Record asks for a folder again.
- After **Record** is pressed the take starts three seconds later, and Record
  cannot be pressed again meanwhile. The recording folder is asked for first.
- **Record another take** is offered when everyone else has left too, and records the
  host alone, in place of the Copy invite link the summary showed then. A host with
  nobody else in the room can present, and the screen is recorded to its own file.
- Clock sync keeps asking until the host answers, instead of giving up after about
  eight seconds, and carries on over a reconnect. A guest whose first seconds went
  unanswered gets a start offset in `sync.json`, where it said to align by waveform.
- A media board opened during a take is recorded in that take: pads fired from
  then on are in its camera MP4 and its backup, where they used to be recorded
  only from the next take. The WAV master still holds the microphone alone.
  What a pad plays while your microphone is off is not recorded in that one
  take, and the board says so while it is off.
- The host's lobby is a dark page headed "Get ready to record". A line on the preview says
  whether your microphone is heard, **Copy invite message** and **Copy link only** stand under
  **Join now**, and **Join now** no longer waits for a name: pressed without one, it asks for it.
- An uncaught render crash inside a room or anywhere else in the app shows a dark screen with
  **Reload**, **Back to home**, and a closed **Details** section instead of Next's generic error
  page. During a recording it says only what the page can know: camera and microphone have stopped,
  a shared screen stops on reload, hosts should wait a few seconds before reloading so files can
  finish closing, and the room's normal link lists any recording or safety copy still held.

### Fixed

- A host’s own file that the folder stopped taking during a take, as on a full disk, is no longer called
  "Complete. Recorded on this computer.": the **Take** panel, `sync.json` and the page after **Leave call** say that part of it
  is missing, and go on saying it when a guest’s copy arrives. The copy of a guest’s live call audio is listed the same way.
- A host who left after a good save is no longer told that saved files exist only in that tab. The
  page says so only of a file that is not known to be in the folder.
- A take that did not all reach the host and left no safety copy counts as missing for the rest of the
  guest's visit. Before, a good take after it made the guest's page say that everything was sent.
- After **Resume recording** the clock of the take counts from the take's start again. Before, it
  began at zero.
- A guest whose marker cannot reach the host reads "Marker not added: the host can’t be reached."
  Before, it was lost and the guest's count still rose.
- After **Resume recording**, the line that says whose screen share is not being recorded stays up
  beside another problem, as an alert of its own, until that person shares again or leaves. It goes
  when the take ends. Before, the next problem took its place, and it could stay after the save.
- The host's own safety copy of a take that was saved well is listed under **Backups on this
  device** for seven days after the take began. The first lobby opened in that browser after that
  deletes it. Before, the next lobby deleted it before the host could see it. The list no longer
  says that copies stay until you delete them, because openMeet or the browser can delete them.
  "You left the call" no longer tells the host that these files exist only there, unless one does.
  In a guest's **Safety copies in this browser** such a copy no longer reads **Not confirmed** and
  cannot be sent to a host.
- **Save to folder** on a guest's offered backup or file asks for another folder when the chosen one
  is gone or may not be written to any more, and saves there. When the browser does not ask, the
  offer stays, the page says what is wrong with the folder, and the next press asks. Before, every
  such save failed, and the host read that the backup did not arrive intact.
- A take in which the page said "This device is struggling to keep up…", or "No data" on the host's own
  camera or microphone, keeps the host's safety copy until the host deletes it, and closing the tab
  asks first. Before, the copy went although it could be better than the file in the folder.
- After a take the host can also download the safety copy of a screen they shared, and of the
  uncompressed audio when there is no camera copy.
- When **Save to folder** in the lobby cannot write the host's own file, the page says that its
  copy is under **Backups on this device**. A present-only device that the host removed reads
  where a backup of its screen may be.
- A guest who was left out of a take no longer reads "Sent to the host." or another verdict after
  it, also when the host ticks them again: that line was about the take before. Their downloads
  stay, and so does the word that something of this visit has not reached the host.
- Under **Copy microphone-only link** the host now reads "No camera. Sound and any shared screen
  can be recorded. For rooms of 5 to 8." Before, it said "Sound only, recorded.", although a
  screen that guest shares is recorded too.
- "Connection unstable — reconnecting…" and "Can’t connect to the other person" go away when the
  person with the bad connection has left and everyone still in the call is connected, or when
  this page reconnects and nobody is left. Before, they stayed until somebody connected again.
- When the host drops out during a take, every guest who is still being recorded now reads so:
  "The host is no longer connected. This browser is still recording you, and the host can get this
  part if they come back. To stop recording, press Leave." Before, only a guest left alone in the
  call was told that the host was gone, and not that the recording went on. A Present-only device
  left alone in a take that it does not record reads "The host is no longer connected."
- A guest who joins while a take runs sees the red REC badge from the moment their browser
  records them, also on the waiting and connecting screens, and also after their own page
  reconnects while the host is gone. Before, those screens said only "The host records this call",
  for as long as the connection took.
- A host whose connection dropped gets back into their own room when somebody else took the free
  place in the meantime. Before, the host read "This room is full" and was shut out until
  somebody left. Until then the room holds one person more than usual, and a guest whose page
  reconnects in that time keeps their seat.
- A host who presses **Leave call** during a take has their camera, microphone and shared screen
  turned off as soon as the last piece of their own recording is there. Before, the others still
  saw and heard the host until every guest's file had arrived, which could take two minutes. The
  save goes on as before, and the page leaves the call when it is done.
- A backup whose recorder in the browser never answers the stop no longer holds the page for
  ever: after 30 s the save goes on with what that backup has. Before, a removed guest read that
  the recording was being saved with **Leave** switched off, and the host's **End & save** hung
  before any file was closed.
- **Test your mic** in a call says that everyone in the call can hear you while you test, and no
  longer ends by saying that the test never left this browser.
- Several messages at once in a call scroll inside the picture area: on a phone they no longer
  run into the control bar, and "Recording started." covers no other message's button.
- On a phone with chat open, messages and people asking to join end at the top of the chat sheet,
  also with the keyboard up: **Refuse** no longer lies over **Close**.
- In a very low window, such as at 400 % zoom, the call page scrolls, so **Record** and **More**
  can be reached. A window that has room for the bars does not scroll.
- In a narrow window the take summary stands under the picture area, so messages no longer lie
  over **Record another take** and **Download sync.json**.
- With the browser's text at double size, the call keeps its picture area and the page scrolls,
  so **Cancel** can be pressed during the countdown before a take.
- A host camera recording from before a reload that was not saved, or whose file holds a header
  only, no longer reads "Complete" in the summary or sync file; End & save also waits up to 10 s
  for that pre-reload copy to finish landing in the folder.
- A shared tab or screen is now recorded untouched and in stereo in Chrome, Edge or another
  Chromium browser, version 141 or newer, on Windows 11 or a Mac, where the call's own sound
  is left out of an entire-screen share with system audio. Everywhere else, shared sound is
  recorded as before: one channel, with echo and noise removal and automatic volume.
- With the browser's text at double size, the home page fits a small phone: the links at the top
  and the words in a button wrap instead of running off the screen. When a room cannot be made,
  the message about it scrolls into view.
- With the browser's text at double size, the host's lobby and the recording badge wrap to fit a
  small phone, and the preview's microphone, camera and settings buttons stay on the preview and
  clear of one another.
- When the **To** dropdown in chat disappears while focused (for example when a third person
  leaves or you switch back to **Everyone**), focus now moves straight to the message box (or to
  the chat sheet on a phone), so typing `a` or `v` no longer toggles your microphone or camera.
- Arrow keys, Home, End, and typeahead in menus now reach unavailable (`aria-disabled`) rows so
  screen readers hear why they are off; pressing them still does nothing. Opening a menu from the
  keyboard focuses the first working row, or the first unavailable row when none can be used (for
  example **No camera in this call**).
- In a call of two, a chat message typed and not sent is now held once the other person leaves
  (including if someone else joins first while chat is closed). It shows **Not available** and
  waits until the sender chooses **Everyone** or the newcomer, so a later arrival never receives
  it unseen.
- A guest whose connection dropped now stops when they reconnect if the host ended the take or set
  them as not recorded while they were away, offers a stored backup to the host unless left out, and
  follows a new take started while they were offline. A host whose connection dropped at **End &
  save** resends the stop when it reconnects, and re-announces a newer take if the room still holds
  an older one.
- A guest removed by the host whose recording could not finish sending now sees the removed
  screen with the failure reason and their download links, instead of the normal end-of-call
  screen.
- Saved takes, returned backups, received files, and incomplete-save errors now name the folder
  they were written to. Picking a folder that resolves after a take started keeps the take's
  folder and says so; a refused or failed folder change keeps the previous folder instead of
  clearing it, and a later good pick clears only the folder alert.
- The host's red notice about a guest whose browser can't record now starts with openMeet's own
  words ("Won’t be recorded: <name>") and keeps each guest name directionally isolated, so a
  display name can't read like an instruction from openMeet.
- openMeet now keeps trying for up to 20 s to remove the crash copy of the guests' recordings
  after **End & save** when the browser refuses at first. A copy that still can't be removed is
  listed in that room's lobby with **Delete**. A Delete that fails now says so and keeps the row.
- When the folder did not take back all of a guest's recording at a resume, **End & save** no
  longer deletes the crash copy. The room's lobby lists it, and **Save to folder** with the same
  folder fills the gap and leaves the take's other files as they are. **Save to folder** also
  keeps the crash copy when the browser could not read all of it.
- A guest no longer reads "Sent to the host." while the host has not confirmed a shared screen
  or the backup of an earlier take of the visit. A device that recorded nothing in a take no
  longer reads it either.
- Every screen that ends a visit offers the files the tab still holds, also "This room is full",
  "Room not found or expired", "You joined from another tab or device" and a refused join. A
  guest who is offered such files, all of them whole in the browser, reads that the browser can
  delete them, and no longer that they stay.
- A guest is no longer told to rejoin when a backup that did not reach the host is only in the
  tab. Rejoining reloads the page and loses it. The page says to download it, and when.
- A host who opens their own room no longer sees the guest's badge, "The host may record this
  call", while the page connects.
- Closing the tab asks first while a guest's backup waits for the host or is being sent. The
  offer went away with the tab and nothing said so.
- A guest whose backup of one take exists only in the tab is still asked before the tab closes
  after a later take went well. The status bar and the screens after the call keep a download
  link for it, and for a shared screen that is only in the tab. Pressing the link, or the host
  saving the file, ends the question. A shared screen stopped just before End & save is kept to
  its last second.
- A guest set as not recorded stays left out when everybody's connection to the room drops during a take.
  The room forgot the choice as soon as nobody was connected, and that guest was recorded into the host's
  folder when everyone came back. If the host never ends the take, the room remembers the choice until it
  expires, 30 days after the last join.
- The lobby's line for joining with sound only now also names a screen you share.
- A guest's shared screen is recorded once when their connection is rebuilt twice in quick
  succession. A second recording could go on after the take had ended.
- When saving a take fails while the file for a guest's camera or audio is still opening, no
  empty file stays behind in the folder.
- **End & save** no longer waits forever for a file that your folder does not open. After 10 seconds for
  guests' camera and audio files, 10 for shared screens, and 10 for writing `sync.json` and the files beside
  it, the save goes on. The page, the summary and `sync.json` name the guest whose camera or audio file is
  missing.
- When you stop presenting before the file for your screen has opened and present again, a later share
  no longer writes over a screen file that was already saved.
- A guest's file that arrives whole after a long silence, while the take is still being saved, is no
  longer called cut short.
- When you leave, or the room closes your tab, while a take is still starting, no take starts and your
  folder keeps none of your own files from it. If you were already presenting and leave while your screen's
  file is still opening, the take is saved instead, as when you leave during a take. Before, the page could go
  from "You left the call" back to showing a recording that recorded nothing.
- When one of your screen shares could not be saved and you are already presenting another one, the page says
  "One of your screen shares wasn’t saved in this take." and goes on saying so. Before, it told you to
  present again, and the message went as soon as the second share was being saved.
- A problem with a guest's file of a take that is over no longer replaces the reason why a take could
  not start, or shows up on the next take.
- When you end a take before anybody was told that it began, the others are no longer told that it stopped.
- Pressing Leave while the page is still connecting no longer joins the call afterwards.
- A guest the host removes during a take no longer reads that everyone in the call can see
  their screen, and no longer counts the others. Nobody in the call goes on receiving their
  camera, microphone or shared screen. If saving their recording then fails, all three are
  turned off.
- A guest who leaves during a take has their camera, microphone and shared screen turned off
  as soon as the last piece is recorded, not only when everything has been sent.
- A guest set as not recorded, after the host dropped out during a take, no longer keeps the
  recording mark or starts the next take.
- When the host comes back after a crash and starts a new take, a guest who was still
  recording sees the countdown and "Recording started." again, and an open shortcuts list
  closes.
- People who join an empty room in the same moment are written to the database as one call, not
  one each, and a person who closes the page while joining no longer leaves a call or a join
  that never ends there.
- A guest who joins in the moment the last person leaves can come back after the host has
  locked the room. The room forgot them while it was still closing the call before.
- **Present only** in the host's own browser no longer takes the call away from the tab that
  hosts it, also in a copy of that tab. It joins beside the host and shares its screen, also
  during a take, and no longer asks whether to take over. The lock, the passcode and the waiting
  room count for it as for any guest. When no other tab hosts the call, it is the host, as before.
  A Present-only page that was the host itself still takes its place back when its connection
  returns.
- When the host's place is taken by a second connection that then does not get into the room,
  or joins as a producer, everyone is told that the take ended, and a guest who joins
  afterwards is not recorded. Until now the room went on saying that a take was running, and
  that guest recorded for nobody.
- A guest reads before joining that a screen they share is recorded too: in the lobby, in the
  invite message and in the calendar entry. The texts named only the camera, the microphone
  and the chat.
- Ticking **I’m on speakers (reduce echo)** in the lobby with the keyboard keeps the focus on
  the box. It went to the top of the page while the microphone was opened again.
- When the browser refuses a copy in the host's lobby, a narrow page no longer scrolls
  sideways: the button reads "Couldn’t copy" and what to do instead is on a line under it.
- A **Test mic** clip in the host's lobby does not play again after the microphone
  changes.
- When a take cannot start, nothing goes on recording. If the file for your shared screen
  could not be opened, the page said so, but your camera and microphone went on being
  written to your folder, with no REC mark and no button to stop them. The page now says why
  at once and closes everything the start opened, and the failed start uses up no take number.
  The lobby does not offer such a take for recovery. If the room had closed this tab for good
  in the meantime, the tab also turns off your camera, microphone and screen share.
- When your shared screen cannot be saved during a running take, the page says so and how to
  try again. It told you to press Record and choose a folder, which cannot be done during a
  take. The message goes once you present again and that share is being saved.
- After you left a call while the file for your shared screen was still opening, the page
  could go back to showing a recording. It now stays on "You left the call".
- A guest whose recording could not be sent is told the reason. Some reasons were shown as
  "That folder is not there any more. Press Record and choose a folder.", and a guest has no
  folder and no Record button. A host whose folder is refused by **Resume recording** or
  **Save what was recorded** is no longer told to press Record, which drops that offer.
- A guest whose browser cannot record MP4 reads one warning about it when a take starts,
  not two.
- After the room closed a host's tab for good during a take, "… wants to join", the same
  words in the title of a hidden tab, and the room's lock, waiting room and passcode controls
  stayed there and did nothing. They now go at once, and the take can still be saved.
- A guest is told "You can delete it from this device in the lobby." only when the host has
  saved every backup of this visit. The page waited until nothing was offered or on its way,
  but took no notice of a backup that had failed, was only in memory, or was one more than the
  eight that can be sent at a time, nor of a shared screen that had not all reached the host.
  A shared screen now counts as arrived only when the host's page has confirmed that it wrote the end of it.
- A guest's shared screen is no longer lost when the host's folder is slow to open its file. A
  short share, or one stopped just before End & save, could be missing from the folder while
  the summary said that every file was complete. The host's page now keeps what arrives meanwhile, and
  End & save waits up to 10 seconds for the file. If the folder still has not opened it, the page
  says that the share was not saved here.
- A guest who stops presenting and presents again at once, on a slow connection, gets both
  shares recorded. The end of the first one could cut off the second.
- Leaving a call ends your screen share and turns off your camera and microphone, also on a
  phone that presents its rear camera. The same happens when the call page fails and when the
  host removes you. If you are being recorded when the host removes you, they stay on until
  you press **Stop and save my recording** or leave.
- Picking two cameras, or two microphones, quickly one after the other no longer leaves one of
  them on after you leave the call.
- When a take ends, a guest's camera and microphone stop being recorded at once, also while
  their shared screen is still being sent to the host. On a slow connection they were
  recorded until the screen had been sent, which could take minutes.
- A guest could be recorded without being told after the host's page crashed in a take. A
  guest the host had left out of that take, and a producer, kept the REC mark after the
  crash. When the host came back, included the guest and pressed Record, that guest was
  recorded with no countdown and no message. The mark now goes when the host drops out, and the next take
  is counted down and says "Recording started." A guest who was being recorded goes on, so
  the host can still resume.
- A take ended while a guest was still connecting to it stays ended for that guest. Their
  page could start recording after End & save, showed the REC mark with nothing to stop it,
  and sat out the next take. The host's save also no longer waits 45 seconds for a guest
  whose recording never began.
- After the host's page crashed and the take was resumed, a guest who never came back is
  marked `endedEarly` in `sync_<id>.json`. Their files stop at the crash, and only the file
  list said so. A guest who had finished before the crash is marked too, because the crash
  copy does not keep that they had.
- Reading "Leave site?" while a take was being saved could make the page say "Recording
  failed: MediaRecorder did not stop" about a take that was fine. The call audio copy was
  then missing from `sync_<id>.json`, and the tab kept asking before it closed. The page
  now says that the take is saved, the copy is listed, and the tab closes without asking.
- When "Leave site?" stayed open for 50 seconds while a take was being saved, a guest's WAV
  could stop some seconds early in a player, although the page called it complete. It now
  plays to the end: the save counts only the time in which the page runs.
- When "Leave site?" came up just after a take ended, a WAV could get silence at its end,
  one second for each second the question stayed open. The WAV now ends where the take
  ended.
- On a phone, turning your camera off while you presented the rear camera put you back on
  camera when you stopped presenting, while your own screen said that the camera was off.
  It stays off now, and a camera turned on while presenting comes on when you stop. Your
  Camera button also stays right when the other person reloads the page meanwhile: it said
  that the camera was off, and after you stopped presenting they saw you.
- A guest whose tab closed during a take is marked `endedEarly` in `sync_<id>.json`, as a
  guest whose recording gave up or timed out already was.
- A producer or view link opened in the browser that made the room joins as a producer
  and leaves the host's tab, and its recording, alone.
- A WAV audio master longer than about 4 hours in stereo (8 in mono) opens at its full
  length in editors: it is written as RF64 instead of a WAV whose header stops at 4 GB.
- When two people presented and one of them stopped, the stage could keep a frozen
  picture of the screen that had stopped, or name the screen after the wrong person.
- On a phone each item of the Present menu can be tapped anywhere on it; your own
  small picture was drawn over the menu.
- Browser storage that does not answer cannot hold up a guest's stop:
  the backup waits five seconds for it, then continues in memory with the usual
  warning. A screen backup held in memory says so as the camera backup does, and
  a guest whose backup is in memory only is told to download it, not to rejoin.
- The lobby lets go of a camera or microphone that arrives after Join, Present
  only or leaving the page, and of one opened twice in development. After
  Microphone only, ticking **I’m on speakers (reduce echo)** does not bring back the
  camera error from the first try, and Try again asks for the microphone alone.
  Join is off while any capture change is being opened, and a press of Join
  that came before the change waits: press it again once the preview is back.
  While the microphone reopens, the lobby keeps showing Microphone only.
- The WAV recording from a computer that stalls during a take stays as long as
  the MP4. Frames that were only late used to get silence added in front of
  them, which made the WAV longer than the take.
- A screen file of the second take or later ends in `_take<n>`, as the other
  files of that take do: `host_screen_<id>_take2.mp4`,
  `guest_screen_<id>_2_take2.mp4`.
- A take ended while someone was presenting could show their screen recording
  as incomplete, or a "Recording failed" line, though the file was whole. The
  screen file reads complete and the summary is written.
- A media board shown again after everyone else left and came back is not
  taken for one opened during that take: the call screen remembers it, so the
  "mic only" line is not shown under the pads when the pads are in the take.
- A guest's own backup stops recording the moment a take ends. When the
  guest's stream to the host had died, the backup used to keep recording for up
  to 30 seconds after the take while the stream waited to be sent.
- Files downloaded from the screen shown after leaving a call are named for the
  room, the take and the person, like the ones downloaded in the call, and a
  name written with combining marks (Devanagari, Thai, Arabic) stays whole in a
  download name.
- A take that loses its crash copy part-way keeps saying so in its own status
  line until the take ends; the banner that first said it is shared, and the
  next message replaced it. A warning that arrives after a take has ended is
  not shown over the saved take.
- After **Resume recording**, the screen recordings from before the reload are
  put back in the folder from the crash copy and listed in the summary and
  `sync_<id>.json` with their size and sharer; one that cannot be rebuilt whole
  reads Incomplete.
- A call-audio copy started after a resume takes a file name the folder does not
  already hold, so the copy from before the reload is not replaced.
- A resumed file reads Incomplete when nothing arrived for it after the reload
  or the host gave up waiting for a missing piece, where it read as rebuilt.
- The crash copy names the person sharing a screen by their display name.
- **Resume recording** keeps what the folder already holds of a guest's file.
  A page that reloads saves each file a few seconds ahead of the crash copy, and
  the resume opened over it; those bytes are now carried into the continued
  file. A file that cannot be carried is left as it is and named on screen.
- A resumed file whose rebuild stopped short reads Incomplete in the summary and
  `sync_<id>.json`, where it read "Complete. Matches what the guest sent".
- A recovered or resumed take keeps each guest's start offset, so
  `sync_<id>.json` gives the alignment where it said to align by waveform.
- After a resume the host's files from before the reload are listed only once
  their copy is in the folder, each with its size.
- Two screen shares that start together after a resume get a file each, and a
  share is refused, and said so, when the folder has no free name for it.
- After a host reload, **Resume recording** and **Save what was recorded** run
  once and one at a time: a second click, or pressing the other button or Record
  while one is still working, does nothing.
- A take that is resumed keeps the markers placed before the reload, anything
  the resume itself reported stays on screen, a guest whose connection arrives
  while the resume is running is still recorded, and the host keeps a call-audio
  copy of the guests it resumed.
- When the host saves an interrupted take instead of resuming it, the guests'
  recording stops and each is pointed to the backup their own browser kept:
  at once for a save from the call, and when the host next joins the room for a
  save or a delete from the lobby.
- A screen share that was already running when the host reloaded is named on the
  host's screen after a resume, because it is recorded again only once that
  person stops sharing and shares again. The line stops naming them once
  their new share is being recorded.
- Browser storage that stops answering during a take no longer holds back the
  guests' recordings: after 15 seconds crash protection stops for that file, the
  call says so, and the recording carries on.
- A guest file that continued after a host reload is checked against the right
  bytes when browser storage was slow before the crash, instead of being
  reported as damaged.
- A lost fragment no longer leaves a silent hole in a live recording: the host
  asks the guest to resend from the last fragment it has.
- Two screen shares starting at the same moment no longer write into one file.
- A file that received nothing is no longer shown as complete: an empty frame
  from a guest no longer moves a file's size, so its verdict reads Empty.
- After a take, the recording's metadata row holds the size of the host's own
  file instead of the first guest file's size and checksum, and the host's
  backups are kept when its own camera file or WAV master came out empty.
- The track list no longer says a file is OK when nothing reached the disk: it
  reads the host's own rows from what was written, keeps a red alert readable
  above the open list, ages a stalled reading into **Check tracks**, names a
  blank guest row, and refuses an oversized channel label from a guest.
- After a reconnect the host tells the guest where its file ends as soon as the
  channel is attached, and counts only the bytes that actually arrived.
- A guest who left before the take ended is still named on their files and in
  the sync file, and a guest WAV master that was opened but received nothing is
  listed with its size and verdict like every other file.
- A guest left alone in the room when the host drops is told to keep the tab
  open and that the host can resume this recording, instead of being told to
  press a button guests do not have; when the host does resume, the guest's file
  continues instead of splitting in two.
- A call-audio copy whose write or close failed is no longer listed in the session
  summary and the sync file, and one guest's reconnects can no longer spend every
  other guest's files; the sync file says when the file limit was reached.
- When the signalling service restarts and every socket rejoins under a new peer
  id, the call comes back by itself: connections to ids the room no longer lists
  are dropped instead of being negotiated a second time, which threw and left
  both sides on "Connection lost" with a ghost tile.
- Ending a take no longer waits on a guest that keeps sending data: each guest
  file is closed two minutes after the stop at the latest, however much is still
  arriving.
- A backup that failed to arrive can be sent again without the host dismissing
  it first.
- When one person's connection to the service drops and returns, the call comes
  back at once instead of after half a minute.
- A returned backup that stalled is dismissed, and one still running stopped,
  while other transfers keep arriving, and a backup the host saved is announced
  at once instead of waiting for the rest.
- Resuming a take no longer logs a database error on the server.
- **Save to folder** on an unsaved recording keeps the browser's copy when a file
  could not be written in full or the sync file failed, and names what was not
  saved, instead of removing the copy and reporting it saved. It also rebuilds
  files the copy holds without a note, and a WAV master that a closed or reloaded
  page left in the folder with a header declaring no audio gets a header that
  matches its length when the recording is saved or resumed.
- A lobby opened in another tab no longer removes the crash copy of a take that
  has not written its first bytes, and does not save or delete a recording
  another tab is continuing. A take whose crash copy stopped part-way is not
  offered **Resume recording** after a reload.
- A take in which no guest was recorded no longer leaves an empty
  `guest_<id>.mp4` in the recording folder, or warnings about it in the
  summary.
- A guest whose recording had started in their own browser but had not yet reached
  the host is no longer left with the camera on behind a screen that says the room
  is gone, full, or that the host removed them. That recording is ended and its
  backup kept.
- A guest who joined after the host's connection to the room had dropped and come back
  during a take was not recorded, and was not told the call was being recorded. The
  host's page says the take is still running as soon as it is back.
- A media board pad whose file name is longer than 200 characters keeps its chapter
  marker in a take that is resumed or recovered after a reload, and keeps its label
  when a guest fires it. The label is cut to 200 characters.
- In a call of three or more, the first other person's tile shows that person:
  their own camera and their own sound. When a later person's camera arrived
  before the first person's, the tile showed that later person, who was then
  seen in two tiles and heard twice, until the first person's own camera
  arrived, or for good if it never did. In a call of any size, after this tab
  reconnected, that tile kept the picture of a connection that had closed
  until a camera arrived again.
- When someone leaves a call, everyone still in it keeps their tile. With a
  Present-only device listed ahead of the people still on camera, the first of
  them was not drawn at all, and so neither seen nor heard in that tab, until
  any person's camera reached that tab again. No file was affected.
- In a call of three or more, a person whose camera has not reached this tab
  yet has a tile with their initial under their own name, wherever the room
  lists them. The first tile takes its name and its microphone and camera
  badges only from the person it shows: for a moment after a join it could
  show those of a Present-only device listed before that person.
- A tab the room has closed for good (the host removed it, another tab took its
  place, the room was full or is gone) does not connect to the room again in the
  background. A host tab that was taken over during a take stays out instead of
  taking the call back, and a guest in that state who presses **Stop and save** gets
  their backup links instead of a "Recording" label that never cleared.
- After the host reloads and resumes a take, **End & save** does not wait for a guest
  whose stream had stopped because it fell too far behind: the guest's page says so
  again when the host's page asks, and the file reads as stopped, not as missing its end.
- A guest's WAV that was cut off (a take saved after the host's browser crashed, or a
  guest who dropped out) declares whole samples only, because a header that counts part
  of a last sample makes `ffmpeg` print `Invalid PCM packet` for every command run on
  that file, the FLAC check among them. This holds for a guest cut off again after a
  resume too.
- **M** and **N** do nothing while a list has the keyboard. A letter typed to choose from a
  list, the chat's **To** list among them, used to add a chapter marker or open the note
  field as well.
- Pressing **Join now** while the lobby was still opening a camera or microphone you
  had just asked for joined you with a stream that went silent a moment later, and left
  the new capture open. You join with what is open at that moment, and nothing stays
  open behind you.
- A guest's WAV in a take that was resumed after a reload declares all the audio the
  file holds when that guest never sent again. A header that counts only the part the
  crash copy held makes players, editors and the FLAC copy stop a few seconds early.
- A take saved from the lobby after a crash in its first seconds has a guest WAV that
  declares its audio. When the crash copy held only the first part of the file, the WAV
  kept its placeholder header, which declares no audio at all.
- Clock sync takes no estimate from an exchange during which the guest's computer clock
  was set back. A guest whose clock was corrected at such a moment, in the few seconds
  of measurement, got an alignment offset in `sync.json` wrong by half the correction,
  which can be seconds. That guest gets the estimate from before the correction, or
  none, and the file then says to align by waveform.
- After the room's server restarted during a call of three or more, "Connection lost —
  retrying…" could stay on screen over a call that had come back. A connection closed
  before it connected no longer raises it.
- When several people joined or came back in the same moment, as after a server restart,
  two of them could start their connection twice and drop the first, which made the call
  slow to come back. Each pair now starts it once.
- A person who left in the moment of joining could stay on the others' screens as an empty
  tile.
- A person could stay on "Connecting…" while they took up a seat in the room. This happened
  when the server's database could not save their join. They now join like everyone else.
- A chapter marker reads the same in every file of a take: the sync file and the summary on
  screen clean its label as the chapters file does, and the name on it too. A guest's label
  with a line break, or a character that turns the reading direction, went into the sync
  file as it came.
- On Windows, a local install (`install.sh --local`) says at the start that the folder's
  path is too long. It used to download everything and then fail at the database with
  "internal error".
- A guest's WAV that has reached the host is called complete at once. On a slow connection it
  waited for the guest's camera file, and after 45 seconds the host marked it as incomplete.
- **End & save** waits for the pieces of a guest's file that are still being sent again after the
  guest's page said that this was all. A shared screen whose file was slow to open could be cut
  short, or saved empty. A long one gets up to two minutes to arrive while it goes on, and the
  page says so when nothing of it came in time.
- A guest reads "Sent to the host." only when the host has confirmed the last piece of the camera
  and the microphone files too. When the host does not confirm one, because its folder refused a
  piece, opened the file too late or its page was reloaded, the guest's backup of that file is
  offered to the host by itself, about 30 seconds after the take.
- After a take that arrived whole, a guest's page no longer says for a moment that the host has not
  confirmed everything. It goes straight to "Sent to the host.".
- When a guest's file opened in the host's folder only after the guest had finished sending, the
  host waited about 45 seconds longer and called that file incomplete although all of it was
  there. The guest's page now says again that it has finished. The same goes for a take that ended
  within five seconds of a guest's reconnect.
- The session summary and the sync file no longer say "Every file is complete." when the page
  said that a shared screen was not saved. They repeat that sentence.
- They also no longer say it when a guest who was to be recorded has no file at all. A guest whose
  connection to the host never worked is named, with the advice to have them open the room link
  again, because their browser may still have a safety copy. So is a guest whose browser can’t
  record MP4. Both are named also when they left during the take, and when another guest who was in
  the room at the same time has the same name and was recorded.
- A host whose page reloaded twice in one take, and who pressed **Resume recording** both times,
  lost their own part between the two reloads: the next part was written over it. Each part now
  has a file of its own (`_resumed`, `_resumed_2` and so on), also in another folder, and the
  summary and `sync.json` list each with its start. The same goes for such a take saved from the
  lobby, where the pairing command takes only the audio of the same part as the camera file.
- The host's files recorded after a reload carry the host's name, as the files before it do:
  `host-<name>_<id>_resumed.mp4`. Files that are there already keep their names.
- After **Resume recording**, an uncompressed audio file or a backup copy that could not start made
  the page say that the host's camera and microphone were not recorded, though they were; an audio
  file that could not be opened even stopped the camera from being recorded. The camera is now
  recorded in both cases, and one message says what is missing: "Your recording continues after the
  resume, but the uncompressed audio file could not be started." The summary and the sync file also
  say when the host's camera or uncompressed audio could not be recorded after the resume.
- A guest on a slow connection who pressed **Leave call** during a recording could cut off its last
  moment, or the message that it is complete. Their page now lets what it has sent arrive first,
  for 3 seconds at most. The camera and the microphone are off before that.

### Security

- `GET /api/sponsors` no longer sends `weight` or `available`, the numbers from which each
  sponsor's amount could be worked out. The order stays: highest total first.
- The room now limits how much one person can send, which slows a flood of messages down but
  does not end it: a person who joins again starts from zero. Each person can send at most 20
  chat messages in ten seconds to each person in the call, and your page tells you which ones
  did not arrive. The server also limits how many other messages, and how much text, it passes
  on from one person. Chat, markers, the logo and the script cannot use up what two people need
  to connect, and the people who join cannot use up the host's room controls. The host's start
  and stop are not limited.
- The server no longer stores people's display names, and its database no longer stores
  browser descriptions (the user agent text). Both pass through it during a call; its own logs
  can hold a browser description for up to 7 days. Rows written by an older version keep
  both until the operator deletes them; `docs/privacy/data-map.md` gives the statement, and
  now lists everything the server keeps, such as the room name, including one you chose.
- A recording channel is accepted only when its label key is letters, digits and
  hyphens (at most 64), and one person's screen shares can use at most 12 of a
  take's 48 crash-copy entries, so one participant cannot use up the others'.
- A Save takes only the offers that were listed when it was pressed: an offer
  that arrives, or changes size, while the folder prompt is open waits for the
  next Save.
- Malformed markers, chat or guest metadata can no longer make the host's take
  end in failure.
- Security headers on every page Cloudflare Pages serves (`apps/web/public/_headers`):
  a Content-Security-Policy, `X-Frame-Options: DENY`, `Referrer-Policy`,
  `X-Content-Type-Options` and a Permissions-Policy limiting camera, microphone, screen
  capture and fullscreen to the site itself.
- The signaling WebSocket refuses a handshake whose `Origin` isn't the deployment's
  `PAGES_ORIGIN` (403), so another website can't open a socket into a room from a
  visitor's browser.
- A room URL with a percent-encoded character could leave the room unable to start its next session.
- Only the authenticated host can write or change recording metadata rows in D1;
  unauthenticated writes over WebSocket are ignored.
- A guest can no longer make the host open an unbounded number of recording files by
  opening channels under made-up keys: a take opens at most eight guest slots and one
  connection may introduce two keys, after which the extra channels are refused.
- A wrong acknowledgement from the host can no longer stop a guest's recording from
  streaming to the host.
- CI scans every push and pull request for leaked secrets and known-bad code patterns, and its actions are pinned to exact commits.
- Updated the packages that ship in the site and the Worker to versions with no known
  vulnerabilities: Next.js 16.4.3 (several remote-code-execution, request-forgery and
  denial-of-service advisories in 16.2.x, none of which is reachable in a static export, but
  the build ran on the affected code), PDF.js 6.4.299 (a malicious PDF could run script
  when opened), React 19.3.1, Hono 4.13.14 and Tailwind 4.3.3. `pnpm audit --prod` now
  reports nothing.

## [0.1.0] - 2026-09-29

The first public release.

### Added

**Recording**
- Each participant's camera and microphone recorded in their own browser and streamed
  peer-to-peer to the host's disk, one full-quality MP4 per person. No media server, no
  upload, no server-side copy.
- An uncompressed 24-bit WAV master per person, next to the MP4.
- Screen shares recorded as their own track, one file per sharing stretch, with the
  shared tab's audio (when the browser offers it) and a crash-safe backup on the sharer.
- Capture quality presets from 720p to 4K, with raw audio (echo cancellation, noise
  suppression and automatic gain control off).
- Host-driven recording: one press of Record captures everyone in the room.
- An in-browser backup of every participant's own recording and WAV master, kept on disk
  in the browser so it survives a crashed tab, and listed in the lobby for download. If
  browser storage is unavailable or fails, the backup carries on in memory and says so.
- Guest recording that resumes by itself after a dropped connection, from the last
  acknowledged chunk, into the same files.
- A slow or stalled upload doesn't stop a guest's recording: it keeps recording and
  catches up, and End & save waits while the guest's tail is still arriving. If the
  unsent backlog passes 256 MiB, live streaming stops for that take and the rest is in
  the guest's own backup, which the session summary points to.
- A warning to the host, before pressing Record, when a participant's browser can't
  record MP4 or a WAV master.

**During the session**
- Up to 4 recorded participants plus 2 unrecorded slots, connected peer-to-peer. The
  unrecorded slots are shared by producers (add `?producer=1` to the invite link: in
  the call, never recorded) and Present-only screens.
- Teleprompter, chapter markers, and a media board for stingers and ad reads.
- Several takes in one session behind a single folder prompt.
- A green room that checks mic level, codec, free disk space and TURN reachability
  before joining.
- Chat, presence and screen share, with a pop-up for each new chat message while the chat
  panel is closed.
- Switch camera and microphone during the call. In Chromium this works mid-take and the
  recording carries on in the same files; Safari and iPhone switch between takes.
- "Present only": join from a second device (a laptop) just to share its screen while a
  phone carries your face and voice. It takes no recorded seat (it uses one of the
  unrecorded slots); its screen is recorded.
- Phones, which can't share a screen from a browser, present a photo, a video or the rear
  camera instead.

**Call UI**
- A lobby that shows a blocked, missing or busy camera or mic in the preview, with
  Try again.
- Status screens for a full room, a room taken over from another tab or device, an
  unreachable server, and leaving the call (with Rejoin, and the take's downloads when
  there are any); a 404 page for unknown addresses.
- The lobby preview and your own camera tile are mirrored on screen; recordings are not.

**Afterwards**
- A session summary beside the stage (a sheet on phones), with one-click Record another
  take: it starts recording again in the same folder, with no second prompt.
- `sync.json` with the start-time offset between tracks, a SHA-256 integrity verdict,
  and `ffmpeg` commands for remuxing and for pairing each video with its WAV master,
  downloaded from the session summary.
- `chapters.txt` when markers were dropped.

**Hosting**
- Runs on a free Cloudflare account (Pages, Worker, Durable Object, D1), with a
  one-command installer and optional self-hosted TURN.
- An optional sponsor wall on the landing page, backed by the instance owner's own
  Polar account. Off unless configured; without it the landing page is the plain one.

### Known gaps

- After a full reconnect, a screen share comes back for everyone and keeps recording in a
  new numbered segment; the interrupted segment's tail is only in the sharer's screen
  backup, and the session summary marks that segment "ended early".
- Opening the room as host in a second tab during a take hands the call to the new tab.
  The first tab's files end at the takeover, and the rest of each guest's part exists
  only in that guest's backup.
- The media board, if first opened during a take, isn't in that take's MP4; its pads
  still play live and drop chapter markers. The WAV master is mic-only by design.
- Clock sync needs the host to be recording within ~8 s of the guest; otherwise tracks
  are aligned by waveform.
- Anyone with a room's invite link can mint short-lived TURN credentials (rate-limited
  to 20 per minute per IP).
