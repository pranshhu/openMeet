'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRoom, type CallPhase, type RoomState } from '@/hooks/useRoom';
import { useLeaveGuard } from '@/hooks/use-leave-guard';
import { roomTitle, hiddenTitle, useDocumentTitle } from '@/hooks/use-document-title';
import { isFsAccessSupported } from '@/lib/fs-writer';
import { isRecordingSupported } from '@/lib/recorder';
import { isScreenShareSupported } from '@/lib/screen';
import { holdTakeLock } from '@/lib/take-lock';
import { getHostToken } from '@/lib/host-token';
import { downloadNamesFor } from '@/lib/file-names';
import { isStagePeer } from '@/lib/stage-peers';
import { parseViewLink, viewName } from '@/lib/view-link';
import { hostMessage, type HostMessageKind } from '@/lib/host-message';
import { useCopy } from '@/hooks/use-copy';
import type { MediaBoard } from '@/lib/media-board';
import { firstName, problemWords } from '@/lib/problem';
import { Lobby } from './Lobby';
import { CleanView } from './CleanView';
import { CallStage } from './CallStage';
import { LeftScreen } from './LeftScreen';
import type { IconName } from './Icon';
import { WaitingRoom } from './WaitingRoom';
import { guestBackupLinks } from './guest-backup-links';
import { KnockNotice, knockLabel } from './KnockNotice';
import { PasscodeForm } from './PasscodeForm';
import { StatusScreen } from './StatusScreen';
import { Button } from './ui/Button';
import { Disclosure } from './ui/Disclosure';

// "New", because only this browser holds the host’s claim to this room; "on a computer", because no phone can write to a folder.
const HOST_ELSEWHERE = 'To record, start a new room in Chrome, Edge or Arc on a computer.';

/**
 * Whether this peer may START a recording, and why not if it may not.
 *
 * Only the host can: it owns the disk, so it owns the start and the stop. A
 * guest with its own button could stream into a host with no file open, and
 * those bytes go nowhere. Guests join the recording automatically when the host
 * starts one.
 *
 * The codec check still runs for BOTH roles: a guest that can't encode MP4
 * contributes nothing to the recording, and needs to be told that BEFORE the
 * host presses Record, not discover it afterwards.
 */
export function recordCapability(
  role: string | null,
  producer = false,
  notRecorded = false
): { canRecord: boolean; reason: string | null; blocked: boolean } {
  // The badge in the status bar says that a producer is watching and not recorded.
  if (role === 'producer' || producer) return { canRecord: false, blocked: false, reason: null };
  // A notice over the stage says it; "you’ll be captured automatically" would be false.
  if (notRecorded && role !== 'host') return { canRecord: false, blocked: false, reason: null };
  if (!isRecordingSupported()) {
    return {
      canRecord: false,
      blocked: true,
      reason:
        role === 'host'
          ? HOST_ELSEWHERE
          : 'This browser can’t record MP4. Use a Chromium browser such as Google Chrome.',
    };
  }
  if (role !== 'host') {
    // Say so. A guest that just sees no Record button assumes the app is
    // broken — which is exactly what happened the first time this shipped.
    return {
      canRecord: false,
      blocked: false,
      reason: 'The host starts the recording — you’ll be captured automatically.',
    };
  }
  if (!isFsAccessSupported()) {
    return {
      canRecord: false,
      blocked: true,
      reason: HOST_ELSEWHERE,
    };
  }
  return { canRecord: true, blocked: false, reason: null };
}

/**
 * A producer joins via `?producer=1` on the room link: present to run the
 * session, never recorded, publishing no media of their own.
 */
function isProducerLink(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('producer') === '1';
}

function isPresentLink(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('present') === '1';
}

/** `?audio=1` on the room link: the lobby opens on Microphone only. */
function isAudioLink(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('audio') === '1';
}

/** `?check=1` on the room link: the lobby's preview and checks, with no way into the room. */
function isCheckLink(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('check') === '1';
}

/** `?solo=1` on the room link: a guest records alone into their own browser, with no way into the room. */
function isSoloLink(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('solo') === '1';
}

/** The screens that end a visit keep their own words on a view page too. */
const ENDED_PHASES: readonly string[] = ['not-found', 'full', 'replaced', 'removed', 'refused', 'error', 'left'];

