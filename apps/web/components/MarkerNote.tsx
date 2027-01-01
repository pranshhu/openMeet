'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
import { MAX_MARKER_LABEL_LENGTH, type ChapterMarker } from '@/lib/sync-report';
import { singleKeysOn } from '@/hooks/use-single-keys';
import { isComposing } from '@/lib/ime';
import { Button } from './ui/Button';
import { modalOpen } from './ui/Dialog';

/**
 * The note field that is open, for one take: on a marker that is there already, or, with none, for one that Save adds
 * at `openedAt`. N opens it, as M drops a bare marker, and like M it is ignored while the person is typing somewhere.
 * The field closes when the take ends, so the next take never starts with it open.
 */
export function useMarkerNote(recording: boolean): {
  note: { marker: ChapterMarker | null; openedAt: number } | null;
  openNote(marker?: ChapterMarker): void;
  closeNote(): void;
} {
  const [note, setNote] = useState<{ marker: ChapterMarker | null; openedAt: number } | null>(null);
  const openNote = (marker?: ChapterMarker) => {
    // Typing takes seconds, and the moment is the one the field opened at.
    const openedAt = Date.now();
    // Asked for no marker in particular, a field that is open already stays, with what is typed in it.
    // A new object all the same, so CallStage sees the press and brings the field out from under chat.
    setNote((open) => (marker || !open ? { marker: marker ?? null, openedAt } : { ...open }));
  };
  useEffect(() => {
    if (!recording) {
      setNote(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'n' && e.key !== 'N') return;
      // The single keys can be switched off; the choice is asked as the key arrives.
      if (!singleKeysOn()) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (modalOpen()) return;
      // The field takes focus while this key is still being handled; cancelling
      // the key keeps its letter out of the note.
      e.preventDefault();
      openNote();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [recording]);
  return { note, openNote, closeNote: () => setNote(null) };
}

/** One line to type a note for a chapter marker. Enter saves it; Escape and the close button save nothing. */
export function MarkerNote({
  at,
  onSave,
  onClose,
  className = 'top-3 flex',
}: {
  /** The marker's time; null on a guest's page, which does not know the host's. */
  at: string | null;
  onSave: (note: string) => void;
  onClose: () => void;
  /** Where it sits in its positioned parent, and whether it is shown. */
  className?: string | undefined;
}): ReactNode {
  const [text, setText] = useState('');
  const note = text.trim();
  return (
    // The band lets clicks through; only the field itself takes them. NoticeTray makes room by `peer` and `data-note`.
    <div
      role="dialog"
      aria-label="Note for this marker"
      data-note
      className={`peer pointer-events-none absolute inset-x-0 z-30 justify-center px-4 ${className}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (note) onSave(note);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !isComposing(e)) onClose();
        }}
        className="pointer-events-auto flex w-full max-w-140 flex-wrap items-center gap-2 rounded-2xl border border-hairline bg-float p-2 text-sm/5 text-fg shadow-elev max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11 sm:gap-3 sm:pl-4"
      >
        {/* A phone has room for the field alone. */}
        <Icon name="bookmark" size={20} className="shrink-0 text-fg-2 max-sm:hidden" />
        <span className="shrink-0 font-semibold max-sm:sr-only">
          {at === null ? (
            'New marker'
          ) : (
            <>
              Marker at <span className="font-mono font-medium">{at}</span>
            </>
          )}
        </span>
        {/* The basis is one line at normal text; at 200 % on a phone the keys go under it.
            Opened only by a press, to type, so it takes the keyboard on a phone too. The box shows focus in place of the
            input's own outline, and the text is 16 px on a touch screen, so iOS does not zoom into the field. */}
        <div className="flex h-10 min-w-0 flex-1 basis-32 items-center rounded-lg border border-edge bg-control px-3 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring max-sm:h-11">
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={MAX_MARKER_LABEL_LENGTH}
            placeholder="What’s happening here?"
            aria-label="Note for this marker"
            enterKeyHint="done"
            className="w-full min-w-0 bg-transparent outline-hidden placeholder:text-fg-2 pointer-coarse:text-base/6"
          />
        </div>
        <Button type="submit" disabled={!note}>
          Save
        </Button>
        <Button kind="ghost" size="sm" aria-label="Close note" title="Close note" onClick={onClose}>
          <Icon name="close" size={16} />
        </Button>
      </form>
    </div>
  );
}
