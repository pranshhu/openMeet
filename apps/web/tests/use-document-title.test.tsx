import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { roomTitle, hiddenTitle, useDocumentTitle } from '@/hooks/use-document-title';
import type { RoomPhase } from '@/hooks/useRoom';

let hidden = false;
const show = (visible: boolean) =>
  act(() => {
    hidden = !visible;
    document.dispatchEvent(new Event('visibilitychange'));
  });

beforeEach(() => {
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.title = 'openMeet';
});

afterEach(() => {
  Reflect.deleteProperty(document, 'hidden');
});

describe('roomTitle', () => {
  const phases: [RoomPhase, string, string][] = [
    ['lobby', 'Get ready · my-show · openMeet', 'Get ready · openMeet'],
    ['in-call', 'In my-show · openMeet', 'In a call · openMeet'],
    ['recording', 'In my-show · openMeet', 'In a call · openMeet'],
    ['finalizing', 'In my-show · openMeet', 'In a call · openMeet'],
    ['done', 'In my-show · openMeet', 'In a call · openMeet'],
    ['waiting', 'Waiting · my-show · openMeet', 'Waiting · openMeet'],
    ['connecting', 'Waiting · my-show · openMeet', 'Waiting · openMeet'],
    ['peer-left', 'Waiting · my-show · openMeet', 'Waiting · openMeet'],
    ['checking', 'openMeet', 'openMeet'],
    ['not-found', 'openMeet', 'openMeet'],
    ['full', 'openMeet', 'openMeet'],
    ['replaced', 'openMeet', 'openMeet'],
    ['removed', 'openMeet', 'openMeet'],
    ['refused', 'openMeet', 'openMeet'],
    ['error', 'openMeet', 'openMeet'],
    ['left', 'openMeet', 'openMeet'],
  ];

  it.each(phases)('names the %s screen, with the room a host named and without a random slug', (phase, named, random) => {
    expect(roomTitle(phase, 'my-show')).toBe(named);
    expect(roomTitle(phase, 'abc-defg-hij')).toBe(random);
  });
});

describe('hiddenTitle', () => {
  const base = 'In my-show · openMeet';

  it('is the base when nothing is going on', () => {
    expect(hiddenTitle({ base, recording: false, unread: 0, knocks: [] })).toBe(base);
  });

  it('marks a take and counts unread messages', () => {
    expect(hiddenTitle({ base, recording: true, unread: 0, knocks: [] })).toBe(`● REC ${base}`);
    expect(hiddenTitle({ base, recording: false, unread: 2, knocks: [] })).toBe(`(2) ${base}`);
    expect(hiddenTitle({ base, recording: true, unread: 3, knocks: [] })).toBe(`● REC (3) ${base}`);
  });

  it('names one person at the door in place of the base, and counts them', () => {
    expect(hiddenTitle({ base, recording: false, unread: 0, knocks: ['Sam'] })).toBe('(1) Sam wants to join');
    expect(hiddenTitle({ base, recording: true, unread: 2, knocks: ['Sam'] })).toBe('● REC (3) Sam wants to join');
  });

  it('counts several people at the door', () => {
    expect(hiddenTitle({ base, recording: false, unread: 0, knocks: ['Sam', 'Bo'] })).toBe('(2) 2 people want to join');
    expect(hiddenTitle({ base, recording: false, unread: 1, knocks: ['Sam', 'Bo', 'Cy'] })).toBe(
      '(4) 3 people want to join'
    );
  });
});

describe('useDocumentTitle', () => {
  const base = 'In a call · openMeet';
  const useTitle = ({ recording, unread }: { recording: boolean; unread: number }) =>
    useDocumentTitle(base, hiddenTitle({ base, recording, unread, knocks: [] }));

  it('sets the base while the page is visible, and puts back the title it found when it unmounts', () => {
    const { rerender, unmount } = renderHook(useTitle, { initialProps: { recording: false, unread: 0 } });
    expect(document.title).toBe(base);
    rerender({ recording: true, unread: 4 });
    expect(document.title).toBe(base);
    unmount();
    expect(document.title).toBe('openMeet');
  });

  it('follows a new base while the page is visible and the hidden title stays the same', () => {
    const { rerender } = renderHook(({ visible }) => useDocumentTitle(visible, 'Sam wants to join'), {
      initialProps: { visible: 'Waiting · openMeet' },
    });
    rerender({ visible: base });
    expect(document.title).toBe(base);
  });

  it('prefixes the title with the unread count while hidden and loses it when visible', () => {
    hidden = true;
    const { rerender } = renderHook(useTitle, { initialProps: { recording: false, unread: 0 } });
    expect(document.title).toBe(base);
    rerender({ recording: false, unread: 2 });
    expect(document.title).toBe(`(2) ${base}`);

    show(true);
    expect(document.title).toBe(base);
  });

  it('prefixes the title with ● REC while hidden during a take, including the unread count', () => {
    hidden = true;
    const { rerender, unmount } = renderHook(useTitle, { initialProps: { recording: true, unread: 0 } });
    expect(document.title).toBe(`● REC ${base}`);

    rerender({ recording: true, unread: 3 });
    expect(document.title).toBe(`● REC (3) ${base}`);

    show(true);
    expect(document.title).toBe(base);

    show(false);
    expect(document.title).toBe(`● REC (3) ${base}`);

    unmount();
    expect(document.title).toBe('openMeet');
  });

  it('stops listening once unmounted', () => {
    const { unmount } = renderHook(useTitle, { initialProps: { recording: true, unread: 1 } });
    unmount();
    show(false);
    expect(document.title).toBe('openMeet');
  });
});
