import { describe, it, expect, beforeEach, vi } from 'vitest';
import { storeHostToken, getHostToken, clearHostToken } from '@/lib/host-token';

beforeEach(() => {
  localStorage.clear();
  try { sessionStorage.clear(); } catch { /* not present in this env */ }
});

describe('host token storage', () => {
  // Rooms are reusable, so "host" has to survive closing the tab. With
  // sessionStorage the creator silently became a guest in their own room.
  it('persists across tabs, not just the creating one', () => {
    storeHostToken('abc-defg-hij', 'tok123');
    expect(getHostToken('abc-defg-hij')).toBe('tok123');
    expect(localStorage.getItem('om_host_abc-defg-hij')).toBe('tok123');
  });

  it('keeps rooms separate', () => {
    storeHostToken('room-one', 'tok-one');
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
    try {
      expect(getHostToken('leg-acyy-bbb', { promote: false })).toBe('legacy-tok');
      expect(getHostToken('room-none', { promote: false })).toBeNull();
      expect([...local]).toEqual([]);
      expect(getHostToken('leg-acyy-bbb')).toBe('legacy-tok');
      expect([...local]).toEqual([['om_host_leg-acyy-bbb', 'legacy-tok']]);
      expect(getHostToken('leg-acyy-bbb', { promote: false })).toBe('legacy-tok');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('clears from both stores', () => {
    storeHostToken('x', 'a');
    sessionStorage.setItem('om_host_x', 'a');
    clearHostToken('x');
    expect(getHostToken('x')).toBeNull();
  });
});
