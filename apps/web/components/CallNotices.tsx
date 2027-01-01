'use client';

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import type { HelpAsk as HelpAskCode, Role, WaitingPerson } from '@openmeet/protocol';
import type { BackupTransfer } from '@/hooks/backup-return';
import { useCopy, type CopyState } from '@/hooks/use-copy';
import { formatHiddenDuration } from '@/hooks/use-take-guard';
import { reachedHost, type CallPhase, type RoomState } from '@/hooks/useRoom';
import { announce } from '@/lib/announce';
import { hostMessage } from '@/lib/host-message';
import { asksToKeepTake, firstName, isQuiet, problemWords, shortNames, unrecordedScreenLine, type ProblemReason, type ProblemWho, type QuietProblems } from '@/lib/problem';
import { MIC_WARNING_TEXT, type MicWarning } from '@/lib/mic-watch';
import { isPhone } from '@/lib/switchable-media';
import type { TakeEntry } from '@/lib/take-words';
import { BackupNotice, downloadCopy } from './BackupNotice';
import { FileNotice } from './FileNotice';
import { isolate } from './isolate';
import { HelpAsk } from './HelpAsk';
import { KnockNotice } from './KnockNotice';
import { NOTICE_MS, RecordingNotice } from './RecordingNotice';
import { Notice, type NoticeActions } from './ui/Notice';
import { NoticeTray } from './ui/NoticeTray';

/** The text of the one offer that is drawn: it says why Record is off. */
export const OFFER_TEXT_ID = 'take-offer-text';
const RECORD_IS_OFF = 'Record is off until you choose.';

/** What the red notice about a problem says now, and the alarm with it. Null while there is none to draw. */
export function drawnProblem({
  phase,
  resumeOffer,
  recordingError,
  recordingReason,
  guestInTake,
  ownCopy,
  onSaveMine,
  backupUnsent,
  backupTransfers,
  ...rest
}: {
  phase: CallPhase;
  resumeOffer?: RoomState['resumeOffer'] | undefined;
  recordingError: string | null;
  recordingReason: ProblemReason | null;
} & Pick<CallNoticesProps, 'guestInTake' | 'ownCopy' | 'onSaveMine' | 'backupUnsent' | 'backupTransfers'> &
  Omit<Parameters<typeof problemWords>[0], 'reason' | 'raw'>): { title: string; text?: string | undefined } | null {
  if (!recordingError || isQuiet(recordingReason)) return null;
  const over = phase === 'finalizing' || phase === 'done';
  // Both ask for End & save, which only a running take has. Before one they say why it did not go on.
  const inTake = recordingReason === 'disk-full' || recordingReason === 'folder-lost';
  if (inTake && over) return null;
  // After End & save there is nothing left to keep.
  if (phase === 'done' && asksToKeepTake(recordingReason)) return null;
  // The host has saved every copy of it since.
  const notThere = recordingReason === 'not-reaching-host' || recordingReason === 'send-failed';
  if (phase === 'done' && notThere && reachedHost({ backupUnsent, backupTransfers })) return null;
  if (recordingReason === 'save-failed' && resumeOffer?.failed) return null;
  if (!recordingReason || (inTake && phase !== 'recording')) return { title: recordingError };
  const recording = recordingReason === 'disk-full' ? rest.recording : phase === 'recording';
  const { title, text } = problemWords({ ...rest, recording, reason: recordingReason, raw: recordingError });
  // The words ask for a press, and the button for it is not on this page.
  const savesHere = recordingReason === 'disconnected' || recordingReason === 'removed';
  if (rest.role === 'guest' && ((savesHere && !onSaveMine) || (recordingReason === 'send-failed' && !ownCopy))) return { title };
  return { title, text: recordingReason === 'own-tracks' && guestInTake ? `${text} The guests’ files are not affected.` : text };
}

/** The words of an offer to save a take, or to go on with it. */
export function offerWords(offer: NonNullable<RoomState['resumeOffer']>): { title: string; text: string } {
  return offer.failed
    ? {
        title: 'Saving stopped part-way',
        text: `${
          offer.tabOnly
            ? 'Some of your recording exists only in this tab. Keep this tab open.'
            : 'Your recording is still kept in this browser.'
        } ${RECORD_IS_OFF}`,
      }
    : { title: 'Recording was interrupted', text: `This browser still has Take ${offer.take}. ${RECORD_IS_OFF}` };
}

