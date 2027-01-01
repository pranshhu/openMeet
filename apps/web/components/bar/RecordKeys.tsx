'use client';

import { useEffect, useId, useState, type ReactNode } from 'react';
import { RECORD_COUNTDOWN_S } from '@openmeet/protocol';
import type { CallPhase, RemotePeer, RoomState } from '@/hooks/useRoom';
import type { ProblemReason } from '@/lib/problem';
import { ControlButton } from '../ControlButton';
import { Icon, type IconName } from '../Icon';
import { Menu } from '../ui/Menu';
import type { MenuState } from '../ControlBar';
import { MENU_GROUP, MENU_NOTE, MENU_PANEL, MenuRow, MenuSection } from './MenuRow';

export interface RecordKeysProps {
  phase: CallPhase;
  canRecord: boolean;
  canRecordNext: boolean;
  recoveryBusy: boolean;
  countdownEndsAt: number | null;
  recordNextTake: () => void;
  handleRecord: () => void;
  onSetPeerRecorded: ((peerId: string, recorded: boolean) => void) | undefined;
  roomRecording: boolean;
  resumeOffer: RoomState['resumeOffer'] | undefined;
  /** The id of the text that says why Record is off. */
  blockedBy?: string | undefined;
  choosable: RemotePeer[];
  folderName?: string | null | undefined;
  onChooseFolder?: (() => Promise<void>) | undefined;
  menu: MenuState;
  singleKeys: boolean;
  markerCount: number;
  onMark: (label: string) => void;
  isHost: boolean;
  companion: boolean | undefined;
  onEnd: () => void;
  recordingReason: ProblemReason | null;
  /** The bar has a guest's five keys, and Stop and save a line of its own above them. */
  five?: boolean | undefined;
}

// Each half has a fill of its own: in the second after a save only Record is off.
const PILL =
  'inline-grid h-12 shrink-0 items-center justify-center bg-primary text-primary-fg transition-colors duration-150 focus-visible:z-1 hover:not-aria-disabled:bg-primary-hover aria-disabled:cursor-not-allowed aria-disabled:bg-control aria-disabled:text-fg-3';

function PillKey({
  icon,
  iconClass = '',
  text,
  label,
  shortcut,
  disabled = false,
  busy = false,
  describedBy,
  className,
  onClick,
}: {
  icon: IconName;
  iconClass?: string | undefined;
  text: string;
  label: string;
  shortcut: string;
  disabled?: boolean | undefined;
  /** What the key started is still going on: a ring for the icon, and `label` for the word, in the room the word had. */
  busy?: boolean | undefined;
  describedBy?: string | undefined;
  className: string;
  onClick: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      // Shortcuts presses a key with click(), which an aria-disabled button still receives.
      onClick={() => {
        if (!disabled) onClick();
      }}
      // A key held on the button that was here before must not press this one.
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
      }}
      aria-disabled={disabled || undefined}
      aria-describedby={describedBy}
      aria-label={label}
      aria-keyshortcuts={shortcut}
      title={busy ? undefined : `${label} (${shortcut})`}
      // Compact from sm, until the keys' box has room for the drawn size on the rows it has.
      className={`${PILL} gap-1 whitespace-nowrap text-sm font-semibold sm:text-xs @[53rem]:gap-2 @[53rem]:text-base ${className}`}
    >
      {busy ? (
        <span
          aria-hidden="true"
          className="size-3.5 animate-spin rounded-full border-2 border-hairline border-t-fg motion-reduce:animate-none @[53rem]:size-5"
        />
      ) : (
        <Icon name={icon} size={20} className={`size-3.5 @[53rem]:size-5 ${iconClass}`} />
      )}
      {busy && (
        <span aria-hidden="true" className="invisible col-start-2 row-start-1">
          {text}
        </span>
      )}
      <span className="col-start-2 row-start-1 text-left">{busy ? label : text}</span>
    </button>
  );
}

