'use client';

import type { Dispatch, SetStateAction } from 'react';
import type { Role } from '@openmeet/protocol';
import type { CallPhase } from '@/hooks/useRoom';
import type { MediaBoard } from '@/lib/media-board';
import type { Reaction } from '@/lib/reactions';
import { ControlButton } from '../ControlButton';
import { ReactionMenu } from '../ReactionMenu';

type Toggle = Dispatch<SetStateAction<boolean>>;

export interface MoreMenuProps {
  role: Role | null;
  companion: boolean | undefined;
  levels: { levelsOpen: boolean; setLevelsOpen: Toggle; turnedDown: boolean };
  prompter: { prompterOpen: boolean; setPrompterOpen: Toggle; scriptWaiting: boolean };
  board: {
    boardOpen: boolean;
    setBoardOpen: Toggle;
    board: MediaBoard | null;
    setBoard: (board: MediaBoard | null) => void;
    onOpenMediaBoard: () => MediaBoard | null;
    setBoardMidTake: Toggle;
    phase: CallPhase;
    setPeopleOpen: Toggle;
  };
  rundown: { hasRundown: boolean; rundownOpen: boolean; setRundownOpen: Toggle };
  hand: {
    handRaised: boolean;
    onSetHandRaised: ((raised: boolean) => void) | undefined;
    onReact: ((reaction: Reaction) => void) | undefined;
  };
}

export function MoreMenu({ role, companion, levels, prompter, board, rundown, hand }: MoreMenuProps) {
  const { levelsOpen, setLevelsOpen, turnedDown } = levels;
  const { prompterOpen, setPrompterOpen, scriptWaiting } = prompter;
  const { boardOpen, setBoardOpen, setBoard, onOpenMediaBoard, setBoardMidTake, phase, setPeopleOpen } = board;
  const { hasRundown, rundownOpen, setRundownOpen } = rundown;
  const { handRaised, onSetHandRaised, onReact } = hand;
  return (
    <>
      {!companion && (
        <>
          {/* Not on a present-only device: it plays nobody. */}
          <ControlButton
            icon="levels"
            label={levelsOpen ? 'Hide levels' : turnedDown ? 'Levels (someone is turned down)' : 'Levels'}
            badge={turnedDown}
            variant={levelsOpen ? 'active' : 'default'}
            onClick={() => setLevelsOpen((o) => !o)}
          />
          <ControlButton
            icon="script"
            label={prompterOpen ? 'Hide teleprompter' : 'Show teleprompter'}
            shortcut="T"
            variant={prompterOpen ? 'active' : 'default'}
            onClick={() => setPrompterOpen((o) => !o)}
            badge={scriptWaiting}
          />
          {/* The board mixes into your mic, and a producer has none. */}
          {role !== 'producer' && (
            <ControlButton
              icon="board"
              label={boardOpen ? 'Hide media board' : 'Media board'}
              variant={boardOpen ? 'active' : 'default'}
              onClick={() => {
                if (!boardOpen && !board.board) {
                  setBoard(onOpenMediaBoard());
                  setBoardMidTake(phase === 'recording');
                }
                setBoardOpen((o) => !o);
                setPeopleOpen(false);
              }}
            />
          )}
        </>
      )}
      {hasRundown && (
        <ControlButton
          icon="list"
          label={rundownOpen ? 'Hide rundown' : 'Show rundown'}
          variant={rundownOpen ? 'active' : 'default'}
          onClick={() => setRundownOpen((o) => !o)}
        />
      )}
      {/* Not for a producer or a present-only device: they have no tile for
          the mark. Below sm only while the hand is up, so that it can
          always be lowered: with a take running a phone's second row is
          full, and one more button puts Leave on a third. */}
      {onSetHandRaised && !companion && role !== 'producer' && (
        <div className={`relative items-center rounded-full bg-[#3c4043] ${handRaised ? 'inline-flex' : 'hidden sm:inline-flex'}`}>
          <ControlButton
            icon="hand"
            label={handRaised ? 'Lower hand' : 'Raise hand'}
            variant={handRaised ? 'active' : 'default'}
            onClick={() => onSetHandRaised(!handRaised)}
          />
          {onReact && <ReactionMenu onReact={onReact} />}
        </div>
      )}
    </>
  );
}
