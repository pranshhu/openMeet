'use client';

import { useEffect, type RefObject } from 'react';

/** How much of the window's height the on-screen keyboard takes. The scale is in it so that a pinch zoom is no keyboard. */
export function keyboardInset(vv: Pick<VisualViewport, 'height' | 'scale'>, innerHeight: number): number {
  return Math.max(0, Math.round(innerHeight - vv.height * vv.scale));
}

/**
 * Keeps `--kb` on the element at how far the keyboard reaches into the box the element is placed in: what lies under that
 * box, as the control bar does, is covered first. Not React state: it changes at frame rate while the keyboard slides.
 */
export function useKeyboardInset(target: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = target.current;
    const vv = window.visualViewport;
    if (!el || !vv) return;
    const box = el.offsetParent;
    const write = () => {
      const inset = keyboardInset(vv, window.innerHeight);
      // Measured only while a keyboard is up, as every scroll on the page asks.
      const under = inset && box ? Math.max(0, window.innerHeight - box.getBoundingClientRect().bottom) : 0;
      el.style.setProperty('--kb', `${Math.max(0, Math.round(inset - under))}px`);
    };
    write();
    const watch = box && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(write) : null;
    if (box) watch?.observe(box);
    // The page scrolls in an element of its own, and that event does not bubble.
    window.addEventListener('scroll', write, true);
    vv.addEventListener('resize', write);
    vv.addEventListener('scroll', write);
    return () => {
      watch?.disconnect();
      window.removeEventListener('scroll', write, true);
      vv.removeEventListener('resize', write);
      vv.removeEventListener('scroll', write);
      el.style.removeProperty('--kb');
    };
  }, [target]);
}
