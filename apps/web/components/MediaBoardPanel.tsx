'use client';

import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import type { MediaBoard, Pad } from '@/lib/media-board';
import { BOARD_SOUNDS, soundFile, type BoardSound } from '@/lib/board-sounds';
import { SOUND_FILES, fetchSoundFile, type SoundFile } from '@/lib/sound-files';
import { Icon } from './Icon';
import { Button } from './ui/Button';

// Out here, so that it stays the same function and React calls it once.
const takeFocus = (el: HTMLElement | null) => el?.focus();

/**
 * Pads for intros, stingers and ad reads. Firing one plays it into the call and
 * drops a chapter marker, so the moment is findable in post.
 */
export function MediaBoardPanel({
  board,
  midTake = false,
  micOffInTake = false,
  marks,
  onFire,
}: {
  board: MediaBoard | null;
  /** Made during this take, whose recording therefore has no pads. */
  midTake?: boolean | undefined;
  /** Made during this take, which records the pads only while the microphone is on; it is off. */
  micOffInTake?: boolean | undefined;
  /** False for a guest the host left out of the recording: the host drops that guest's markers. */
  marks: boolean;
  onFire: (name: string) => void;
}): ReactNode {
  const [error, setError] = useState<string | null>(null);
  // A second click before the first pad is on the board would add it twice.
  const [adding, setAdding] = useState(false);
  // The pad that takes the focus from the button that added it.
  const [heir, setHeir] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // The pads and what is playing live on the board, not here: the panel unmounts
  // while a pad plays on, and a local copy came back wrong.
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => board?.onPadEnded(refresh), [board]);

  if (!board) return <p className="p-4 text-sm/5 text-fg-2">Sounds aren’t available in this call.</p>;
  const { pads } = board;

  async function addFiles(files: FileList | null) {
    if (!board || !files) return;
    setError(null);
    for (const f of Array.from(files)) {
      try {
        await board.load(f);
      } catch {
        setError(`Could not decode ${f.name}. Use WAV, MP3, or M4A.`);
      }
    }
    refresh();
  }

  async function addSound(sound: BoardSound | SoundFile, button: HTMLElement) {
    if (!board) return;
    setError(null);
    setAdding(true);
    try {
      const pad = await board.load('file' in sound ? await fetchSoundFile(sound) : soundFile(sound));
      if (sound.bed) {
        board.setLoop(pad.id, true);
        board.setFade(pad.id, true);
      }
      // The button goes, and on the page itself one letter switches the microphone.
      if ([button, document.body].includes(document.activeElement as HTMLElement)) setHeir(pad.id);
    } catch {
      setError(`Could not add ${sound.name}.`);
    }
    setAdding(false);
  }

  function toggle(pad: Pad) {
    if (!board) return;
    if (board.isPlaying(pad.id)) {
      board.stop(pad.id);
    } else {
      board.play(pad.id);
      onFire(pad.name);
    }
    refresh();
  }

  // A sound already on the board is not offered again.
  const ready = [...BOARD_SOUNDS, ...SOUND_FILES].filter((s) => !pads.some((p) => p.name === s.name));

  return (
    // 44px to tap on a phone.
    <div className="flex flex-col items-start gap-4 p-4 text-sm/5 text-fg-2 max-sm:[&_button]:min-h-11">
      {error && (
        <p role="alert" className="text-rec wrap-anywhere">
          {error}
        </p>
      )}
      {pads.length > 0 && (
        // In rem: two beside each other, and one where large text leaves no room for "Playing" in half of it.
        <div role="group" aria-label="Sounds" className="grid w-full grid-cols-[repeat(auto-fill,minmax(min(100%,8rem),1fr))] gap-2">
          {pads.map((pad) => {
            const playing = board.isPlaying(pad.id);
            return (
              <div key={pad.id} className="flex min-w-0 flex-col gap-2">
                {/* The name comes first for a screen reader, and lies under the state. */}
                <button
                  type="button"
                  ref={pad.id === heir ? takeFocus : undefined}
                  onClick={() => toggle(pad)}
                  aria-pressed={playing}
                  title={pad.name}
                  className={`flex h-20 w-full cursor-pointer flex-col-reverse justify-between gap-2 rounded-lg border p-3 text-left font-semibold ${
                    playing ? 'border-primary bg-primary text-primary-fg' : 'border-hairline bg-control text-fg hover:bg-hover'
                  }`}
                >
                  <span className="w-full truncate">{pad.name}</span>{' '}
                  <span className={`flex w-full items-center justify-between gap-2 text-xs/4 ${playing ? '' : 'font-medium text-fg-2'}`}>
                    <Icon name={playing ? 'volume_up' : 'music_note'} size={20} className="shrink-0" />
                    <span className="whitespace-nowrap">{playing ? 'Playing' : `${(pad.durationMs / 1000).toFixed(1)} s`}</span>
                  </span>
                </button>
                <div className="flex flex-wrap gap-2">
                  <Button
                    kind={pad.loop ? 'primary' : 'secondary'}
                    size="sm"
                    aria-pressed={!!pad.loop}
                    aria-label={`Loop ${pad.name}`}
                    title="Repeat until stopped"
                    onClick={() => {
                      board.setLoop(pad.id, !pad.loop);
                      refresh();
                    }}
                  >
                    Loop
                  </Button>
                  <Button
                    kind={pad.fade ? 'primary' : 'secondary'}
                    size="sm"
                    aria-pressed={!!pad.fade}
                    aria-label={`Fade ${pad.name}`}
                    title="Fade in when fired, fade out when stopped"
                    onClick={() => {
                      board.setFade(pad.id, !pad.fade);
                      refresh();
                    }}
                  >
                    Fade
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <Button kind="secondary" icon="add" onClick={() => inputRef.current?.click()}>
        Add a sound
      </Button>
      <input ref={inputRef} type="file" accept="audio/*" multiple hidden onChange={(e) => void addFiles(e.target.files)} />
      {ready.length > 0 && (
        <div role="group" aria-label="Ready sounds" className="flex flex-wrap gap-2">
          <span aria-hidden="true" className="w-full font-semibold text-fg">
            Ready sounds
          </span>
          {ready.map((s) => (
            <Button
              key={s.name}
              kind="secondary"
              size="sm"
              icon="add"
              disabled={adding}
              aria-label={`Add ${s.name}`}
              onClick={(e) => void addSound(s, e.currentTarget)}
            >
              {s.name}
            </Button>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-2">
        {/* Honest about the known gap, and only while it applies. A take already
            running when the board is made keeps its recorder's track: where
            the pads cannot be mixed into that track the take has none of them,
            and where they can it has them only while the microphone is on. */}
        {midTake && <p className="text-warn">This take keeps your mic only. Sounds are recorded from the next take.</p>}
        {micOffInTake && (
          <p role="status" className="text-warn">
            Your microphone is off, so this take is not recording the sounds you play. Turn it on to record them.
          </p>
        )}
        <p>Sounds mix into your video’s audio, not into your studio audio.</p>
        {marks && <p>Each sound you play adds a marker during a take.</p>}
      </div>
    </div>
  );
}