export function RecordKeys({
  phase,
  canRecord,
  canRecordNext,
  recoveryBusy,
  countdownEndsAt,
  recordNextTake,
  handleRecord,
  onSetPeerRecorded,
  roomRecording,
  resumeOffer,
  blockedBy,
  choosable,
  folderName,
  onChooseFolder,
  menu,
  singleKeys,
  markerCount,
  onMark,
  isHost,
  companion,
  onEnd,
  recordingReason,
  five,
}: RecordKeysProps) {
  const folderId = useId();
  const [lastPhase, setLastPhase] = useState(phase);
  // Record takes the place of End & save, so a double press there would start the next take.
  const [justSaved, setJustSaved] = useState(false);
  // Set while rendering: an effect would leave Record on for its first frame.
  if (phase !== lastPhase) {
    setLastPhase(phase);
    if (phase === 'done' && (lastPhase === 'recording' || lastPhase === 'finalizing')) setJustSaved(true);
  }
  useEffect(() => {
    if (!justSaved) return;
    const timer = setTimeout(() => setJustSaved(false), 1000);
    return () => clearTimeout(timer);
  }, [justSaved]);

  const saving = isHost && phase === 'finalizing';
  const offersRecord = (phase === 'in-call' && canRecord) || (phase === 'done' && canRecordNext);
  // Not while an interrupted take can be resumed or saved: guests still capture it, and must not change under it.
  const offersChoice = offersRecord && onSetPeerRecorded && !roomRecording && !resumeOffer && choosable.length > 0;
  const locked = recoveryBusy || countdownEndsAt !== null || blockedBy !== undefined;
  // The caller keeps the open state: left open, the menu would come back by itself with the next chevron.
  useEffect(() => {
    if (!offersChoice) menu.close();
  }, [offersChoice]);

  return (
    <>
      {offersRecord && (
        // On a phone the menu is centred on the bar: hung from this key it would leave the screen.
        <div data-picker-container className="relative inline-flex max-sm:static">
          <PillKey
            icon="record"
            iconClass={locked || justSaved ? '' : 'text-rec-fill'}
            text="Record"
            label="Start recording"
            shortcut="Alt+R"
            disabled={locked || justSaved}
            describedBy={blockedBy}
            // After a take, a 390 px phone has room for 2 px more here; 2.5 px push Leave to a third row.
            className={offersChoice ? 'rounded-l-full pl-2 pr-1 sm:pr-1.5 @[53rem]:px-4' : 'rounded-full px-3 sm:px-1.5 @[53rem]:px-4'}
            onClick={phase === 'done' ? recordNextTake : handleRecord}
          />
          {offersChoice && (
            <>
              <button
                type="button"
                aria-label="Choose who is recorded"
                title="Choose who is recorded"
                aria-haspopup="menu"
                aria-expanded={menu.open}
                aria-disabled={locked || undefined}
                onClick={() => {
                  if (!locked) menu.toggle();
                }}
                className={`${PILL} w-11 rounded-r-full border-l border-primary-line pr-1 sm:w-6 sm:pr-0 @[53rem]:w-11 @[53rem]:pr-1 aria-expanded:not-aria-disabled:bg-fg-2 aria-disabled:border-hairline`}
              >
                <Icon name={menu.open ? 'expand_less' : 'expand_more'} size={20} />
              </button>
              <Menu
                open={menu.open}
                onClose={menu.close}
                label="Who is recorded"
                className={`${MENU_PANEL} w-90 sm:max-lg:w-80 left-1/2 -translate-x-1/2`}
              >
                <MenuSection title="Who is recorded">
                  {choosable.map((p) => (
                    <MenuRow
                      key={p.peerId}
                      role="menuitemcheckbox"
                      checked={!p.notRecorded}
                      onClick={() => onSetPeerRecorded(p.peerId, Boolean(p.notRecorded))}
                    >
                      {p.name ?? 'Guest'}
                    </MenuRow>
                  ))}
                </MenuSection>
                {onChooseFolder && folderName !== undefined && (
                  <div className={MENU_GROUP}>
                    <div className="flex items-center gap-3 px-3 text-sm/5">
                      <Icon name="folder" size={20} className="shrink-0 text-fg-2" />
                      <span id={folderId} className="min-w-0 flex-1 truncate">
                        {folderName === null ? 'No folder chosen yet' : `Saving to ${folderName}`}
                      </span>
                      <button
                        type="button"
                        role="menuitem"
                        aria-describedby={folderId}
                        aria-disabled={locked || undefined}
                        onClick={() => {
                          if (locked) return;
                          menu.close();
                          void onChooseFolder();
                        }}
                        className="min-h-11 min-w-11 shrink-0 rounded-lg font-semibold text-link underline underline-offset-2 focus-visible:-outline-offset-2 hover:not-aria-disabled:text-fg aria-disabled:cursor-not-allowed aria-disabled:text-fg-3 aria-disabled:no-underline sm:min-h-10"
                      >
                        {folderName === null ? 'Choose folder' : 'Change'}
                      </button>
                    </div>
                  </div>
                )}
                <div className={MENU_GROUP}>
                  <div className={`${MENU_NOTE} flex flex-col gap-1 text-fg-2`}>
                    <p>{`Recording starts after a ${RECORD_COUNTDOWN_S}-second countdown.`}</p>
                    <p>You are always recorded.</p>
                  </div>
                </div>
              </Menu>
            </>
          )}
        </div>
      )}
      {(phase === 'recording' || saving) && (
        <>
          {/* Every other guest marks from the More menu, which a Present-only device does not have. */}
          {(isHost || companion) && (
            <ControlButton
              icon="bookmark"
              text="Marker"
              label={`Marker, mark this moment${singleKeys ? ' (M)' : ''}${markerCount ? ` — ${markerCount} so far` : ''}`}
              disabled={saving}
              onClick={() => onMark('')}
            />
          )}
          {isHost ? (
            <PillKey
              icon="stop"
              text="End & save"
              label={saving ? 'Saving…' : 'End & save recording'}
              shortcut="Alt+S"
              disabled={saving}
              busy={saving}
              className="rounded-full px-3 @[53rem]:pl-4 @[53rem]:pr-6"
              onClick={onEnd}
            />
          ) : (
            // A guest whose host is gone is told to press Leave instead: the host can still come back.
            (recordingReason === 'disconnected' || recordingReason === 'removed') && (
              <span className={five ? 'order-first flex basis-full' : 'contents'}>
                <ControlButton
                  icon="stop"
                  text="Stop and save"
                  label="Stop and save my recording"
                  variant="active"
                  onClick={onEnd}
                />
              </span>
            )
          )}
        </>
      )}
    </>
  );
}
