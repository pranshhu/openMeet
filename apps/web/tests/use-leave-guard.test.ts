import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useLeaveGuard } from '@/hooks/use-leave-guard';

/** True when closing or reloading the tab would ask "Leave site?" first. */
function unloadAsks(): boolean {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
}

describe('useLeaveGuard', () => {
  it('asks before the page unloads while active', () => {
    renderHook(() => useLeaveGuard(true));
    expect(unloadAsks()).toBe(true);
  });

  it('asks nothing while it is not active', () => {
    renderHook(() => useLeaveGuard(false));
    expect(unloadAsks()).toBe(false);
  });

  it('stops asking once active turns false', () => {
    const { rerender } = renderHook(({ active }) => useLeaveGuard(active), { initialProps: { active: true } });
    expect(unloadAsks()).toBe(true);
    rerender({ active: false });
    expect(unloadAsks()).toBe(false);
  });

  it('asks again when active turns true again', () => {
    const { rerender } = renderHook(({ active }) => useLeaveGuard(active), { initialProps: { active: false } });
    rerender({ active: true });
    expect(unloadAsks()).toBe(true);
  });

  it('stops asking when the component unmounts', () => {
    const { unmount } = renderHook(() => useLeaveGuard(true));
    unmount();
    expect(unloadAsks()).toBe(false);
  });
});
