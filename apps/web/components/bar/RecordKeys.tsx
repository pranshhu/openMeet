'use client';

import type { CallPhase, RemotePeer } from '@/hooks/useRoom';
import { ControlButton } from '../ControlButton';
import { Icon } from '../Icon';
import { Menu } from '../ui/Menu';
import type { MenuState } from '../ControlBar';

export interface RecordKeysProps {
  phase: CallPhase;
  canRecord: boolean;
  canRecordNext: boolean;
  paused: boolean;
  recoveryBusy: boolean;
  countdownEndsAt: number | null;
  recordNextTake: () => void;
  handleRecord: () => void;
  onSetPeerRecorded: ((peerId: string, recorded: boolean) => void) | undefined;
  roomRecording: boolean;
  resumeOffer: { take: number; canResume: boolean } | null | undefined;
  choosable: RemotePeer[];
  menu: MenuState;
  singleKeys: boolean;
  markerCount: number;
  onMark: (label: string, at?: number) => void;
  noteOpen: boolean;
  setNoteOpen: (open: boolean) => void;
  isHost: boolean;
  handlePause: () => void;
  onEnd: () => void;
  recordingError: string | null;
}

export function RecordKeys({
  phase,
  canRecord,
  canRecordNext,
  paused,
  recoveryBusy,
  countdownEndsAt,
  recordNextTake,
  handleRecord,
  onSetPeerRecorded,
  roomRecording,
  resumeOffer,
  choosable,
  menu,
  singleKeys,
  markerCount,
  onMark,
  noteOpen,
  setNoteOpen,
  isHost,
  handlePause,
  onEnd,
  recordingError,
}: RecordKeysProps) {
  return (
    <>
      {((phase === 'in-call' && canRecord) || (phase === 'done' && canRecordNext)) && (
        <div data-picker-container className="relative inline-flex items-center rounded-full bg-[#3c4043]">
          <ControlButton
            icon="record"
            text={paused ? 'Continue' : 'Record'}
            label={paused ? 'Continue recording' : 'Start recording'}
            shortcut="Alt+R"
            variant="record"
            disabled={recoveryBusy || countdownEndsAt !== null}
            onClick={phase === 'done' ? recordNextTake : handleRecord}
          />
          {/* Not while an interrupted take can still be resumed or saved: the
              guests are still capturing it, and who is recorded must not change
              under a capture in progress. */}
          {onSetPeerRecorded && !roomRecording && !resumeOffer && choosable.length > 0 && (
            <>
              <button
                type="button"
                disabled={recoveryBusy}
                onClick={menu.toggle}
                aria-label="Choose who is recorded"
                title="Choose who is recorded"
                aria-haspopup="menu"
                aria-expanded={menu.open}
                className="inline-flex h-12 w-11 items-center justify-center rounded-r-full sm:w-9 text-white hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Icon name={menu.open ? 'arrow_drop_down' : 'arrow_drop_up'} size={18} />
              </button>
              <Menu
                open={menu.open}
                onClose={menu.close}
                label="Who is recorded"
                className="absolute bottom-full right-0 z-30 mb-2 max-h-60 min-w-56 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl bg-[#202124] p-1.5 text-white shadow-2xl ring-1 ring-white/10"
              >
                <div className="px-3 py-1.5 text-xs font-semibold text-white/70 uppercase tracking-wider">
                  Who is recorded
                </div>
                {choosable.map((p) => (
                  <button
                    key={p.peerId}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={!p.notRecorded}
                    onClick={() => onSetPeerRecorded(p.peerId, Boolean(p.notRecorded))}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-sm text-white hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8]"
                  >
                    <span className="truncate">{p.name ?? 'Guest'}</span>
                    {!p.notRecorded && <Icon name="check" size={16} className="shrink-0 text-[#8ab4f8]" />}
                  </button>
                ))}
              </Menu>
            </>
          )}
        </div>
      )}
      {phase === 'recording' && (
        <>
          <ControlButton
            icon="bookmark"
            label={`Mark this moment${singleKeys ? ' (M)' : ''}${markerCount ? ` — ${markerCount} so far` : ''}`}
            onClick={() => onMark('')}
          />
          <ControlButton
            icon="edit"
            label={`Mark with a note${singleKeys ? ' (N)' : ''}`}
            variant={noteOpen ? 'active' : 'default'}
            onClick={() => setNoteOpen(!noteOpen)}
          />
          {isHost && (
            <ControlButton icon="pause" text="Pause" label="Pause recording" onClick={handlePause} />
          )}
          {isHost ? (
            <ControlButton icon="stop" text="End & save" label="End & save recording" shortcut="Alt+S" variant="active" onClick={onEnd} />
          ) : (
            recordingError && recordingError.includes('Stop and save my recording') && (
              <ControlButton
                icon="stop"
                text="Stop and save"
                label="Stop and save my recording"
                variant="active"
                onClick={onEnd}
              />
            )
          )}
        </>
      )}
    </>
  );
}
