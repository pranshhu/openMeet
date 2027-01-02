# Recordings

[README](../README.md) · [Guide](GUIDE.md) · **Recordings** · [Self-hosting](SELF-HOSTING.md)

The files of a take, what to do with them, and how to get a take back after a crash.

## What lands on disk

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
   Or run the one program command (`program` in `sync.json`, the last row under **Commands
   for ffmpeg**, for a take with two or more people): it writes a single `_program.mp4` with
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
   **Save to \<folder>** in the in-call notice, and the file lands in the recording folder as
   `backup_<name>_<camera|audio|screen>_<UTC start>.<ext>` (`_2`, `_3` when that name is taken; a take a guest
   recorded alone is `solo_<name>_<camera|audio>_<UTC start>.<ext>`), with a `.json`
   beside it once its SHA-256 matched. The offsets in `sync_<id>.json` do not apply to it — its own `.json` says how
   to align it. A returned backup with no `.json` beside it did not finish. A guest's backup is not
   safe for good: the guest downloads it, or sends it to the host, soon after the take. The host's own
   backup of a take that was saved without trouble is listed for seven days after the take began, and the first
   lobby opened in that browser after that deletes it. After trouble in the take or a crash it stays until the
   host deletes it. The browser can delete either sooner. Check the files in the folder soon after the take.
   When part of a guest's take did not reach the host while it recorded, that guest's page offers its backup
   by itself as soon as the host ends the take: the host gets the same **Save to \<folder>** question, with no rejoin.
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
   an error, keep it and encode again. Run the pairing, aligned-copy and program commands first:
   they read the WAV. Both commands work on any WAV openMeet wrote, mono or stereo, a
   WAV backup you downloaded included. A master past 4 GiB is an RF64 file, which
   ffmpeg reads in full.
   A returned WAV backup's own `.json` holds the two commands for that file, under `flac`.

## If the host's browser crashes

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
backup in the background and listed in the **Take** panel once it is there; it comes from the host's
own backup, so its camera file can end a few seconds before the reload. If the host presses
**Save what was recorded** instead, the guests' recording stops and each is pointed to the
backup their own browser kept; after a save or a delete from the lobby that happens when the
host next joins the room. **Record** is off until the host has chosen one of the two. When saving stops
part-way at **End & save** itself, because the disk is full or the folder is gone, the call offers
**Save what was recorded** at once, into any folder; **Leave it for later** turns **Record** on again and
keeps the take for the lobby, and keeps as downloads in the tab what only the tab still holds. While a take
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