/** Download links for files this tab holds only as links in memory. */
export function FileLinks({
  files,
  onDownload,
}: {
  files: readonly { url: string; name: string; label: string }[];
  onDownload?: ((url: string) => void) | undefined;
}) {
  return (
    <div className="mt-2 flex flex-wrap justify-center gap-x-5">
      {files.map(({ url, name, label }) => (
        <a
          key={url}
          href={url}
          download={name}
          onClick={() => onDownload?.(url)}
          className="inline-flex min-h-11 items-center rounded-sm text-[0.9375rem] font-medium text-link underline underline-offset-2"
        >
          {label}
        </a>
      ))}
    </div>
  );
}

/** The files this tab can still give after the call, and whether one of a guest's is nowhere else. */
export function tabFiles(slug: string, state: RoomState, place: 'left' | 'removed') {
  const { role, localName } = state;
  const take = state.takes[state.takes.length - 1]?.take;
  const names = downloadNamesFor({ room: slug, take, localName, role });
  // After a take that failed they are still those of the one before it.
  const report = downloadNamesFor({ room: slug, take: state.reportTake ?? take, localName, role });
  const links = guestBackupLinks({ ...state, take, place: place === 'left' ? 'left' : 'call', room: slug });
  const files = [
    ...(place === 'left'
      ? [
          { url: state.syncReportUrl, name: report.sync, label: 'sync.json' },
          { url: state.chaptersUrl, name: report.chapters, label: 'chapters.txt' },
          { url: state.backupBlobUrl, name: names.backup, label: 'Backup video' },
          { url: state.wavBackupBlobUrl, name: names.wav, label: 'Backup audio (WAV)' },
        ]
      : [
          { url: state.backupBlobUrl, name: names.backup, label: 'Download your backup' },
          { url: state.wavBackupBlobUrl, name: names.wav, label: 'Download your WAV backup' },
        ]),
    ...links,
  ].flatMap(({ url, name, label }) => (url ? [{ url, name, label }] : []));
  return { files, anyTabOnly: [...(state.lastTakeBackups ?? []), ...links].some((f) => f.tabOnly) };
}

const MAYBE_ONLY_IN_THIS_TAB = 'Some of these files may exist only in this tab. Download them before you leave.';
const ONLY_IN_THIS_TAB = 'Download these before you close this tab — they exist only here.';
const IN_THIS_BROWSER =
  'Your backup copies are in this browser, which can delete them. Download them now, or soon from the lobby of a normal room link.';

/** The words over a person's own files: the warning given while one may be nowhere but in this tab, else where they are. */
const keptWords = (state: RoomState, anyTabOnly: boolean, warning: string) =>
  state.heldInTab || anyTabOnly
    ? warning
    : state.role === 'host'
      ? 'You can download these before you leave.'
      : IN_THIS_BROWSER;

/** The files this tab holds, under the words of a screen that ends the visit; nothing when it holds none. */
function endScreenFiles(slug: string, state: RoomState, markBackupDownloaded: (url: string) => void) {
  const { files, anyTabOnly } = tabFiles(slug, state, 'left');
  if (files.length === 0) return null;
  return (
    <>
      <p className="mt-3">{keptWords(state, anyTabOnly, MAYBE_ONLY_IN_THIS_TAB)}</p>
      <FileLinks files={files} onDownload={markBackupDownloaded} />
    </>
  );
}

/** What a refused person reads, by the reason the Room gave, and which message for the host goes with it. */
const REFUSALS: Record<
  'locked' | 'refused' | 'busy' | 'passcode' | 'other',
  { title: string; text: ReactNode; icon: IconName; message: HostMessageKind }
> = {
  locked: {
    title: 'This room is locked',
    text: (
      <>
        The host isn’t letting anyone new in right now. <br />
        Ask them to unlock it, then try again.
      </>
    ),
    icon: 'lock',
    message: 'locked',
  },
  // Its text is the name the person asked with.
  refused: { title: 'The host didn’t let you in', text: null, icon: 'person_off', message: 'door' },
  busy: {
    title: 'Too many people are waiting',
    text: 'The room’s waiting list is full. Try again in a minute.',
    icon: 'hourglass_empty',
    message: 'door',
  },
  passcode: {
    title: 'Too many wrong tries',
    text: 'Ask the host to send the passcode again, then try once more.',
    icon: 'key',
    message: 'locked-out',
  },
  other: {
    title: 'You can’t join this room right now',
    text: 'Ask the host, then try again.',
    icon: 'error',
    message: 'door',
  },
};

