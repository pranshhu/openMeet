'use client';

import { useRef, type ReactNode } from 'react';
import type { Role } from '@openmeet/protocol';
import type { RemotePeer } from '@/hooks/useRoom';
import { useCopy } from '@/hooks/use-copy';
import { useSingleKeys } from '@/hooks/use-single-keys';
import type { Reaction } from '@/lib/reactions';
import { ControlButton } from '../ControlButton';
import type { MenuState } from '../ControlBar';
import { ReactionMenu } from '../ReactionMenu';
import { Menu } from '../ui/Menu';
import { MENU_GROUP, MENU_PANEL, MenuRow, MenuSection } from './MenuRow';

const OBS_WORDS = { copied: 'Link copied', failed: 'Couldn’t copy. Add ?view=stage to this page’s address.' };

export interface MoreMenuProps {
  menu: MenuState;
  role: Role | null;
  companion: boolean | undefined;
  hostName: string | null;
  levels: { open: boolean; turnedDown: boolean; onToggle(): void };
  prompter: { open: boolean; scriptWaiting: boolean; onToggle(): void };
  board: { open: boolean; onToggle(): void } | null;
  rundown: { open: boolean; onToggle(): void } | null;
  hand: { raised: boolean; onToggle(): void } | null;
  onReact: ((reaction: Reaction) => void) | undefined;
  popOut: { peers: readonly RemotePeer[]; popped: MediaStream | null; onPopOut(stream: MediaStream | null): void } | null;
  incomingVideo: { off: boolean; onChange(off: boolean): void } | null;
  sendLater: { on: boolean; locked: boolean; onChange(on: boolean): void } | null;
  onShortcuts(): void;
}

/** The More key and its menu: each role's tools and rarer switches. A null prop draws no row. */
export function MoreMenu({
  menu,
  role,
  companion,
  hostName,
  levels,
  prompter,
  board,
  rundown,
  hand,
  onReact,
  popOut,
  incomingVideo,
  sendLater,
  onShortcuts,
}: MoreMenuProps): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const singleKeys = useSingleKeys();
  // Said as well as shown: a row's note is not a live region.
  const obs = useCopy({ say: OBS_WORDS });
  // A present-only device keeps its two controls outside this menu: the rundown key and the shortcuts button.
  if (companion) return null;
  const isHost = role === 'host';

  // The key has focus before the row acts: the shortcuts dialog hands focus back to what had it as it opened.
  const leave = (act: () => void) => {
    box.current?.querySelector('button')?.focus();
    menu.close();
    act();
  };

  const teleprompter = (
    <MenuRow
      role="menuitemcheckbox"
      checked={prompter.open}
      icon="subject"
      note={prompter.scriptWaiting ? `${hostName ?? 'The host'} sent a script` : undefined}
      onClick={() => leave(prompter.onToggle)}
    >
      Teleprompter
    </MenuRow>
  );
  const sounds = board && (
    <MenuRow role="menuitemcheckbox" checked={board.open} icon="music_note" onClick={() => leave(board.onToggle)}>
      Sounds
    </MenuRow>
  );
  const volume = (
    <MenuRow
      role="menuitemcheckbox"
      checked={levels.open}
      icon="volume_up"
      note={
        levels.turnedDown
          ? 'Someone is turned down'
          : isHost || role === 'producer'
            ? undefined
            : 'Only changes what you hear'
      }
      onClick={() => leave(levels.onToggle)}
    >
      Volume
    </MenuRow>
  );
  const raiseHand = hand && (
    <MenuRow role="menuitemcheckbox" checked={hand.raised} icon="pan_tool" onClick={() => leave(hand.onToggle)}>
      Raise hand
    </MenuRow>
  );
  const reactions = onReact && <ReactionMenu onReact={(reaction) => leave(() => onReact(reaction))} />;
  const popOuts = popOut?.peers.map(
    ({ peerId, name, stream }) =>
      stream && (
        <MenuRow
          key={peerId}
          role="menuitemcheckbox"
          checked={popOut.popped === stream}
          icon="picture_in_picture_alt"
          note={isHost ? 'Float their picture in a window' : undefined}
          onClick={() => leave(() => popOut.onPopOut(popOut.popped === stream ? null : stream))}
        >
          {`Pop out ${name || 'Guest'}`}
        </MenuRow>
      )
  );
  const stopVideo = incomingVideo && (
    <MenuRow
      role="menuitemcheckbox"
      checked={incomingVideo.off}
      icon="visibility_off"
      note="You still hear everyone"
      onClick={() => leave(() => incomingVideo.onChange(!incomingVideo.off))}
    >
      Stop incoming video
    </MenuRow>
  );

  return (
    // On a phone the menu is centred on the bar: centred on this key it would leave the screen.
    <div ref={box} data-picker-container className="relative inline-flex max-sm:static">
      <ControlButton
        icon="more_horiz"
        text="More"
        label={
          prompter.scriptWaiting
            ? 'More, 1 script waiting'
            : levels.turnedDown
              ? 'More, someone is turned down'
              : 'More'
        }
        badge={prompter.scriptWaiting ? 1 : levels.turnedDown}
        variant={menu.open ? 'open' : 'default'}
        popup={{ open: menu.open }}
        onClick={menu.toggle}
      />
      <Menu
        open={menu.open}
        onClose={menu.close}
        label="More"
        className={`${MENU_PANEL} w-70 left-1/2 -translate-x-1/2`}
      >
        {isHost ? (
          <>
            <MenuSection title="Show tools">
              {teleprompter}
              {rundown && (
                <MenuRow role="menuitemcheckbox" checked={rundown.open} icon="list" onClick={() => leave(rundown.onToggle)}>
                  Rundown
                </MenuRow>
              )}
              {sounds}
              {volume}
            </MenuSection>
            <MenuSection title="In the call">
              {raiseHand}
              {reactions}
            </MenuSection>
            <MenuSection title="View">
              {popOuts}
              {stopVideo}
            </MenuSection>
          </>
        ) : (
          role !== 'producer' && (
            <>
              <MenuSection title="In the call">
                {raiseHand}
                {reactions}
                {teleprompter}
                {volume}
                {sounds}
              </MenuSection>
              <MenuSection title="Connection and view">
                {sendLater && (
                  <MenuRow
                    role="menuitemcheckbox"
                    checked={sendLater.on}
                    icon="send"
                    note={`Goes to ${hostName ?? 'the host'} after the take. Keep this tab open.`}
                    disabled={sendLater.locked}
                    onClick={() => leave(() => sendLater.onChange(!sendLater.on))}
                  >
                    Send my recording later
                  </MenuRow>
                )}
                {stopVideo}
                {popOuts}
              </MenuSection>
            </>
          )
        )}
        <div className={MENU_GROUP}>
          {role === 'producer' && (
            <>
              {teleprompter}
              {volume}
            </>
          )}
          {isHost && (
            <MenuRow
              icon="cast"
              note={obs.state === 'idle' ? 'Copy a link with no controls' : OBS_WORDS[obs.state]}
              // Not location.href: a host's own address can hold the token that makes them the host.
              onClick={() => void obs.copy(`${location.origin}${location.pathname}?view=stage`)}
            >
              Use in OBS
            </MenuRow>
          )}
          <MenuRow
            icon="keyboard"
            trailing={
              singleKeys && (
                <span aria-hidden="true" className="font-mono text-xs/4 font-medium text-fg-3">
                  ?
                </span>
              )
            }
            onClick={() => leave(onShortcuts)}
          >
            Keyboard shortcuts
          </MenuRow>
        </div>
      </Menu>
    </div>
  );
}
