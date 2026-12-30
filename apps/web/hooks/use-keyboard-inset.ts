'use client';

import { useEffect, type RefObject } from 'react';

/** How much of the window's height the on-screen keyboard takes. The scale is in it so that a pinch zoom is no keyboard. */
export function keyboardInset(vv: Pick<VisualViewport, 'height' | 'scale'>, innerHeight: number): number {
  return Math.max(0, Math.round(innerHeight - vv.height * vv.scale));
}

/** Keeps `--kb` on the element at the keyboard's height. Not React state: it changes at frame rate while the keyboard slides. */
export function useKeyboardInset(target: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = target.current;
    const vv = window.visualViewport;
    if (!el || !vv) return;
    const write = () => el.style.setProperty('--kb', `${keyboardInset(vv, window.innerHeight)}px`);
    write();
    vv.addEventListener('resize', write);
    vv.addEventListener('scroll', write);
    return () => {
      vv.removeEventListener('resize', write);
      vv.removeEventListener('scroll', write);
      el.style.removeProperty('--kb');
    };
  }, [target]);
}