const COPY_MESSAGE = 'Copy a message for the host';

/** The row under a door that stayed closed. With no message, Try again leads. */
function DoorActions({ message }: { message: string | null }): ReactNode {
  const { state, copy } = useCopy();
  return (
    <>
      <div className="flex flex-wrap justify-center gap-2">
        {message && (
          <div className="grid *:[grid-area:1/1]">
            {/* The longest words hold the place, so no button moves under the finger that pressed. */}
            {state !== 'idle' && (
              <div aria-hidden="true" className="invisible">
                <Button size="lg" icon="content_copy">
                  {COPY_MESSAGE}
                </Button>
              </div>
            )}
            <Button size="lg" icon="content_copy" onClick={() => void copy(message)}>
              {state === 'copied' ? 'Copied' : state === 'failed' ? 'Couldn’t copy' : COPY_MESSAGE}
            </Button>
          </div>
        )}
        <Button kind={message ? 'ghost' : 'primary'} size="lg" onClick={() => window.location.reload()}>
          Try again
        </Button>
      </div>
      <Button kind="link" quiet href="/">
        Leave
      </Button>
    </>
  );
}

export function RoomView({ slug }: { slug: string }) {
  const {
    state, join, leave, setMic, setCam, switchCamera, switchMic, sendChat, setPeerRecorded, toggleScreenShare,
    mutePeer, askPeer, dismissHelpAsk, restartConnection, removePeer, setRoomAccess, sendPasscode, admitPeer,
    chooseFolder, recordWithCountdown, cancelCountdown, endRecording, addMarker, noteMarker, openMediaBoard, newTake, discardTake, readLoad,
    sendScript, dismissIncomingScript,
    readTrackHealth, readOwnShare, markTakeTrouble, setLowPower, acceptBackups, declineBackups, dismissBackup, stopBackup, sendBackups,
    markBackupDownloaded,
    resumeRecording, saveRecordingFromCall, leaveRecordingForLater, dismissTakeNotice, setIncomingVideoOff, setHandRaised, sendReaction,
    declineFiles, sendFile,
    setSendLater,
    dismissSendLaterRefused,
  } = useRoom(slug);
  // The numbers this page gave people under To. Held here because the call
  // screen is unmounted while everyone else is away and the chat lines are
  // not: a line kept from before must still show the number it showed.
  const [chatNumbers] = useState(() => new Map<string, number>());
  // The waiting screen and the call each draw a KnockNotice: one set, so a guest still waiting is not said twice.
  const [heardKnocks] = useState(() => new Set<string>());
  // Who the next chat message is for, held here for the same reason: a
  // person chosen before everyone left is still the choice when the call
  // screen is back, or a message written for them would go to everyone.
  const [chatTo, setChatTo] = useState('');
  const [chatDraft, setChatDraft] = useState('');
  // The only other person when the text was typed. Once they are gone it stays theirs until the writer chooses: the next
  // person to join must not get it unseen. Here, because the call screen is unmounted while everyone else is away.
  const [typedFor, setTypedFor] = useState('');
  const typing = !chatTo && chatDraft.trim() !== '';
  const people = typing ? state.remotePeers.filter((p) => !p.companion) : [];
  const nextFor = typing ? typedFor || (people.length === 1 ? people[0]!.peerId : '') : '';
  if (nextFor !== typedFor) setTypedFor(nextFor);
  else if (typedFor && !people.some((p) => p.peerId === typedFor)) setChatTo(typedFor);
  // A take ran in this room: held here, not in the call screen, which is away while everyone else is.
  const [afterTake, setAfterTake] = useState(false);
  if (!afterTake && (state.peerRecording || state.phase === 'recording')) setAfterTake(true);
  // Whether this page ever got past the door: who leaves before that reads other words.
  const [wasInCall, setWasInCall] = useState(false);
  if (!wasInCall && ['in-call', 'recording', 'finalizing', 'done'].includes(state.phase)) setWasInCall(true);
  // The first word of the name of the last host seen: the words after a take still say it once the host is gone.
  const [hostName, setHostName] = useState<string | null>(null);
  const host = state.remotePeers?.find((p) => p.role === 'host');
  const nameNow = host ? firstName(host.name ?? '') || null : hostName;
  if (nameNow !== hostName) setHostName(nameNow);
  // The host removed this guest during a take. The save that Leave makes takes that reason back, and the page after it needs it.
  const [removedInTake, setRemovedInTake] = useState(false);
  if (!removedInTake && state.recordingReason === 'removed') setRemovedInTake(true);
  // The media board this page made, held here for the same reason: a board
  // made before everyone left is still in the mix when the call screen is
  // back, so showing it again is not making it during a take.
  const [board, setBoard] = useState<MediaBoard | null>(null);
  const producer = isProducerLink();
  const present = isPresentLink();
  const check = isCheckLink();
  const audio = isAudioLink();
  const solo = isSoloLink();
  const record = recordCapability(state.role, producer, state.notRecorded);
  // `?view=` makes this page a view of one person: it joins by itself, asks for
  // no camera or microphone, and ignores the flags above.
  const [view] = useState(() => (typeof window === 'undefined' ? null : parseViewLink(window.location.search)));
  // Once per page load: a view that left the room is not sent back in, and
  // StrictMode runs this effect twice in development.
  const viewJoined = useRef(false);
  useEffect(() => {
    if (!view || view.kind === 'incomplete' || state.phase !== 'lobby' || viewJoined.current) return;
    viewJoined.current = true;
    void join(new MediaStream(), viewName(view), true);
  }, [view, state.phase, join]);
  // A host who went on without anyone else. Kept while this tab stays in the
  // room: the call screen then stays up while they are alone, while someone
  // connects and after everyone has left.
  const [alone, setAlone] = useState(false);
  // A closed tab loses the take it is recording or saving, and any file of any
  // take that exists only in this tab (`heldInTab`), also after a leave: Rejoin
  // reloads. Closing also takes back a backup the host has not saved yet.
  const backupWaiting =
    state.role !== 'host' &&
    (state.backupTransfers ?? []).some(
      (t) => t.kind !== 'file' && (t.status === 'offered' || t.status === 'active' || t.status === 'stalled')
    );
  useLeaveGuard(state.phase === 'recording' || state.phase === 'finalizing' || state.heldInTab || backupWaiting);

  // A second tab in this browser would take the host seat from under a live
  // take. This tab holds the room's take lock for as long as its take is, so
  // that tab's lobby can ask first. Resuming or saving an interrupted take
  // counts from the click: until it ends, that take's crash copy is this tab's
  // to work on, and another tab's lobby must not list it.
  const hostTakeLive =
    state.role === 'host' &&
    (state.phase === 'recording' || state.phase === 'finalizing' || state.recoveryBusy);
  useEffect(() => (hostTakeLive ? holdTakeLock(slug) : undefined), [hostTakeLive, slug]);

  const [unread, setUnread] = useState(0);
  const base = roomTitle(state.phase, slug);
  useDocumentTitle(
    base,
    hiddenTitle({
      base,
      recording: state.phase === 'recording' || state.phase === 'finalizing',
      unread,
      knocks: ENDED_PHASES.includes(state.phase) ? [] : (state.access?.waiting.map(knockLabel) ?? []),
    })
  );

  // The Room gives a role only once it seats this tab: until then the page goes by its link, and while
  // connecting also by the host's key in this browser. A present-only page and one at the door joined as a guest.
  // Drawing only: an old key gives no rights, which all go by `state.role`.
  const waitingRole =
    state.role ??
    (producer
      ? 'producer'
      : !state.companion && !state.door && getHostToken(slug, { promote: false })
        ? 'host'
        : 'guest');
  // Never the query, or a producer or view link is handed on. A view link runs in OBS and asks nobody.
  const messageForHost = (kind: HostMessageKind) =>
    view ? null : hostMessage(kind, state.localName, `${location.origin}${location.pathname}`);

  if (view && !ENDED_PHASES.includes(state.phase)) {
    return (
      <CleanView
        link={view}
        peers={state.remotePeers}
        screens={state.remoteScreens}
        door={state.door}
        onPasscode={sendPasscode}
      />
    );
  }
  if (state.phase === 'checking') {
    return <StatusScreen spinner>Checking room…</StatusScreen>;
  }
  if (state.phase === 'not-found') {
    return (
      <StatusScreen title="This room link doesn’t work" icon="link_off" action="Go to openMeet" href="/">
        It may have expired after 30 days without use, or part of the link is missing. Check you copied the whole
        link, or ask for a new one.
        {endScreenFiles(slug, state, markBackupDownloaded)}
      </StatusScreen>
    );
  }
  if (state.phase === 'full') {
    return (
      <StatusScreen
        title="The room is full right now"
        icon="people"
        actions={<DoorActions message={messageForHost('full')} />}
      >
        Ask the host to make space, then try again.
        {endScreenFiles(slug, state, markBackupDownloaded)}
      </StatusScreen>
    );
  }
  if (state.phase === 'replaced') {
    const { files, anyTabOnly } = tabFiles(slug, state, 'left');
    return (
      <StatusScreen
        title="This call is open in another tab or device"
        icon="tab"
        actions={
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="lg" href="/">
              Back to home
            </Button>
            <Button kind="ghost" size="lg" onClick={() => window.location.reload()}>
              Use this tab instead
            </Button>
          </div>
        }
      >
        <div role="alert" className="flex flex-col gap-3">
          <p>{files.length > 0 ? keptWords(state, anyTabOnly, MAYBE_ONLY_IN_THIS_TAB) : 'You can close this tab.'}</p>
          <p>
            Using this tab instead disconnects the other one. If it’s recording, press End &amp; save there first.
          </p>
        </div>
        {files.length > 0 && <FileLinks files={files} onDownload={markBackupDownloaded} />}
      </StatusScreen>
    );
  }
  if (state.phase === 'removed') {
    // The backup of a recording this tab saved is a link held in memory, and
    // Back to the lobby reloads the page.
    const { files, anyTabOnly } = tabFiles(slug, state, 'removed');
    const [first, ...others] = files;
    return (
      <StatusScreen
        title="The host removed you from this call"
        icon="person_remove"
        action="Back to the lobby"
        secondary={{ label: 'Back to home', href: '/' }}
        actions={
          first && (
            <>
              <div className="flex flex-wrap justify-center gap-2">
                <Button
                  size="lg"
                  icon="download"
                  href={first.url}
                  download={first.name}
                  onClick={() => markBackupDownloaded(first.url)}
                >
                  Download my copy
                </Button>
                <Button kind="ghost" size="lg" href="/">
                  Back to home
                </Button>
              </div>
              {others.length > 0 && <FileLinks files={others} onDownload={markBackupDownloaded} />}
              <Button kind="link" quiet onClick={() => window.location.reload()}>
                Back to the lobby
              </Button>
            </>
          )
        }
      >
        <div role="alert" className="flex flex-col gap-3">
          <p>This tab can’t rejoin until the call has ended.</p>
          <p>
            {first
              ? anyTabOnly
                ? ONLY_IN_THIS_TAB
                : IN_THIS_BROWSER
              : state.companion
                ? 'If your screen was recorded, its backup may be in this browser. The normal room link’s lobby lists it.'
                : 'If you were being recorded, your safety copy stays in this browser. The lobby lists it.'}
          </p>
          {/* The title alone: the lines above say where the copy is. */}
          {state.recordingError && state.recordingReason && (
            <p className="text-fg">
              {/* A title that is a whole sentence has its full stop. */}
              {`${
                problemWords({
                  reason: state.recordingReason,
                  raw: state.recordingError,
                  role: state.role,
                  recording: false,
                  who: null,
                  hostName: null,
                  folderName: null,
                  safeCopy: state.safeCopy,
                }).title.replace(/\.$/, '')
              }.`}
            </p>
          )}
        </div>
      </StatusScreen>
    );
  }
  if (state.phase === 'refused') {
    const { title, text, icon, message } = (state.refusal && REFUSALS[state.refusal]) || REFUSALS.other;
    return (
      <StatusScreen title={title} icon={icon} actions={<DoorActions message={messageForHost(message)} />}>
        {text}
        {state.refusal === 'refused' && !view && (
          <span className="wrap-anywhere">
            You asked to join as <bdi>{state.localName}</bdi>.
          </span>
        )}
        {endScreenFiles(slug, state, markBackupDownloaded)}
      </StatusScreen>
    );
  }
  if (state.phase === 'error' && state.connectFailed) {
    return (
      <StatusScreen
        title="We couldn’t connect you to the call"
        icon="wifi_off"
        actions={
          <>
            <DoorActions message={null} />
            <Disclosure title="Details">
              <p className="text-left text-sm/5 text-fg-2">{state.error}</p>
            </Disclosure>
          </>
        }
      >
        This often happens on work or school Wi-Fi. <br />
        Try a phone hotspot or another network.
      </StatusScreen>
    );
  }
  if (state.phase === 'error') {
    return (
      <StatusScreen title="Can’t reach openMeet" icon="cloud_off" action="Try again">
        <div role="alert">
          <p>Check your connection. If it’s working, openMeet may be down for a moment.</p>
        </div>
      </StatusScreen>
    );
  }
  const folder = { name: state.folderName ?? null, refused: state.folderRefused, choose: chooseFolder };
  if (state.phase === 'lobby') {
    return (
      <Lobby
        slug={slug}
        producer={producer}
        present={present}
        checkOnly={check || solo}
        solo={solo}
        audio={audio}
        folder={folder}
        onSendBackups={sendBackups}
        onJoin={(stream, name, asCompanion, screenStream, stereo) =>
          void join(stream, name, producer, asCompanion, screenStream, stereo)
        }
      />
    );
  }
  // A present-only device has no camera: confirm the screen it picked is what
  // people will see, while it is still sharing one.
  const companionNote = state.companion && state.screenSharing
    ? 'You’re presenting from this device. Your screen appears for everyone once they’re connected.'
    : undefined;
  // A guest waiting alone has nothing else to do but keep the tab open; say so
  // while the backup is still only offered.
  const offeredNote =
    state.role !== 'host' &&
    (state.backupTransfers ?? []).some((t) => t.kind !== 'file' && t.status === 'offered')
      ? 'Your backup is offered to the host as soon as they join. Keep this tab open.'
      : undefined;
  // A host in a browser that can record, and not on a present-only device, may
  // go on to the call screen without waiting for anyone: Record is there.
  const savesHere = record.canRecord && !state.companion;
  const goAlone = savesHere ? { onContinueAlone: () => setAlone(true) } : {};
  // A host who is alone still answers the people at the door, says who can join
  // and picks the folder.
  const hostAccess = {
    ...(savesHere ? { folder } : {}),
    ...(state.role === 'host' && state.access
      ? {
          access: state.access,
          onAccess: setRoomAccess,
          notices: state.access.waiting.length > 0 && (
            <KnockNotice role={state.role} waiting={state.access.waiting} onAdmit={admitPeer} heard={heardKnocks} />
          ),
        }
      : {}),
  };
  // The room asks for a passcode before it seats anyone: one field, and no
  // spinner, as nothing is connecting yet.
  if (
    (state.door === 'passcode' || state.door === 'wrong-passcode') &&
    (state.phase === 'connecting' || state.phase === 'waiting' || state.phase === 'peer-left')
  ) {
    return (
      <WaitingRoom
        role={waitingRole}
        afterTake={afterTake}
        recording={state.peerRecording}
        localStream={state.localStream}
        localName={state.localName}
        onLeave={leave}
        onToggleMic={setMic}
        onToggleCam={setCam}
        camAfterShare={state.camAfterShare}
        title="Enter the room passcode"
        note="The host gave you this with the link."
        extra={<PasscodeForm wrong={state.door === 'wrong-passcode'} onSubmit={sendPasscode} />}
      />
    );
  }
  // The Room has the join and the host has not answered it: nothing is
  // connecting, so no spinner.
  if (
    state.door === 'waiting' &&
    (state.phase === 'connecting' || state.phase === 'waiting' || state.phase === 'peer-left')
  ) {
    return (
      <WaitingRoom
        role={waitingRole}
        afterTake={afterTake}
        recording={state.peerRecording}
        localStream={state.localStream}
        localName={state.localName}
        onLeave={leave}
        onToggleMic={setMic}
        onToggleCam={setCam}
        camAfterShare={state.camAfterShare}
        waitingFor="let-in"
      />
    );
  }
  if (state.phase === 'waiting' && !alone) {
    const note = companionNote ?? offeredNote;
    return (
      <WaitingRoom
        role={waitingRole}
        afterTake={afterTake}
        recording={state.peerRecording}
        localStream={state.localStream}
        localName={state.localName}
        onLeave={leave}
        onToggleMic={setMic}
        onToggleCam={setCam}
        camAfterShare={state.camAfterShare}
        {...(note ? { note } : {})}
        {...goAlone}
        {...hostAccess}
        waitingFor={waitingRole === 'host' ? undefined : 'host'}
      />
    );
  }
  if (state.phase === 'connecting' && !alone) {
    // The same dark room as waiting, so a guest arriving doesn't flash a white
    // page; trouble connecting is said here, with Leave still in reach.
    return (
      <WaitingRoom
        role={waitingRole}
        afterTake={afterTake}
        recording={state.peerRecording}
        localStream={state.localStream}
        localName={state.localName}
        onLeave={leave}
        onToggleMic={setMic}
        onToggleCam={setCam}
        camAfterShare={state.camAfterShare}
        busy
        title={`Connecting to ${slug}…`}
        note={
          state.connectionWarning
            ? 'Still trying. This is taking longer than usual.'
            : (companionNote ?? 'Joining the call. This usually takes a few seconds.')
        }
        {...hostAccess}
      />
    );
  }
  if (state.phase === 'peer-left' && !alone) {
    // Still in the room: the camera stays on (and on screen), and the call
    // picks up again by itself when someone joins. Only an empty mesh lands
    // here, so it is everyone, in a group call too.
    return (
      <WaitingRoom
        role={waitingRole}
        afterTake={afterTake}
        recording={state.peerRecording}
        localStream={state.localStream}
        localName={state.localName}
        onLeave={leave}
        onToggleMic={setMic}
        onToggleCam={setCam}
        camAfterShare={state.camAfterShare}
        title="Everyone else left"
        note="You’re still in the room. The call picks up again when someone joins."
        {...goAlone}
        {...hostAccess}
      />
    );
  }
  if (state.phase === 'left') {
    // Leaving mid-take (or from the summary) finalizes the take, but these
    // links live only in this tab's memory. Offer them before Rejoin, whose
    // reload would lose them.
    const { files } = tabFiles(slug, state, 'left');
    // Join again reloads, which would drop a file, so a tab that holds one keeps the words of the call.
    if (!wasInCall && waitingRole !== 'host' && files.length === 0) {
      return (
        <StatusScreen
          title="You left the waiting room"
          icon="meeting_room"
          actions={
            <div className="flex flex-wrap justify-center gap-2">
              <Button size="lg" onClick={() => window.location.reload()}>
                Join again
              </Button>
              <Button kind="ghost" size="lg" href="/">
                Back to home
              </Button>
            </div>
          }
        >
          {waitingRole === 'producer' || state.companion
            ? 'You can close this tab.'
            : 'Your camera and microphone are off.'}
        </StatusScreen>
      );
    }
    return (
      <LeftScreen
        slug={slug}
        state={removedInTake ? { ...state, recordingReason: 'removed' } : state}
        hostName={hostName}
        onDownload={markBackupDownloaded}
      />
    );
  }

  // Only a host who went on alone gets here without a call. The call screen
  // then shows as it does before a take.
  const callPhase: CallPhase =
    state.phase === 'waiting' || state.phase === 'connecting' || state.phase === 'peer-left'
      ? 'in-call'
      : (state.phase as CallPhase);
  return (
    <CallStage
      slug={slug}
      role={state.role}
      companion={state.companion}
      phase={callPhase}
      take={state.take}
      takeStartedAt={state.takeStartedAt}
      afterTake={afterTake}
      localStream={state.localStream}
      remoteStream={state.remoteStream}
      remotePeers={state.remotePeers}
      leftInTake={state.leftInTake}
      remoteScreens={state.remoteScreens}
      remoteScreenStream={state.remoteScreenStream}
      localScreenStream={state.localScreenStream}
      localName={state.localName}
      peerName={state.remotePeers.find(isStagePeer)?.name ?? null}
      hostName={hostName}
      screenSharing={state.screenSharing}
      canRecord={record.canRecord}
      roomRecording={state.peerRecording}
      roomRecordingSeq={state.peerRecordingSeq}
      notRecorded={state.notRecorded}
      capabilities={state.capabilities}
      finalizingGuests={state.finalizingGuests}
      recordBlocked={record.blocked}
      recordUnavailableReason={record.reason}
      messages={state.messages}
      chatNumbers={chatNumbers}
      chatTo={chatTo}
      onChatTo={setChatTo}
      chatDraft={chatDraft}
      onChatDraft={setChatDraft}
      board={board}
      onBoard={setBoard}
      peerPresence={state.remotePeers.find(isStagePeer)?.presence ?? null}
      screenShareSupported={isScreenShareSupported()}
      backupUrl={state.backupBlobUrl}
      wavBackupUrl={state.wavBackupBlobUrl}
      links={state.links}
      recordingError={state.recordingError}
      recordingReason={state.recordingReason}
      recordingWho={state.recordingWho}
      recordingFolder={state.recordingFolder}
      unrecordedScreens={state.unrecordedScreens}
      micWarning={state.micWarning}
      resumeOffer={state.resumeOffer}
      takeNotice={state.takeNotice}
      onDismissTakeNotice={dismissTakeNotice}
      onResumeRecording={() => void resumeRecording()}
      onSaveRecording={() => void saveRecordingFromCall()}
      onLeaveForLater={leaveRecordingForLater}
      safeCopy={state.safeCopy}
      recoveryBusy={state.recoveryBusy}
      countdownEndsAt={state.countdownEndsAt}
      syncReportUrl={state.syncReportUrl}
      sidecarFiles={state.sidecarFiles}
      lastTakeBackups={state.lastTakeBackups}
      earlierTakeBackups={state.earlierTakeBackups}
      onBackupDownloaded={markBackupDownloaded}
      lastTakeRecorded={state.lastTakeRecorded}
      readLoad={readLoad}
      readTrackHealth={readTrackHealth}
      readOwnShare={readOwnShare}
      onTakeTrouble={markTakeTrouble}
      lowPower={state.lowPower}
      unprotectedRecording={state.unprotectedRecording}
      quietProblems={state.quietProblems}
      onDismissSendLaterRefused={dismissSendLaterRefused}
      onSetLowPower={setLowPower}
      incomingVideoOff={state.incomingVideoOff}
      onSetIncomingVideoOff={setIncomingVideoOff}
      sendLater={state.sendLater}
      onSetSendLater={setSendLater}
      handRaised={state.handRaised}
      onSetHandRaised={setHandRaised}
      reactions={state.reactions}
      onReact={sendReaction}
      onToggleMic={setMic}
      onToggleCam={setCam}
      camAfterShare={state.camAfterShare}
      onMark={addMarker}
      onNoteMarker={noteMarker}
      markerCount={state.markers.length}
      chaptersUrl={state.chaptersUrl}
      summary={state.summary}
      takes={state.takes}
      onNewTake={() => {
        // With nobody else here the next take is the host's alone, and it
        // belongs on this screen, count included.
        if (!state.remoteStream) setAlone(true);
        newTake();
      }}
      onDiscardTake={discardTake}
      onOpenMediaBoard={openMediaBoard}
      folderName={state.folderName}
      onChooseFolder={chooseFolder}
      onRecord={() => void recordWithCountdown()}
      onCancelCountdown={cancelCountdown}
      onEnd={() => void endRecording()}
      onLeave={leave}
      onSendChat={sendChat}
      incomingScript={state.incomingScript}
      look={state.look}
      onSendScript={sendScript}
      onDismissScript={dismissIncomingScript}
      onSetPeerRecorded={setPeerRecorded}
      hostMuted={state.hostMuted}
      helpAsk={state.helpAsk}
      onRestartConnection={restartConnection}
      onDismissHelpAsk={dismissHelpAsk}
      onMutePeer={mutePeer}
      onAskPeer={askPeer}
      onRemovePeer={removePeer}
      roomAccess={state.access}
      onRoomAccess={setRoomAccess}
      onAdmit={admitPeer}
      heardKnocks={heardKnocks}
      onUnread={setUnread}
      onToggleScreen={(source) => toggleScreenShare(source)}
      presentingRearCamera={state.presentingRearCamera ?? false}
      slides={state.slides}
      onSwitchMic={switchMic}
      onSwitchCamera={switchCamera}
      activeMicId={state.activeMicId}
      activeCamId={state.activeCamId}
      backupTransfers={state.backupTransfers}
      backupUnsent={state.backupUnsent}
      backupQueued={state.backupQueued}
      onAcceptBackups={() => void acceptBackups()}
      onDeclineBackups={declineBackups}
      onDismissBackup={dismissBackup}
      onStopBackup={stopBackup}
      onAcceptFiles={(shown) => void acceptBackups(shown)}
      onDeclineFiles={declineFiles}
      onSendFile={state.role !== 'host' ? sendFile : undefined}
      {...(state.isFallbackMedia !== undefined ? { isFallbackMedia: state.isFallbackMedia } : {})}
    />
  );
}
