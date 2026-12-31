'use client';

import { useEffect, useRef, useState } from 'react';
import type { PresentedSlides } from '@/lib/slides';
import { Button } from '@/components/ui/Button';
import { modalOpen } from '@/components/ui/Dialog';

const SLIDE_KEYS = new Set(['ArrowRight', 'PageDown', 'ArrowLeft', 'PageUp']);

/**
 * Turns the deck this page presents. It starts from the slide the deck is on:
 * the call screen is unmounted while the page shows "Everyone else left", and
 * the deck keeps its place. Mount it keyed by the deck, so a second deck
 * starts from its own first slide.
 *
 * The arrow keys and Page Up and Down, which a presentation clicker sends,
 * press its buttons. They are not single letters, so they stay on when the
 * single keys are off, and they are left alone wherever a field, a list or a
 * fader uses them, inside a dialog, and while the strip is `covered`.
 */
export function SlideControls({ slides, covered }: { slides: PresentedSlides; covered?: boolean }) {
  const [current, setCurrent] = useState(slides.index);
  const go = (i: number) => {
    setCurrent(i);
    void slides.show(i);
  };
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (covered) return;
    const onKey = (e: KeyboardEvent) => {
      if (!SLIDE_KEYS.has(e.key)) return;
      // The page behind a modal is not the one being used.
      if (modalOpen()) return;
      // A held key would race through the deck; Alt+Left is the browser's Back.
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if ((e.target as Element | null)?.closest?.('input, textarea, select, [contenteditable], [role="dialog"]')) return;
      // Nobody can see where the deck is while the strip is not drawn.
      if (row.current?.checkVisibility?.() === false) return;
      // The page behind would scroll, also when the button is disabled.
      e.preventDefault();
      row.current?.querySelector<HTMLButtonElement>(`button[aria-keyshortcuts~="${e.key}"]`)?.click();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [covered]);
  return (
    <div ref={row} role="group" aria-label="Slides" className="flex min-h-16 shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-hairline py-2">
      <Button
        kind="secondary"
        size="lg"
        aria-keyshortcuts="ArrowLeft PageUp"
        disabled={current <= 0}
        onClick={() => go(current - 1)}
      >
        Previous
      </Button>
      <span aria-live="polite" className="text-base/6 font-semibold whitespace-nowrap tabular-nums text-fg">
        Slide {current + 1} of {slides.count}
      </span>
      <Button
        size="lg"
        aria-keyshortcuts="ArrowRight PageDown"
        disabled={current >= slides.count - 1}
        onClick={() => go(current + 1)}
      >
        Next
      </Button>
    </div>
  );
}
