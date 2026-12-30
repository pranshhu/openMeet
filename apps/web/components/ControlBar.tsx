'use client';

import type { ReactNode } from 'react';
import type { CallPhase, RemotePeer } from '@/hooks/useRoom';
import type { PresentedSlides } from '@/lib/slides';
import { LevelsPanel } from './LevelsPanel';
import { CameraSettings } from './CameraSettings';
import { SlideControls } from './SlideControls';
import { Rundown } from './Rundown';
import { ControlButton } from './ControlButton';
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
  levels: { peers: RemotePeer[]; volumes: ReadonlyMap<string, number>; onVolume(peerId: string, volume: number): void } | null;
  cameraSettings: { track: MediaStreamTrack; key: string | undefined; onClose(): void } | null;
  slides: PresentedSlides | null;
  rundown: { slug: string; open: boolean; recording: boolean; onMark(label: string): void } | null;
}

export interface LeaveKeyProps {
  phase: CallPhase;
  onLeave(): void;
}

function LeaveKey({ phase, onLeave }: LeaveKeyProps) {
  // Leaving mid-save started a second finalize and tore down the
  // connections the guests' last seconds were still arriving on.
  return (
    <ControlButton
      icon="call_end"
      text="Leave"
      label={phase === 'finalizing' ? 'Leave call (available when saving finishes)' : 'Leave call'}
      variant="leave"
      disabled={phase === 'finalizing'}
      onClick={onLeave}
    />
  );
}

export function ControlBar({
  covered,
  strips,
  devices,
  panels,
  more,
  record,
  leave,
}: {
  covered: boolean;
  strips: BarStrips;
  devices: DeviceKeysProps;
  panels: PanelKeysProps;
  more: MoreMenuProps;
  record: RecordKeysProps;
  leave: LeaveKeyProps;
}): ReactNode {
  // Control bar: in the flow below the stage, never over it, so the
  // stage ends where the bar begins at every width and however many
  // rows the bar wraps to. Hidden on a phone while chat or the summary
  // is open.
  return (
    <div
      className={`relative z-35 shrink-0 flex-col items-center px-2 pb-[max(1.25rem,env(safe-area-inset-bottom))] ${covered ? 'hidden sm:flex' : 'flex'}`}
    >
      {/* In the flow above the bar, so it covers no face and no other
          panel, and it hides with the bar while chat is open on a phone. */}
      {strips.levels && (
        <LevelsPanel peers={strips.levels.peers} volumes={strips.levels.volumes} onVolume={strips.levels.onVolume} />
      )}
      {strips.cameraSettings && (
        <CameraSettings
          key={strips.cameraSettings.key}
          track={strips.cameraSettings.track}
          onClose={strips.cameraSettings.onClose}
        />
      )}
      {strips.slides && <SlideControls key={strips.slides.stream.id} slides={strips.slides} />}
      {/* Mounted while hidden too: its place in the show must survive
          hiding the strip in the middle of a take. */}
      {strips.rundown && (
        <Rundown
          slug={strips.rundown.slug}
          open={strips.rundown.open}
          recording={strips.rundown.recording}
          onMark={strips.rundown.onMark}
        />
      )}
      {/* Below 384 px the gaps, the side padding and the buttons give up a few
          pixels, so that a recorded guest's bar during a take fills two rows at
          360 px and Leave does not drop to a third. */}
      <div
        role="toolbar"
        aria-label="Call controls"
        // SlideControls owns the arrows while a deck is shown.
        onKeyDown={strips.slides ? undefined : toolbarKeyDown}
        // On a phone the Share, Record and More menus hang from here: from the root they would clear the strips too and leave the top of the screen.
        className="flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-[32px] border border-hairline bg-surface px-1 py-2 min-[384px]:gap-2 min-[384px]:px-3 max-sm:relative sm:w-full sm:flex-nowrap sm:gap-4 sm:rounded-2xl"
      >
        {/* From sm the keys wrap in a box of their own, so Leave keeps the far right and no key is drawn over it.
            Above Leave: older browsers stack a container on its own, and Leave would lie over an open menu. */}
        <div className="contents sm:@container sm:z-1 sm:flex sm:min-w-0 sm:flex-1 sm:flex-wrap sm:items-center sm:justify-center sm:gap-2">
          <DeviceKeys {...devices} />
          <PanelKeys {...panels} />
          <RecordKeys {...record} />
          <MoreMenu {...more} />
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
