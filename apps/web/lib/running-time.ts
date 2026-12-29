const TICKS = 10;

/**
 * Returns a cancel.
 *
 * "Leave site?" freezes the page for as long as it is open. One long timer is then due the
 * moment the page wakes up, before the work it guards had a turn. A frozen page makes no
 * ticks, so a freeze costs one of them at most.
 *
 * shortcut: a hidden tab ticks once a second or slower, so the limit is about 10 s or more
 * there; upgrade when a caller needs a short limit in a hidden tab.
 */
export function afterRunningTime(ms: number, fn: () => void): () => void {
  let left = TICKS;
  const id = setInterval(() => {
    if (--left > 0) return;
    clearInterval(id);
    fn();
  }, ms / TICKS);
  return () => clearInterval(id);
}