const ASKED_MS = 8000;
/** "May": phones and their browsers differ. */
const PHONE_AWAY = {
  title: 'Keep this tab in front',
  text: 'Your phone may stop recording while openMeet is in the background.',
};

const TRY_ANOTHER_NETWORK = 'This often happens on work or school Wi-Fi. Try a phone hotspot or another network.';
/** For the host, who can have one set up. */
const NO_RELAY = 'This server has no relay (TURN).';

const copyLabel = (state: CopyState, idle: string) =>
  state === 'copied' ? 'Copied' : state === 'failed' ? 'Couldn’t copy' : idle;

/** "Sam, Ana and Leo". */
export const LIST = new Intl.ListFormat('en-GB');
/** What people are called in a list: several by their first names, where those differ. */
export const called = (names: readonly string[], short = names.length > 1): string[] =>
  (short ? shortNames(names) : names).map((name, i) => name.trim() || (i > 0 ? 'a guest' : 'A guest'));

/** Who stands in `raisedNames` for a person without a name. */
const NAMELESS = 'A guest';

export interface CallNoticesProps {
  /** The preview of a chat message, on a phone. */
  preview?: ReactNode;
  /** On a phone an open panel hides the bar. */
  covered: boolean;
  chatSheet?: boolean | undefined;
  role: Role | null;
  phase: CallPhase;
  /** The name of the person at this page. */
  localName: string;
  companion?: boolean | undefined;
  canRecord: boolean;
  recordBlocked: boolean;
  recordUnavailableReason: string | null;
  roomRecording: boolean;
  roomRecordingSeq?: number | undefined;
  notRecorded?: boolean | undefined;
  notRecordedNames: readonly string[];
  unrecordable: readonly string[];
  hostName: string | null;
  folderName?: string | null | undefined;
  hostMuted: boolean;
  onUnmute: () => void;
  helpAsk: HelpAskCode | null;
  onRestartConnection?: (() => void) | undefined;
  onChooseDevice: (device: 'microphone' | 'camera') => void;
  onDismissHelpAsk?: (() => void) | undefined;
  hiddenMs: number | null;
  onDismissBackgroundNote: () => void;
  batteryPercent: number | null;
  /** A crash of this browser would lose the take, or a part of it. */
  unprotectedRecording: boolean;
  resumeOffer?: RoomState['resumeOffer'] | undefined;
  recoveryBusy: boolean;
  onResumeRecording?: (() => void) | undefined;
  onSaveRecording?: (() => void) | undefined;
  onLeaveForLater?: (() => void) | undefined;
  takeNotice?: RoomState['takeNotice'] | undefined;
  onDismissTakeNotice?: (() => void) | undefined;
  micNote: MicWarning | null;
  onDismissMicNote: () => void;
  overloaded: boolean;
  lowPower: boolean;
  onSetLowPower?: ((on: boolean) => void) | undefined;
  incomingVideoOff: boolean;
  onSetIncomingVideoOff?: ((off: boolean) => void) | undefined;
  sendLater: boolean;
  sendLaterOffered: boolean;
  recordingError: string | null;
  recordingReason: ProblemReason | null;
  recordingWho: ProblemWho | null;
  recordingFolder?: string | null | undefined;
  quietProblems: QuietProblems;
  onDismissSendLaterRefused?: (() => void) | undefined;
  /** A take runs, and at least one of its files has not stopped. */
  recording: boolean;
  safeCopy: boolean;
  /** Host: somebody else is recorded in this take. */
  guestInTake: boolean;
  /** The End & save of the bar. */
  onEnd: () => void;
  /** Guest: the press behind the bar's Stop and save, while the bar has it. */
  onSaveMine?: (() => void) | undefined;
  /** The first copy this tab can give, under the name its link in the bar has. */
  ownCopy: { url: string; name: string } | null;
  onBackupDownloaded?: ((url: string) => void) | undefined;
  /** The failed file itself, when this tab holds it. */
  copyOf: (id: string) => { url: string; name: string } | null;
  unrecordedScreens?: readonly string[] | undefined;
  deviceError: { title: string; text: string } | null;
  onDismissDeviceError: () => void;
  /** Everybody else whose hand is up, by the name on their tile. */
  raisedNames: readonly string[];
  finalizingCopy: string;
  backupTransfers: BackupTransfer[];
  backupUnsent: boolean;
  /** Guest: the take did not all arrive, and its copy was offered to the host. */
  backupQueued: boolean;
  tabOnlyIds?: readonly string[] | undefined;
  /** This tab records or saves a take; `roomRecording` alone does not count. */
  isTakeActive: boolean;
  onAcceptBackups?: (() => void) | undefined;
  onDeclineBackups?: (() => void) | undefined;
  onAcceptFiles?: ((shown: BackupTransfer[]) => void) | undefined;
  onDeclineFiles?: ((shown: BackupTransfer[]) => void) | undefined;
  onDismissBackup?: ((id: string) => void) | undefined;
  onStopBackup?: ((id: string) => void) | undefined;
  takes: readonly TakeEntry[];
  /** Guest, after a take: whether all of this visit's recording is with the host. Null: nothing to say about it. */
  reached: boolean | null;
  /** Guest: where the copies are, 'tab' when one is only here; null without one. While `reached` is false only those of what is missing count. */
  copy: 'browser' | 'tab' | null;
  onOpenCopies?: (() => void) | undefined;
  waiting: WaitingPerson[];
  onAdmit?: ((peerId: string, admit: boolean) => void) | undefined;
  heardKnocks?: Set<string> | undefined;
  /** The People panel is shown and lists who waits. */
  knocksListed?: boolean | undefined;
  /** Everybody whose connection cannot be made. `recording` is what becomes of this guest's own recording meanwhile. */
  blocked: readonly { peerId: string; name: string; cause: 'relay' | 'no-relay' | 'negotiation'; recording?: string | undefined }[];
  /** The connection to the host. */
  connection: { title: string; text?: string; red: boolean; onDismiss?: () => void } | null;
  /** Host: the names of those who dropped out of the running take. */
  dropped: { names: readonly string[]; onDismiss: () => void } | null;
  /** Host: whose recording has not arrived for the longest. */
  behind: { peerId: string; name: string; seconds: number } | null;
  onAskRestart?: ((peerId: string) => void) | undefined;
  /** What the last press of Marker came to. A new `seq` shows it, says it and starts its time again. */
  marked: { seq: number; title: ReactNode; text?: string | undefined; actions?: NoticeActions | undefined } | null;
  onMarkedDone: () => void;
}

