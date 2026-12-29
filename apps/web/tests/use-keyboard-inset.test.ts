import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { keyboardInset, useKeyboardInset } from '@/hooks/use-keyboard-inset';

describe('keyboardInset', () => {
  it.each([
    ['nothing without a keyboard', { height: 844, scale: 1 }, 0],
    ['the height of a 300 px keyboard', { height: 544, scale: 1 }, 300],
    ['nothing for a pinch zoom', { height: 422, scale: 2 }, 0],
    ['the keyboard alone when the page is zoomed too', { height: 272, scale: 2 }, 300],
    ['whole pixels', { height: 543.6, scale: 1 }, 300],
    ['never less than nothing', { height: 900, scale: 1 }, 0],
  ])('is %s', (_what, viewport, inset) => {
    expect(keyboardInset(viewport, 844)).toBe(inset);
  });
});

describe('useKeyboardInset', () => {
  const kb = (el: HTMLElement) => el.style.getPropertyValue('--kb');
  function viewport(height: number) {
    const vv = Object.assign(new EventTarget(), { height, scale: 1 });
    vi.stubGlobal('visualViewport', vv);
    vi.stubGlobal('innerHeight', 844);
    return vv;
  }
  afterEach(() => vi.unstubAllGlobals());

  it.each(['resize', 'scroll'])('writes the inset on the element, and never on the page, on %s', (event) => {
    const vv = viewport(844);
    const el = document.createElement('div');
    renderHook(() => useKeyboardInset({ current: el }));
    vv.height = 544;
    vv.dispatchEvent(new Event(event));
    expect(kb(el)).toBe('300px');
    expect(kb(document.documentElement)).toBe('');
  });

  it('counts a keyboard that is already up', () => {
    viewport(544);
    const el = document.createElement('div');
    renderHook(() => useKeyboardInset({ current: el }));
    expect(kb(el)).toBe('300px');
  });

  it('takes the property away with it, and no longer listens', () => {
    const vv = viewport(544);
    const el = document.createElement('div');
    const { unmount } = renderHook(() => useKeyboardInset({ current: el }));
    unmount();
    expect(kb(el)).toBe('');
    vv.dispatchEvent(new Event('resize'));
    vv.dispatchEvent(new Event('scroll'));
    expect(kb(el)).toBe('');
  });

  it('does nothing in a browser without a visual viewport', () => {
    vi.stubGlobal('visualViewport', undefined);
    const el = document.createElement('div');
    const { unmount } = renderHook(() => useKeyboardInset({ current: el }));
    expect(kb(el)).toBe('');
    unmount();
  });
});
