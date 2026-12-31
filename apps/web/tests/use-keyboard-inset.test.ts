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

  // jsdom lays nothing out, so the box is stubbed.
  function boxedAt(bottom: number) {
    const at = { bottom };
    const box = document.createElement('div');
    vi.spyOn(box, 'getBoundingClientRect').mockImplementation(() => at as DOMRect);
    const el = document.createElement('div');
    Object.defineProperty(el, 'offsetParent', { value: box });
    return { at, box, el };
  }

  it.each([
    ['takes off what lies under the box, which the keyboard covers first', 744, '200px'],
    ['is nothing while the keyboard ends below the box', 500, '0px'],
    ['is the whole keyboard over a box that ends at or below the window', 900, '300px'],
  ])('%s', (_what, bottom, inset) => {
    viewport(544);
    const { el } = boxedAt(bottom);
    renderHook(() => useKeyboardInset({ current: el }));
    expect(kb(el)).toBe(inset);
  });

  it('follows the box when the bar under it changes its height, and when the page scrolls', () => {
    let resized = () => {};
    const watched: Element[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(changed: () => void) {
          resized = changed;
        }
        observe(it: Element) {
          watched.push(it);
        }
        disconnect() {
          watched.length = 0;
        }
      }
    );
    viewport(544);
    const { at, box, el } = boxedAt(744);
    const { unmount } = renderHook(() => useKeyboardInset({ current: el }));
    expect(watched).toEqual([box]);
    at.bottom = 700;
    resized();
    expect(kb(el)).toBe('156px');
    at.bottom = 720;
    // Inside the page, where the event does not bubble.
    document.body.dispatchEvent(new Event('scroll'));
    expect(kb(el)).toBe('176px');
    unmount();
    expect(watched).toEqual([]);
    document.body.dispatchEvent(new Event('scroll'));
    expect(kb(el)).toBe('');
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