/** Every notice of the call. The tray sorts them by kind; within a kind they keep the order they have here. */
export function CallNotices(props: CallNoticesProps): ReactNode {
  const { role, phase, notRecordedNames, helpAsk, resumeOffer, overloaded, lowPower, marked } = props;
  const { recordingError, recordingReason, recordingWho, takeNotice, ownCopy } = props;
  const problemNow = drawnProblem({ ...props, who: recordingWho, folderName: props.folderName ?? null });
  const { connection, dropped, behind, onAskRestart } = props;
  const [asked, setAsked] = useState<{ peerId: string; failed: boolean } | null>(null);
  useEffect(() => {
    if (!asked) return;
    const timer = setTimeout(() => setAsked(null), ASKED_MS);
    return () => clearTimeout(timer);
  }, [asked]);
  const askedNow = asked?.peerId === behind?.peerId ? asked : null;
  function askRestart(peerId: string, name: string) {
    if (askedNow && !askedNow.failed) return;
    // The caller's function says whether the ask went out, which its type does not promise.
    const sent: unknown = onAskRestart?.(peerId);
    if (sent !== false) announce(`Asked ${firstName(name)}`);
    setAsked({ peerId, failed: sent === false });
  }
  const unrecordedScreens = props.unrecordedScreens ?? [];
  const screenLine = unrecordedScreenLine(unrecordedScreens);
  const screenNames = [...unrecordedScreens, ...shortNames(unrecordedScreens)];
  const problemNames = [recordingWho ?? []].flat();
  const address = useCopy();
  const host = props.hostName ?? 'the host';
  const Host = props.hostName ?? 'The host';
  const { hiddenMs, batteryPercent } = props;
  // This person is in the recording of a take, now or in the next one.
  const recorded = role === 'host' ? props.canRecord : role === 'guest' && !props.notRecorded && !props.recordBlocked;
  // Names only: two people of one name are told apart by counting.
  const hands = props.raisedNames.map((name, i) => ({ name, key: `hand:${props.raisedNames.slice(0, i).filter((n) => n === name).length} ${name}` }));
  // What stands while its cause does, and can be sent away. A key goes with its cause, so the next time shows again.
  const standing = new Set([
    ...(batteryPercent !== null ? ['battery'] : []),
    ...(overloaded ? ['struggling'] : []),
    ...(props.hostMuted ? ['muted'] : []),
    // A guest's page records before the connection to the host is there, and its phase says so only then.
    ...(props.unprotectedRecording && (props.isTakeActive || (role === 'guest' && props.roomRecording && !props.notRecorded))
      ? ['unprotected']
      : []),
    ...(props.quietProblems['no-wav'] && phase === 'recording' ? ['no-wav'] : []),
    ...(props.backupQueued &&
    !props.backupUnsent &&
    !props.isTakeActive &&
    !props.roomRecording &&
    props.backupTransfers.some((t) => t.kind !== 'file' && (t.status === 'offered' || t.status === 'active' || t.status === 'stalled'))
      ? ['backupQueued']
      : []),
    ...hands.map((h) => h.key),
  ]);
  const [sentAway, setSentAway] = useState<ReadonlySet<string>>(new Set());
  if ([...sentAway].some((key) => !standing.has(key))) setSentAway(new Set([...sentAway].filter((key) => standing.has(key))));
  const stands = (key: string) => standing.has(key) && !sentAway.has(key);
  const sendAway = (key: string) => () => setSentAway((keys) => new Set(keys).add(key));
  const struggles = stands('struggling');
  // Kept until the next take: what was said of the last one, and how many copies the host had saved when it ended.
  const savedCopies = props.backupTransfers.filter((t) => t.kind !== 'file' && t.status === 'saved').length;
  const [ended, setEnded] = useState({ savedCopies, told: false, warned: false });
  if (phase !== 'done' && (ended.told || ended.warned || ended.savedCopies !== savedCopies)) {
    setEnded({ savedCopies, told: false, warned: false });
  }
  const message = useCopy();
  // Without what follows the path: that part of an address can be private.
  const roomLink = () => location.origin + location.pathname;
  const copyLink = {
    label: copyLabel(address.state, 'Copy link'),
    onClick: () => void address.copy(roomLink()),
  };
  // The error whose details are open: the next one starts closed. With the phase the words before them change, and with
  // them open the whole notice would be read out again.
  const detailsKey = `${phase} ${recordingError}`;
  const [detailsOf, setDetailsOf] = useState<string | null>(null);
  const detailsOpen = detailsOf === detailsKey;
  function problemActions(): NoticeActions | undefined {
    const end = { label: 'End & save', onClick: props.onEnd };
    const details = {
      label: detailsOpen ? 'Hide details' : 'Show details',
      onClick: () => setDetailsOf(detailsOpen ? null : detailsKey),
    };
    if (role === 'guest') {
      switch (recordingReason) {
        case 'disconnected':
        case 'removed':
          return props.onSaveMine && [{ label: 'Save my recording', onClick: props.onSaveMine }];
        case 'send-failed':
          return ownCopy ? [downloadCopy(ownCopy, props.onBackupDownloaded)] : undefined;
        case 'cannot-record':
          return [copyLink];
        case 'failed': {
          const said = recordingError?.replace(/^Recording failed: /, '');
          return [
            {
              label: copyLabel(message.state, `Copy a message for ${props.hostName ?? 'the host'}`),
              onClick: () => void message.copy(hostMessage('went-wrong', props.localName, roomLink(), said)),
            },
          ];
        }
      }
      return undefined;
    }
    switch (recordingReason) {
      case 'disconnected':
      case 'own-tracks':
        return phase === 'recording' ? [end] : undefined;
      case 'failed':
        return phase === 'recording' ? [end, details] : [details];
      case 'guest-failed':
        return [details];
    }
    return undefined;
  }
  const saveRecording = {
    label: 'Save what was recorded',
    onClick: () => props.onSaveRecording?.(),
    disabled: props.recoveryBusy,
  };
  const notAllSaved = takeNotice && (takeNotice.missing.length > 0 || !takeNotice.syncSaved) ? takeNotice : null;
  // Only the take that was saved in part is still here with this offer: an older one can have an offer of its own.
  const partOfOffer = notAllSaved?.take === resumeOffer?.take ? notAllSaved : null;
  const partWords = notAllSaved && {
    title: `Saved ${notAllSaved.saved} of ${notAllSaved.total} file${notAllSaved.total === 1 ? '' : 's'}`,
    text: [
      ...notAllSaved.missing.map((name) => `${name} wasn’t saved.`),
      ...(notAllSaved.syncSaved ? [] : ['The sync file wasn’t saved.']),
      ...(partOfOffer && resumeOffer
        ? [resumeOffer.tabOnly ? offerWords(resumeOffer).text : `This browser still has Take ${partOfOffer.take}. ${RECORD_IS_OFF}`]
        : []),
    ].join(' '),
  };

  return (
    <NoticeTray
      covered={props.covered}
      chatSheet={props.chatSheet}
      last={
        <RecordingNotice
          key={props.roomRecordingSeq ?? 0}
          recording={props.roomRecording}
          role={role}
          companion={props.companion}
          notRecorded={props.notRecorded}
          cannotRecord={role === 'guest' && props.recordBlocked}
          sendLater={props.sendLater && props.sendLaterOffered}
          hostName={props.hostName}
          folderName={props.folderName}
        />
      }
    >
      {props.preview}
      {props.unrecordable.length > 0 && (
        <Notice
          kind="alert"
          title={
            <>
              {'Won’t be recorded: '}
              {props.unrecordable.map((name, i) => (
                <Fragment key={`${i}-${name}`}>
                  {i > 0 && ', '}
                  <bdi>{name}</bdi>
                </Fragment>
              ))}
            </>
          }
          text="Their browser can’t record video. Ask them to open the link in Chrome or Edge."
        />
      )}
      {props.notRecorded && (
        <Notice
          kind="toast"
          title={
            <span className="text-base">
              {props.hostName ? <bdi>{props.hostName}</bdi> : 'The host'} set you as not recorded. Your camera, microphone,
              screen and chat are left out.
            </span>
          }
        />
      )}
      {notRecordedNames.length > 0 && (
        <Notice
          kind="toast"
          title={`${notRecordedNames.join(', ')} ${notRecordedNames.length === 1 ? 'is' : 'are'} not being recorded.`}
        />
      )}
      {stands('muted') && (
        <Notice
          kind="warn"
          title={isolate(`${Host} muted your microphone`, [props.hostName])}
          text={phase === 'recording' ? 'Your recording is silent until you unmute.' : 'Unmute when you want to speak.'}
          actions={[{ label: 'Unmute', onClick: props.onUnmute }]}
          onDismiss={sendAway('muted')}
        />
      )}
      {!props.canRecord &&
        props.recordUnavailableReason &&
        phase === 'in-call' &&
        props.recordBlocked &&
        (role === 'host' ? (
          <Notice
            kind="alert"
            title="This browser can’t save recordings"
            text={props.recordUnavailableReason}
            actions={[
              {
                label: copyLabel(address.state, 'Copy openMeet address'),
                onClick: () => void address.copy(location.origin),
              },
            ]}
          />
        ) : (
          // The error of a recording that could not start says the same.
          recordingReason !== 'cannot-record' && (
            <Notice
              kind="alert"
              {...problemWords({ ...props, role: 'guest', reason: 'cannot-record', raw: '', who: null, folderName: null })}
              actions={[copyLink]}
            />
          )
        ))}
      {hiddenMs !== null && (
        <Notice
          kind="warn"
          {...(isPhone()
            ? PHONE_AWAY
            : { title: `This tab was in the background for ${formatHiddenDuration(hiddenMs)}`, text: 'Keep it in front while recording.' })}
          onDismiss={props.onDismissBackgroundNote}
        />
      )}
      {stands('battery') && (
        <Notice
          kind="warn"
          title={`Battery at ${batteryPercent}% and not charging`}
          text={role === 'host' ? 'Plug in, or end the take soon.' : 'Plug in soon.'}
          onDismiss={sendAway('battery')}
        />
      )}
      {stands('unprotected') && (
        <Notice
          kind="warn"
          title="This take isn’t protected if the browser crashes"
          text={role === 'host' ? 'Keep this tab open until the take ends.' : isolate(`Keep this tab open until ${host} has your recording.`, [props.hostName])}
          onDismiss={sendAway('unprotected')}
        />
      )}
      {stands('no-wav') && (
        <Notice
          kind="warn"
          // The words for a guest are untrue on the host's own page, which has its own sentence for it.
          {...(role === 'guest'
            ? {
                title: isolate(`Studio audio isn’t reaching ${host}`, [props.hostName]),
                text: 'Your video is still recording, without the separate studio audio file.',
              }
            : { title: props.quietProblems['no-wav'] })}
          onDismiss={sendAway('no-wav')}
        />
      )}
      {resumeOffer && (
        <Notice
          kind="alert"
          busy={props.recoveryBusy}
          {...((partOfOffer && partWords) ?? offerWords(resumeOffer))}
          textId={OFFER_TEXT_ID}
          actions={
            resumeOffer.failed
              ? [
                  saveRecording,
                  {
                    label: 'Leave it for later',
                    onClick: () => props.onLeaveForLater?.(),
                    disabled: props.recoveryBusy,
                  },
                ]
              : resumeOffer.canResume
              ? [
                  {
                    label: 'Resume recording',
                    onClick: () => props.onResumeRecording?.(),
                    disabled: props.recoveryBusy,
                  },
                  saveRecording,
                ]
              : [saveRecording]
          }
        />
      )}
      {partWords && !partOfOffer && <Notice kind="alert" {...partWords} />}
      {takeNotice && !notAllSaved && (
        <Notice
          kind="toast"
          tone="ok"
          title={`Saved ${takeNotice.saved} file${takeNotice.saved === 1 ? '' : 's'} to your folder.`}
          fadeMs={NOTICE_MS}
          onDismiss={props.onDismissTakeNotice}
        />
      )}
      {props.micNote === 'silent' && (
        <Notice
          kind="alert"
          pickerContainer
          title={MIC_WARNING_TEXT.silent}
          text={`${phase === 'recording' ? 'Your recording has no sound. ' : ''}Check it’s plugged in and not muted, or choose another one.`}
          actions={[
            { label: 'Choose microphone', onClick: () => props.onChooseDevice('microphone') },
            { label: 'Dismiss', onClick: props.onDismissMicNote },
          ]}
        />
      )}
      {props.micNote === 'clipping' && (
        <Notice
          kind="warn"
          title={MIC_WARNING_TEXT.clipping}
          text="Move back from it or turn its volume down."
          onDismiss={props.onDismissMicNote}
        />
      )}
      {/* One notice for all three, so the focus stays on its button when the mode is switched. */}
      {(struggles || lowPower) && (
        <Notice
          kind={struggles ? 'warn' : 'toast'}
          title={
            !struggles
              ? 'Low-power mode is on. Others see you in lower quality.'
              : `This device is ${lowPower ? 'still ' : ''}struggling`
          }
          text={
            struggles &&
            (lowPower
              ? 'Turn your camera off to protect the audio. Choose a lower quality before you join next time.'
              : 'The recording may skip. Close other apps and tabs.')
          }
          actions={[
            {
              label: struggles ? `Turn ${lowPower ? 'off' : 'on'} low-power mode` : 'Turn off',
              name: struggles ? undefined : 'Turn off low-power mode',
              onClick: () => props.onSetLowPower?.(!lowPower),
            },
          ]}
          onDismiss={struggles ? sendAway('struggling') : undefined}
        />
      )}
      {props.incomingVideoOff && (
        <Notice
          kind="toast"
          title={`Incoming video is off. ${recorded ? 'Your recording isn’t affected.' : 'You still hear everyone.'}`}
          actions={[{ label: 'Show video', onClick: () => props.onSetIncomingVideoOff?.(false) }]}
        />
      )}
      {props.sendLater && props.sendLaterOffered && (
        <Notice
          kind="toast"
          title={isolate(`Send later is on. Your recording is offered to ${host} after the take. Keep this tab open.`, [props.hostName])}
        />
      )}
      {props.quietProblems['send-later-refused'] && (
        <Notice kind="toast" title={props.quietProblems['send-later-refused']} onDismiss={props.onDismissSendLaterRefused} />
      )}
      {problemNow && (
        <Notice
          kind="alert"
          title={isolate(problemNow.title, [...problemNames, props.hostName])}
          text={
            (problemNow.text || detailsOpen) && (
              <>
                {problemNow.text && isolate(problemNow.text, [...problemNames.map(firstName), props.hostName])}
                {detailsOpen && <span className="block"> {recordingError}</span>}
              </>
            )
          }
          actions={problemActions()}
        />
      )}
      {props.blocked.map((p) => (
        <Notice
          key={p.peerId}
          kind="alert"
          title={
            <>
              Can’t connect to <bdi>{p.name}</bdi>
            </>
          }
          text={[
            p.cause === 'negotiation' ? 'Press Try again.' : TRY_ANOTHER_NETWORK,
            p.cause === 'no-relay' && role === 'host' && NO_RELAY,
            p.recording,
          ]
            .filter(Boolean)
            .join(' ')}
          actions={props.onRestartConnection && [{ label: 'Try again', onClick: props.onRestartConnection }]}
        />
      ))}
      {connection && (
        <Notice
          kind={connection.red ? 'alert' : 'warn'}
          title={connection.title}
          text={connection.text}
          onDismiss={connection.onDismiss}
        />
      )}
      {dropped && (
        <Notice
          kind="alert"
          title={
            <>
              {LIST.formatToParts(called(dropped.names)).map(({ type, value }, i) =>
                type === 'element' ? <bdi key={i}>{value}</bdi> : value
              )}
              {' lost connection'}
            </>
          }
          text={
            <>
              {'Your recording keeps running. '}
              {dropped.names.length === 1 && dropped.names[0]!.trim() ? (
                <>
                  <bdi>{firstName(dropped.names[0]!)}</bdi> is
                </>
              ) : (
                'They are'
              )}
              {' picked up automatically if they come back.'}
            </>
          }
          actions={[{ label: 'Dismiss', onClick: dropped.onDismiss }]}
        />
      )}
      {behind && (
        <Notice
          kind="alert"
          title={
            <>
              <bdi>{behind.name}</bdi>’s recording isn’t reaching you{' '}
              <span aria-hidden="true">({formatHiddenDuration(behind.seconds * 1000)})</span>
            </>
          }
          text={askedNow?.failed && isolate(`Could not ask ${behind.name}. Try again.`, [behind.name])}
          actions={
            onAskRestart && [
              {
                label:
                  askedNow && !askedNow.failed
                    ? `Asked ${firstName(behind.name)}`
                    : `Ask ${firstName(behind.name)} to restart`,
                onClick: () => askRestart(behind.peerId, behind.name),
              },
            ]
          }
        />
      )}
      {screenLine && (
        <Notice kind="alert" title={isolate(screenLine.title, screenNames)} text={isolate(screenLine.text, screenNames)} />
      )}
      {props.deviceError && <Notice kind="warn" {...props.deviceError} onDismiss={props.onDismissDeviceError} />}
      {helpAsk && phase !== 'finalizing' && (
        <HelpAsk
          ask={helpAsk}
          hostName={props.hostName}
          recording={phase === 'recording'}
          onRestart={() => props.onRestartConnection?.()}
          onChoose={() => props.onChooseDevice(helpAsk === 'camera' ? 'camera' : 'microphone')}
          onDismiss={() => props.onDismissHelpAsk?.()}
        />
      )}
      <BackupNotice
        role={role}
        hostName={props.hostName}
        copyOf={props.copyOf}
        onBackupDownloaded={props.onBackupDownloaded}
        transfers={props.backupTransfers}
        takeActive={props.isTakeActive}
        unsent={props.backupUnsent}
        tabOnlyIds={props.tabOnlyIds}
        downloadsHidden={props.isTakeActive || props.roomRecording}
        onAccept={props.onAcceptBackups}
        onDecline={props.onDeclineBackups}
        onDismiss={props.onDismissBackup}
        onStop={props.onStopBackup}
        folderName={props.folderName ?? null}
        takes={props.takes}
        onDownload={props.onOpenCopies}
        // The status bar goes on saying it, so the warning about the same copy does not follow.
        onAnswerDismissed={() => setEnded((e) => ({ ...e, warned: true }))}
      >
        {/* The red notice of a sending that stopped has the same title. */}
        {props.reached === false && !ended.warned && !(problemNow && recordingReason === 'send-failed') && (
          <Notice
            kind="warn"
            title={isolate(`Part of your recording may not have reached ${host}`, [props.hostName])}
            text={
              props.copy === 'tab'
                ? 'Your safety copy is only in this tab. Download it before you close it.'
                : props.copy && 'Your safety copy is in this browser.'
            }
            actions={props.copy && props.onOpenCopies ? [{ label: 'Download my copy', onClick: props.onOpenCopies }] : undefined}
            onDismiss={() => setEnded((e) => ({ ...e, warned: true }))}
          />
        )}
      </BackupNotice>
      {/* Of a copy that the host saved after the take, BackupNotice says it. */}
      {props.reached && !ended.told && savedCopies === ended.savedCopies && (
        <Notice
          kind="toast"
          tone="ok"
          title={isolate(`The take ended. Your recording reached ${host}.`, [props.hostName])}
          text={
            props.copy &&
            isolate(
              `A safety copy ${props.copy === 'tab' ? 'is in this tab until you close it' : 'stays in this browser'}. You need it only if ${host} asks.`,
              [props.hostName]
            )
          }
          fadeMs={NOTICE_MS}
          onDismiss={() => setEnded((e) => ({ ...e, told: true }))}
        />
      )}
      {stands('backupQueued') && (
        <Notice
          kind="toast"
          title={isolate(`Your safety copy holds the whole take and was offered to ${host}.`, [props.hostName])}
          onDismiss={sendAway('backupQueued')}
        />
      )}
      <FileNotice
        role={role}
        hostName={props.hostName}
        folderName={props.folderName ?? null}
        transfers={props.backupTransfers}
        takeActive={props.isTakeActive}
        onAccept={props.onAcceptFiles}
        onDecline={props.onDeclineFiles}
        onDismiss={props.onDismissBackup}
        onStop={props.onStopBackup}
      />
      <KnockNotice
        role={role}
        waiting={props.waiting}
        onAdmit={props.onAdmit}
        heard={props.heardKnocks}
        listed={props.knocksListed}
      />
      {hands
        .filter((h) => stands(h.key))
        .map(({ key, name }) => {
          const who = called([name], name !== NAMELESS)[0]!;
          return (
            <Notice
              key={key}
              kind="toast"
              title={isolate(`${who} raised a hand`, [who])}
              fadeMs={NOTICE_MS}
              onDismiss={sendAway(key)}
            />
          );
        })}
      {marked && (
        <Notice
          key={marked.seq}
          kind="toast"
          title={marked.title}
          text={marked.text}
          actions={marked.actions}
          fadeMs={NOTICE_MS}
          onDismiss={props.onMarkedDone}
        />
      )}
      {/* Drawn only: the status bar, a live region that is always there, says it. */}
      {phase === 'finalizing' && <Notice kind="toast" title={props.finalizingCopy} hidden />}
    </NoticeTray>
  );
}
