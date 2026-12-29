import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The choice is read once per page, so each case starts from a fresh module, as a reload does.
const load = () => import('@/lib/mirror');

beforeEach(() => {
  vi.resetModules();
  localStorage.removeItem('om_mirror');
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem('om_mirror');
});

describe('mirror', () => {
  it('is on until this browser stored "0", and on for any other value', async () => {
    expect((await load()).mirrorOn()).toBe(true);

    vi.resetModules();
    localStorage.setItem('om_mirror', '0');
    expect((await load()).mirrorOn()).toBe(false);

    vi.resetModules();
    localStorage.setItem('om_mirror', 'no');
    expect((await load()).mirrorOn()).toBe(true);
  });

  it('keeps the choice across a reload', async () => {
    (await load()).setMirror(false);
    vi.resetModules();
    const again = await load();
    expect(again.mirrorOn()).toBe(false);
    again.setMirror(true);
    vi.resetModules();
    expect((await load()).mirrorOn()).toBe(true);
  });

  it('calls a listener after a change, with the new choice already readable, and not after it unsubscribed', async () => {
    const { mirrorOn, onMirrorChange, setMirror } = await load();
    const seen: boolean[] = [];
    const off = onMirrorChange(() => seen.push(mirrorOn()));
    setMirror(false);
    setMirror(false);
    setMirror(true);
    expect(seen).toEqual([false, true]);
    off();
    setMirror(false);
    expect(seen).toEqual([false, true]);
  });

  it('reads as on when storage throws, and a choice then lasts for the page', async () => {
    const closed = () => {
      throw new Error('storage is closed');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(closed);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(closed);
    const { mirrorOn, setMirror } = await load();
    expect(mirrorOn()).toBe(true);
    setMirror(false);
    expect(mirrorOn()).toBe(false);
  });
});
