'use client';

import { useId, type ReactNode } from 'react';
import type { CallPhase } from '@/hooks/useRoom';
import { CameraSettings } from './CameraSettings';
import { ControlButton, FIVE_KEY } from './ControlButton';
import { toolbarKeyDown } from './ui/Menu';
import { DeviceKeys, type DeviceKeysProps } from './bar/DeviceKeys';
import { PanelKeys, type PanelKeysProps } from './bar/PanelKeys';
import { MoreMenu, type MoreMenuProps } from './bar/MoreMenu';
import { RecordKeys, type RecordKeysProps } from './bar/RecordKeys';

export interface MenuState {
  open: boolean;
  toggle(): void;
  close(): void;
}

export interface BarStrips {
  cameraSettings: { track: MediaStreamTrack; key: string | undefined; onClose(): void } | null;
  /** A deck is shown: its strip on the stage has the arrow keys, so the bar leaves them alone. */
  slides: boolean;
}

export interface LeaveKeyProps {
  phase: CallPhase;
  onLeave(): void;
}

function LeaveKey({ phase, onLeave }: LeaveKeyProps) {
  // Leaving mid-save started a second finalize and tore down the
  // connections the guests' last seconds were still arriving on.
  const saving = phase === 'finalizing';
  const why = useId();
  return (
    <span className={`group/leave inline-flex shrink-0 sm:relative ${FIVE_KEY} group-data-five/bar:static`}>
      <ControlButton
        icon="call_end"
        text="Leave"
        label="Leave call"
        variant="leave"
        disabled={saving}
        describedBy={why}
        onClick={onLeave}
      />
      {saving && (
        // With no top or bottom it starts where the key does, and the shift lifts it above. On a phone the bar places it
        // from left to right, or it would leave the screen. The strip under it keeps it open on the way to it with the pointer.
        <span
          role="tooltip"
          id={why}
          className="invisible absolute right-0 z-30 w-max -translate-y-[calc(100%+0.5rem)] self-start rounded-lg border border-hairline bg-float px-3 py-2 text-sm/5 text-fg shadow-elev after:absolute after:inset-x-0 after:top-full after:h-3 group-focus-within/leave:visible group-hover/leave:visible max-sm:left-0 max-sm:mx-auto max-sm:max-w-full"
        >
          Leave is available once saving finishes.
        </span>
      )}
    </span>
  );
}

export interface ControlBarProps {
  covered: boolean;
  /** A guest's bar on a phone: Mic, Camera, Chat, More and Leave, each with its word. What it leaves out is in More. */
  five?: boolean | undefined;
  strips: BarStrips;
  devices: DeviceKeysProps;
  panels: PanelKeysProps;
  more: MoreMenuProps;
  record: RecordKeysProps;
  leave: LeaveKeyProps;
}

export function ControlBar({
  covered,
  five,
  strips,
  devices,
  panels,
  more,
  record,
  leave,
}: ControlBarProps): ReactNode {
  // Control bar: in the flow below the stage, never over it, so the
  // stage ends where the bar begins at every width and however many
  // rows the bar wraps to. Hidden on a phone while a panel is open;
  // plain `hidden`, as `sm:` asks in rem and the panels in px.
  return (
    <div
      className={`relative z-35 shrink-0 flex-col items-center ${five ? 'border-t border-hairline bg-surface' : 'px-2 pb-[max(1.25rem,env(safe-area-inset-bottom))]'} ${covered ? 'hidden' : 'flex'}`}
    >
      {/* In the flow above the bar, so it covers no face and no other
          panel, and it hides with the bar while a panel is open on a phone. */}
      {strips.cameraSettings && (
        <div className={five ? 'flex w-full justify-center px-[8px] pt-[8px]' : 'contents'}>
          <CameraSettings
            key={strips.cameraSettings.key}
            track={strips.cameraSettings.track}
            onClose={strips.cameraSettings.onClose}
          />
        </div>
      )}
      {/* Below 384 px the gaps, the side padding and the buttons give up a few
          pixels, so that a recorded guest's bar during a take fills two rows at
          360 px and Leave does not drop to a third. */}
      <div
        role="toolbar"
        aria-label="Call controls"
        data-five={five || undefined}
        // SlideControls owns the arrows while a deck is shown.
        onKeyDown={strips.slides ? undefined : toolbarKeyDown}
        // On a phone the Share, Record and More menus hang from here: from the root they would clear the strips too and leave the top of the screen.
        className={
          five
            ? // The padding is here, not around it, so that a sheet of a menu is as wide as the window.
              'group/bar relative flex w-full flex-wrap gap-[4px] px-[8px] pt-[8px] pb-[max(8px,env(safe-area-inset-bottom))]'
            : 'flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-[32px] border border-hairline bg-surface px-1 py-2 min-[384px]:gap-2 min-[384px]:px-3 max-sm:relative sm:w-full sm:flex-nowrap sm:gap-4 sm:rounded-2xl'
        }
      >
        {/* From sm the keys wrap in a box of their own, so Leave keeps the far right and no key is drawn over it.
            Above Leave: older browsers stack a container on its own, and Leave would lie over an open menu. */}
        <div
          className={`contents ${five ? '' : 'sm:@container sm:z-1 sm:flex sm:min-w-0 sm:flex-1 sm:flex-wrap sm:items-center sm:justify-center sm:gap-2'}`}
        >
          {/* In the page as they are drawn: a guest's Stop and save is over the five keys. In one list, so that a phone that is
              turned moves them and starts none of them again. */}
          {(five ? (['record', 'devices', 'panels'] as const) : (['devices', 'panels', 'record'] as const)).map((part) =>
            part === 'record' ? (
              <RecordKeys key={part} {...record} five={five} />
            ) : part === 'devices' ? (
              <DeviceKeys key={part} {...devices} five={five} />
            ) : (
              <PanelKeys key={part} {...panels} />
            )
          )}
          <MoreMenu {...more} five={five} />
          {/* A present-only device has no More key, and its host still runs the show. */}
          {more.companion && more.rundown && (
            <ControlButton
              icon="list"
              label={more.rundown.open ? 'Hide rundown' : 'Show rundown'}
              variant={more.rundown.open ? 'open' : 'default'}
              onClick={more.rundown.onToggle}
            />
          )}
        </div>
        <LeaveKey {...leave} />
      </div>
    </div>
  );
}
