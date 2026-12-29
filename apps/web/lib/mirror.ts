/**
 * Whether your own camera picture is drawn mirrored in the call: one choice per
 * browser, kept in localStorage. It changes what you see and nothing that is
 * sent or recorded.
 */

const KEY = 'om_mirror';

let current: boolean | null = null;
const listeners = new Set<() => void>();

/** On unless this browser stored '0'. */
export function mirrorOn(): boolean {
  if (current === null) {
    try {
      current = localStorage.getItem(KEY) !== '0';
    } catch {
      current = true; // storage is closed: the choice lasts for this page
    }
  }
  return current;
}

export function setMirror(on: boolean): void {
  if (on === mirrorOn()) return;
  current = on;
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* storage is closed: the choice lasts for this page */
  }
  for (const listener of [...listeners]) listener();
}

/** Calls `listener` after every change of the choice. Returns an unsubscribe. */
export function onMirrorChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
