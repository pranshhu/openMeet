'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MAX_TITLE_LENGTH } from '@openmeet/protocol';
import { NO_CAMERA } from '@/lib/media';
import { isRecordingSupported } from '@/lib/recorder';
import { isFsAccessSupported } from '@/lib/fs-writer';
import { announce } from '@/lib/announce';
import { inviteMessage } from '@/lib/calendar-invite';
import type { CheckLevel } from '@/lib/preflight';
import { recallName, rememberName } from '@/lib/join-name';
import { useCopy } from '@/hooks/use-copy';
import { PreflightPanel } from '@/components/PreflightPanel';
import { MicTest } from '@/components/MicTest';
import { CalendarInvite } from '@/components/CalendarInvite';
import { ShowLook } from '@/components/ShowLook';
import { MoreWaysToJoin } from '@/components/MoreWaysToJoin';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { Icon } from '@/components/Icon';
import { Button, type ButtonKind, type ButtonSize } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { Chip } from '@/components/ui/Chip';
import { Disclosure } from '@/components/ui/Disclosure';
import { Field } from '@/components/ui/Field';
import { RecBadge } from '@/components/ui/RecBadge';
import type { LobbyBodyProps, LobbyFolder, MicStatus } from './types';
import { NameField } from './NameField';
import { LobbyHeader } from './LobbyHeader';
import { SingleKeysSwitch } from './SingleKeysSwitch';
import { ListeningField } from './ListeningField';
import { PreviewTile } from './PreviewTile';
import { DevicePickers } from './DevicePickers';
import { RecordingSettings } from './RecordingSettings';
import { BackupsPanel } from './BackupsPanel';
import { UnsavedRecordings } from './UnsavedRecordings';

const NAME_MISSING = 'Add your name to join.';
const CANT_SAVE = 'This browser can’t save recordings';
const CANT_SAVE_HELP = 'To record, start a new room in Chrome, Edge or Arc on a computer.';

// The plain room link: never the query this page has.
const roomLink = () => `${location.origin}${location.pathname}`;

function CopyButton({
  kind,
  size,
  text,
  done,
  help = 'Use the address bar.',
  children,
}: {
  kind: ButtonKind;
  size?: ButtonSize;
  text(): string;
  done: string;
  /** What to do when the browser refuses the copy. */
  help?: string | undefined;
  children: ReactNode;
}) {
  const { state, copy } = useCopy({ say: { copied: done, failed: `Couldn’t copy. ${help}` } });
  return (
    <>
      <Button
        kind={kind}
        size={size}
        icon={kind === 'link' ? undefined : state === 'copied' ? 'check' : 'copy'}
        onClick={() => void copy(text())}
      >
        {state === 'copied' ? done : state === 'failed' ? 'Couldn’t copy' : children}
      </Button>
      {/* Not in the button, whose words stay on one line in all but the narrowest windows, and not a live region: `say` reads it out. */}
      {state === 'failed' && <p className="basis-full text-sm/5 text-fg-2">{help}</p>}
    </>
  );
}

function FolderRow({ folder }: { folder: LobbyFolder }): ReactNode {
  const id = useId();
  const labelId = `${id}-label`;
  const statusId = `${id}-status`;
  const noteId = `${id}-note`;
  const chosen = folder.name !== null;
  const showHint = !chosen && !folder.refused;
  const describedBy = [statusId, showHint || folder.refused ? noteId : null].filter(Boolean).join(' ');

  return (
    <div role="group" aria-labelledby={labelId} className="flex w-full flex-col gap-2 text-left">
      <span id={labelId} className="text-sm/5 font-semibold text-fg">
        Recordings save to
      </span>
      <div
        className={`flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-control py-1.5 pr-2 pl-4 ${folder.refused ? 'border-rec' : 'border-hairline'}`}
      >
        <div id={statusId} role="status" className="flex min-w-[min(11rem,100%)] flex-1 flex-wrap items-center gap-2 text-sm/5">
          <Icon name="folder" size={20} className="shrink-0 text-fg-2" />
          {chosen ? (
            <>
              <span className="min-w-0 truncate font-semibold text-fg max-[20rem]:wrap-anywhere max-[20rem]:whitespace-normal">{folder.name}</span>{' '}
              <span className="inline-flex shrink-0 items-center gap-1 font-normal text-ok">
                <Icon name="check" size={16} />
                <span>ready</span>
              </span>
            </>
          ) : (
            <span className="font-normal text-fg-2">Not chosen yet</span>
          )}
        </div>
        <Button
          kind={chosen ? 'ghost' : 'secondary'}
          size="sm"
          aria-describedby={describedBy}
          onClick={() => void folder.choose()}
        >
          {chosen ? 'Change' : 'Choose folder'}
        </Button>
      </div>
      {showHint && (
        <p id={noteId} className="text-sm/5 text-fg-2">
          Make a new folder, for example Podcast. Chrome won’t save into Desktop, Documents or Downloads themselves.
        </p>
      )}
      {/* Separate from the hint, with its own key, so a refusal mounts a fresh alert that screen readers announce. */}
      {folder.refused && (
        <p key="refused" id={noteId} role="alert" className="flex items-start gap-2 text-sm/5 text-rec">
          <Icon name="error" size={16} className="mt-0.5 shrink-0" />
          <span>
            {chosen
              ? `Permission to write to that folder was denied. Still using ${folder.name}.`
              : 'openMeet can’t save into that folder. Make a new folder, for example Podcast, and choose that one.'}
          </span>
        </p>
      )}
    </div>
  );
}

