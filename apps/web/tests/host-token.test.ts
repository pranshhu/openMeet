import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  canStoreHostToken,
  storeHostToken,
  getHostToken,
  clearHostToken,
  getLastHostRoom,
  clearLastHostRoom,
} from '@/lib/host-token';

beforeEach(() => {
  localStorage.clear();
  try { sessionStorage.clear(); } catch { /* not present in this env */ }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('host token storage', () => {
  // Rooms are reusable, so "host" has to survive closing the tab. With
  // sessionStorage the creator silently became a guest in their own room.
  it('persists across tabs, not just the creating one', () => {
    expect(storeHostToken('abc-defg-hij', 'tok123')).toBe(true);
    expect(getHostToken('abc-defg-hij')).toBe('tok123');
    expect(localStorage.getItem('om_host_abc-defg-hij')).toBe('tok123');
  });

  it('keeps rooms separate', () => {
    expect(storeHostToken('room-one', 'tok-one')).toBe(true);
    expect(getHostToken('room-two')).toBeNull();
  });

  it('promotes a legacy sessionStorage token instead of demoting the host', () => {
    // Someone mid-session when this shipped would otherwise lose host status.
    sessionStorage.setItem('om_host_leg-acyy-aaa', 'legacy-tok');
    expect(getHostToken('leg-acyy-aaa')).toBe('legacy-tok');
    expect(localStorage.getItem('om_host_leg-acyy-aaa')).toBe('legacy-tok');
  });

  it('reads a legacy token without writing it when told not to promote', () => {
    // Two stores of their own: this environment's share one map.
    const store = (held: Map<string, string>) => ({
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => void held.set(k, v),
    });
    const local = new Map<string, string>();
    vi.stubGlobal('localStorage', store(local));
    vi.stubGlobal('sessionStorage', store(new Map([['om_host_leg-acyy-bbb', 'legacy-tok']])));
    expect(getHostToken('leg-acyy-bbb', { promote: false })).toBe('legacy-tok');
    expect(getHostToken('room-none', { promote: false })).toBeNull();
    expect([...local]).toEqual([]);
    expect(getHostToken('leg-acyy-bbb')).toBe('legacy-tok');
    expect([...local]).toEqual([
      ['om_host_leg-acyy-bbb', 'legacy-tok'],
      ['om_last_host', 'leg-acyy-bbb'],
    ]);
    expect(getHostToken('leg-acyy-bbb', { promote: false })).toBe('legacy-tok');
  });

  it('clears from both stores', () => {
    storeHostToken('x', 'a');
    sessionStorage.setItem('om_host_x', 'a');
    clearHostToken('x');
    expect(getHostToken('x')).toBeNull();
  });

  it('canStoreHostToken returns true and leaves no om_probe key behind', () => {
    expect(canStoreHostToken()).toBe(true);
    expect(localStorage.getItem('om_probe')).toBeNull();
  });

  it('canStoreHostToken returns false when setItem throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(canStoreHostToken()).toBe(false);
  });

  it('canStoreHostToken returns false when removeItem throws', () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(canStoreHostToken()).toBe(false);
  });

  it('canStoreHostToken returns false on a silent no-op write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {});
    expect(canStoreHostToken()).toBe(false);
  });

  it('canStoreHostToken returns false when setItem throws only for values longer than 60 characters', () => {
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (v.length > 60) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, k, v);
    });
    expect(canStoreHostToken()).toBe(false);
  });

  it('storeHostToken returns false when setItem throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(storeHostToken('my-show', 'tok-1')).toBe(false);
  });

  it('storeHostToken returns false on a silent no-op write, even with an older token under that slug', () => {
    localStorage.setItem('om_host_my-show', 'old-tok');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {});
    expect(storeHostToken('my-show', 'new-tok')).toBe(false);
    expect(localStorage.getItem('om_host_my-show')).toBe('old-tok');
    expect(storeHostToken('other-show', 'new-tok')).toBe(false);
  });

  it('stores only the slug under om_last_host and never writes the token to a second key', () => {
    expect(storeHostToken('my-show', 'tok-secret')).toBe(true);
    expect(localStorage.getItem('om_last_host')).toBe('my-show');
    const keysHoldingSecret: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)!;
      if (localStorage.getItem(k) === 'tok-secret') keysHoldingSecret.push(k);
    }
    expect(keysHoldingSecret).toEqual(['om_host_my-show']);
  });

  it('keeps earlier om_host_* keys when a newer room moves om_last_host', () => {
    expect(storeHostToken('room-a', 'tok-a')).toBe(true);
    expect(storeHostToken('room-b', 'tok-b')).toBe(true);
    expect(localStorage.getItem('om_host_room-a')).toBe('tok-a');
    expect(localStorage.getItem('om_host_room-b')).toBe('tok-b');
    expect(localStorage.getItem('om_last_host')).toBe('room-b');
  });

  it('getLastHostRoom returns the slug only when valid and its token exists', () => {
    expect(getLastHostRoom()).toBeNull();

    localStorage.setItem('om_last_host', 'my-show');
    expect(getLastHostRoom()).toBeNull();
    expect(localStorage.getItem('om_last_host')).toBe('my-show');

    localStorage.setItem('om_host_my-show', 'tok-secret');
    expect(getLastHostRoom()).toBe('my-show');

    for (const bad of ['../bad', 'MY-SHOW', 'ab', 'a'.repeat(64)]) {
      localStorage.setItem('om_last_host', bad);
      localStorage.setItem(`om_host_${bad}`, 'tok-bad');
      expect(getLastHostRoom()).toBeNull();
    }
  });

  it('getLastHostRoom reads a legacy sessionStorage token without promoting it', () => {
    const store = (held: Map<string, string>) => ({
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => void held.set(k, v),
    });
    const local = new Map<string, string>([['om_last_host', 'leg-acyy-ccc']]);
    const session = new Map<string, string>([['om_host_leg-acyy-ccc', 'legacy-tok']]);
    vi.stubGlobal('localStorage', store(local));
    vi.stubGlobal('sessionStorage', store(session));

    expect(getLastHostRoom()).toBe('leg-acyy-ccc');
    expect(local.has('om_host_leg-acyy-ccc')).toBe(false);
  });

  it('clearLastHostRoom removes only om_last_host and swallows a throwing removeItem', () => {
    const store = (held: Map<string, string>) => ({
      getItem: (k: string) => held.get(k) ?? null,
      setItem: (k: string, v: string) => void held.set(k, v),
      removeItem: (k: string) => void held.delete(k),
    });
    const local = new Map<string, string>([
      ['om_host_my-show', 'tok-secret'],
      ['om_last_host', 'my-show'],
    ]);
    const session = new Map<string, string>([['om_host_my-show', 'legacy-secret']]);
    vi.stubGlobal('localStorage', store(local));
    vi.stubGlobal('sessionStorage', store(session));

    clearLastHostRoom();
    expect(local.has('om_last_host')).toBe(false);
    expect(local.get('om_host_my-show')).toBe('tok-secret');
    expect(session.get('om_host_my-show')).toBe('legacy-secret');

    vi.stubGlobal('localStorage', {
      removeItem: () => {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    expect(() => clearLastHostRoom()).not.toThrow();
  });

  it('storeHostToken returns true and keeps om_host_my-show when setItem throws only for om_last_host', () => {
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === 'om_last_host') throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, k, v);
    });
    expect(storeHostToken('my-show', 'tok-secret')).toBe(true);
    expect(localStorage.getItem('om_host_my-show')).toBe('tok-secret');
    expect(localStorage.getItem('om_last_host')).toBeNull();
  });

  it('storeHostToken does not overwrite or create om_last_host when om_host_* fails to write', () => {
    localStorage.setItem('om_last_host', 'room-a');
    const setItem = Storage.prototype.setItem;
    const throwSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      k: string,
      v: string
    ) {
      if (k.startsWith('om_host_')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, k, v);
    });
    expect(storeHostToken('room-b', 'tok-b')).toBe(false);
    expect(localStorage.getItem('om_last_host')).toBe('room-a');

    throwSpy.mockImplementation(function (this: Storage, k: string, v: string) {
      if (k.startsWith('om_host_')) return;
      setItem.call(this, k, v);
    });
    localStorage.removeItem('om_last_host');
    expect(storeHostToken('room-b', 'tok-b')).toBe(false);
    expect(localStorage.getItem('om_last_host')).toBeNull();
  });
});
