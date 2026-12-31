'use client';

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import type { HelpAsk as HelpAskCode, Role, WaitingPerson } from '@openmeet/protocol';
import type { BackupTransfer } from '@/hooks/backup-return';
import { useCopy, type CopyState } from '@/hooks/use-copy';
import { formatHiddenDuration } from '@/hooks/use-take-guard';
import type { CallPhase, RoomState } from '@/hooks/useRoom';
import { announce } from '@/lib/announce';
import { hostMessage } from '@/lib/host-message';
import { asksToKeepTake, firstName, problemWords, unrecordedScreenLine, type ProblemReason } from '@/lib/problem';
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
  ...rest
}: {
  phase: CallPhase;
  resumeOffer?: RoomState['resumeOffer'] | undefined;
  recordingError: string | null;
  recordingReason: ProblemReason | null;
} & Pick<CallNoticesProps, 'guestInTake' | 'ownCopy' | 'onSaveMine'> &
  Omit<Parameters<typeof problemWords>[0], 'reason' | 'raw'>): { title: string; text?: string | undefined } | null {
  if (!recordingError) return null;
  const over = phase === 'finalizing' || phase === 'done';
  // Both ask for End & save, which only a running take has. Before one they say why it did not go on.
  const inTake = recordingReason === 'disk-full' || recordingReason === 'folder-lost';
  if (inTake && over) return null;
  // After End & save there is nothing left to keep.
  if (phase === 'done' && asksToKeepTake(recordingReason)) return null;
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
/** What people are called in a list: several by their first names. */
export const called = (names: readonly string[], short = names.length > 1): string[] =>
  names.map((name, i) => (short ? firstName(name) : name.trim()) || (i > 0 ? 'a guest' : 'A guest'));

export interface CallNoticesProps {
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
  helpAsk: HelpAskCode | null;
  onRestartConnection?: (() => void) | undefined;
  onChooseDevice: (device: 'microphone' | 'camera') => void;
  onDismissHelpAsk?: (() => void) | undefined;
  backgroundNote: string | null;
  onDismissBackgroundNote: () => void;
  batteryNote: string | null;
  resumeOffer?: RoomState['resumeOffer'] | undefined;
  recoveryBusy: boolean;
  onResumeRecording?: (() => void) | undefined;
  onSaveRecording?: (() => void) | undefined;
  onLeaveForLater?: (() => void) | undefined;
  takeNotice?: RoomState['takeNotice'] | undefined;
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
  recordingWho: string | null;
  recordingFolder?: string | null | undefined;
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
  deviceError: string | null;
  finalizingCopy: string;
  backupTransfers: BackupTransfer[];
  backupUnsent: boolean;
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
  /** Guest: where the copies on offer are, 'tab' when one of them is only here; null without one. */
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
  const screenLine = unrecordedScreenLine(props.unrecordedScreens ?? []);
  const address = useCopy();
  const host = props.hostName ?? 'the host';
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
  // The error whose details are open: the next one starts closed.
  const [detailsOf, setDetailsOf] = useState<string | null>(null);
  const detailsOpen = recordingError !== null && detailsOf === recordingError;
  function problemActions(): NoticeActions | undefined {
    const end = { label: 'End & save', onClick: props.onEnd };
    const details = {
      label: detailsOpen ? 'Hide details' : 'Show details',
      onClick: () => setDetailsOf(detailsOpen ? null : recordingError),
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
      {props.hostMuted && (
        <Notice
          kind="warn"
          title={
            phase === 'recording'
              ? 'The host muted your microphone. Your recording has no sound until you turn it back on.'
              : 'The host muted your microphone. Turn it back on when you want to speak.'
          }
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
      {props.backgroundNote && (
        <Notice
          kind="warn"
          {...(isPhone() ? PHONE_AWAY : { title: props.backgroundNote })}
          onDismiss={props.onDismissBackgroundNote}
        />
      )}
      {props.batteryNote && <Notice kind="warn" title={props.batteryNote} />}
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
        <Notice kind="warn" title={MIC_WARNING_TEXT.clipping} onDismiss={props.onDismissMicNote} />
      )}
      {(overloaded || lowPower) && (
        <Notice
          kind={overloaded ? 'warn' : 'toast'}
          title={
            !lowPower
              ? 'This device is struggling to keep up, so the recording may skip. Close other apps and tabs.'
              : overloaded
                ? 'Low-power mode is on, but this device is still struggling. Turn your camera off to protect the audio, and pick a lower quality before you join next time.'
                : 'Low-power mode is on: the others see you in lower quality. Your recording is unchanged.'
          }
          actions={[
            {
              label: lowPower ? 'Turn off low-power mode' : 'Turn on low-power mode',
              onClick: () => props.onSetLowPower?.(!lowPower),
            },
          ]}
        />
      )}
      {props.incomingVideoOff && (
        <Notice
          kind="toast"
          title="Incoming video is off. You still hear everyone, and the recording is not affected."
          actions={[{ label: 'Show video', onClick: () => props.onSetIncomingVideoOff?.(false) }]}
        />
      )}
      {props.sendLater && props.sendLaterOffered && (
        <Notice
          kind="toast"
          title="Your recording stays on this device during a take and goes to the host after it. Keep this tab open until the host has saved it. You can turn this off between takes."
        />
      )}
      {problemNow && (
        <Notice
          kind="alert"
          title={isolate(problemNow.title, [recordingWho, props.hostName])}
          text={
            (problemNow.text || detailsOpen) && (
              <>
                {problemNow.text && isolate(problemNow.text, [recordingWho && firstName(recordingWho), props.hostName])}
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
          text={askedNow?.failed && `Could not ask ${behind.name}. Try again.`}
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
      {screenLine && <Notice kind="alert" {...screenLine} />}
      {props.deviceError && <Notice kind="alert" title={props.deviceError} />}
      {helpAsk && phase !== 'finalizing' && (
        <HelpAsk
          ask={helpAsk}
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
      >
        {/* The red notice of a sending that stopped has the same title. */}
        {props.reached === false && !ended.warned && !(problemNow && recordingReason === 'send-failed') && (
          <Notice
            kind="warn"
            title={`Part of your recording may not have reached ${host}`}
            text={
              props.copy === 'tab'
                ? 'Your safety copy is only in this tab. Download it before you close it.'
                : props.copy && 'Your safety copy is in this browser.'
            }
            actions={props.onOpenCopies && [{ label: 'Download my copy', onClick: props.onOpenCopies }]}
            onDismiss={() => setEnded((e) => ({ ...e, warned: true }))}
          />
        )}
      </BackupNotice>
      {/* Of a copy that the host saved after the take, BackupNotice says it. */}
      {props.reached && !ended.told && savedCopies === ended.savedCopies && (
        <Notice
          kind="toast"
          tone="ok"
          title={`The take ended. Your recording reached ${host}.`}
          text={
            props.copy &&
            `A safety copy ${props.copy === 'tab' ? 'is in this tab until you close it' : 'stays in this browser'}. You need it only if ${host} asks.`
          }
          fadeMs={NOTICE_MS}
          onDismiss={() => setEnded((e) => ({ ...e, told: true }))}
        />
      )}
      <FileNotice
        role={role}
        hostName={props.hostName}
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