export function HostLobby({ slug, isHost, capture, kept, folder, onSubmitJoin, onPresentOnly }: LobbyBodyProps): ReactNode {
  const {
    stream,
    previewError,
    reopening,
    pendingCam,
    camId,
    shownQuality,
    shownBitrate,
    deliveredFps,
  } = capture;
  // Kept for this tab, so a reload from a status screen does not ask again.
  const [name, setName] = useState(recallName);
  // Typed per visit: nothing keeps it for the next one.
  const [title, setTitle] = useState('');
  const [checkLevel, setCheckLevel] = useState<CheckLevel>('ok');
  const [micStatus, setMicStatus] = useState<MicStatus>('waiting');
  const [joinPressedWithoutName, setJoinPressedWithoutName] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const noName = !name.trim();
  const joinOff = !stream || reopening;
  const canSave = isRecordingSupported() && isFsAccessSupported();
  // Said once: a live region around the notice would read it again when its copy button changes its words.
  useEffect(() => {
    if (!canSave) announce(`${CANT_SAVE}. ${CANT_SAVE_HELP}`);
  }, [canSave]);

  function join(e: FormEvent) {
    e.preventDefault();
    if (joinOff) return;
    if (noName) {
      setJoinPressedWithoutName(true);
      nameInput.current?.focus();
      return;
    }
    void onSubmitJoin(name, title);
  }

  return (
    <main className="theme-dark min-h-dvh bg-bg text-fg">
      {/* It says "Ready to record", so it is not shown where a recording could not start or a folder was refused. */}
      <LobbyHeader slug={slug} badge={canSave && !previewError && !folder?.refused ? <RecBadge state="idle" /> : undefined} />

      <div className="mx-auto flex max-w-302 flex-col items-center gap-10 px-4 pt-2 pb-12 sm:px-6 lg:grid lg:grid-cols-[minmax(0,45rem)_25rem] lg:grid-rows-[auto_1fr] lg:items-start lg:justify-center lg:gap-y-0 lg:pt-4">
        <PreviewTile
          slug={slug}
          solo={false}
          isHost={isHost}
          name={name}
          capture={capture}
          hostLobby={{ canSave }}
          onMicStatus={setMicStatus}
        />

        {/* Top-aligned with the preview, so it stays put while the column under the preview fills in. */}
        <div className="flex w-full max-w-100 min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <UnsavedRecordings kept={kept} />
          {!canSave && (
            <Callout
              kind="danger"
              title={CANT_SAVE}
              actions={
                <CopyButton
                  kind="secondary"
                  text={() => `${location.origin}/`}
                  done="Address copied"
                  help="Go to the openMeet home page."
                >
                  Copy openMeet address
                </CopyButton>
              }
            >
              {CANT_SAVE_HELP} Opening this link in another browser makes you a guest, not the host.
              {/* Brave does not say its name, so any browser that lacks only the folder access reads this. */}
              {isRecordingSupported() && ' In Brave, turn on brave://flags/#file-system-access-api.'}
            </Callout>
          )}
          <p className="flex flex-wrap items-center gap-2 text-sm/5 text-fg-2">
            <Chip kind="role">You’re hosting</Chip> in this browser only
          </p>
          <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em]">
            {canSave ? 'Get ready to record' : 'Get ready to join'}
          </h1>
          <div className="flex min-h-12 flex-wrap items-center gap-2 rounded-lg border border-hairline bg-control py-1.5 pr-2 pl-4">
            <span className="min-w-0 flex-1 truncate font-mono text-sm/5">{`${location.host}${location.pathname}`}</span>
            <CopyButton kind="secondary" size="sm" text={roomLink} done="Link copied">
              Copy<span className="sr-only"> room link</span>
            </CopyButton>
          </div>
          <form id="join" className="flex flex-col gap-4" onSubmit={join}>
            <NameField
              name={name}
              onName={(value) => {
                setName(value);
                rememberName(value);
                if (value.trim()) setJoinPressedWithoutName(false);
              }}
              error={joinPressedWithoutName && NAME_MISSING}
              autoFocus
              inputRef={nameInput}
            />
            <ListeningField isHost={isHost} capture={capture} />
            <div className="flex flex-col gap-2">
              <Button type="submit" kind={canSave ? 'primary' : 'secondary'} size="lg" block disabled={joinOff}>
                {canSave ? 'Join now' : 'Join without recording'}
              </Button>
              {joinOff ? (
                <p className="text-center text-sm/5 text-fg-2">
                  Join opens once your {(pendingCam ?? camId) === NO_CAMERA ? 'microphone is' : 'camera and mic are'} on.
                </p>
              ) : (
                noName &&
                !joinPressedWithoutName && <p className="text-center text-sm/5 text-fg-2">{NAME_MISSING}</p>
              )}
              {/* On a phone the checklist sits below the fold, after Join. */}
              {checkLevel === 'fail' && (
                <a
                  href="#preflight"
                  className="inline-flex min-h-11 items-center self-center rounded-lg px-3 text-sm/5 font-semibold text-rec underline underline-offset-4 lg:hidden"
                >
                  Fix before recording — see checks below ↓
                </a>
              )}
            </div>
          </form>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <CopyButton kind="secondary" text={() => inviteMessage(roomLink())} done="Message copied">
              Copy invite message
            </CopyButton>
            <CopyButton kind="link" text={roomLink} done="Link copied">
              Copy link only
            </CopyButton>
          </div>
          {canSave && folder && <FolderRow folder={folder} />}
          {canSave && <RecordingSettings capture={capture} />}
          <Disclosure title="Room options" summary="Name tag, logo, calendar">
            <h2 className="text-xs/4 font-semibold tracking-wider text-fg-2 uppercase">Name tag</h2>
            <Field label="Title or company">
              {(control) => (
                <input
                  {...control}
                  form="join"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Title or company (optional)"
                  maxLength={MAX_TITLE_LENGTH}
                  autoComplete="organization-title"
                  enterKeyHint="go"
                  className="h-full min-w-0 flex-1 bg-transparent outline-hidden"
                />
              )}
            </Field>
            <ShowLook slug={slug} />
            <hr className="border-hairline" />
            <h2 className="text-xs/4 font-semibold tracking-wider text-fg-2 uppercase">Calendar</h2>
            <CalendarInvite slug={slug} />
            <hr className="border-hairline" />
            <SingleKeysSwitch />
          </Disclosure>
          <MoreWaysToJoin checkLink presentOnly={{ disabled: noName, onPress: () => void onPresentOnly(name) }} />
          {/* Read BEFORE joining: this browser is where everyone's recording ends up. */}
          {canSave && (
            <p className="text-base/6 text-fg-2">
              Recordings save to this computer. Everyone sees a notice when recording starts.
            </p>
          )}
          <BackupsPanel slug={slug} isHost={isHost} solo={false} kept={kept} />
        </div>

        {/* Devices + preflight. After the join column in the DOM, so a phone's
            single column reaches Join without scrolling past the checklist; on
            desktop the grid puts it back under the preview. */}
        <div className="w-full max-w-180 lg:col-start-1 lg:row-start-2">
          <DevicePickers capture={capture} micTest={<MicTest stream={stream} />} />
          {stream && (
            <div className="mt-3">
              <PreflightPanel
                slug={slug}
                stream={stream}
                qualityId={shownQuality}
                bitrateId={shownBitrate}
                frameRate={deliveredFps}
                isHost={isHost}
                onLevel={setCheckLevel}
                recording={canSave}
                micStatus={micStatus}
              />
              <p className="mt-3 text-sm/5 text-fg-2">
                <strong className="font-semibold text-fg">Wear headphones.</strong> Speakers leak into your mic and your recording.
              </p>
            </div>
          )}
        </div>
      </div>
      <TelemetryNotice short className="mx-auto max-w-188 px-4 pb-10 text-center text-sm/5 text-fg-2" />
    </main>
  );
}
