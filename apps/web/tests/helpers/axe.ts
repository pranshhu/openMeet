import { afterEach } from 'vitest';
import { configureAxe } from 'vitest-axe';

// jsdom has no canvas, so axe's contrast rule would print "Not implemented" on every call:
// tests/tokens.test.ts owns contrast.
const check: ReturnType<typeof configureAxe> = configureAxe({ rules: { 'color-contrast': { enabled: false } } });

let running: Promise<unknown> | undefined;
export const axe: typeof check = (...args) => {
  const result = check(...args);
  running = result.catch(() => {});
  // A promise of its own: `result` counts as handled now, and a refused check that nobody awaits must be reported.
  return result.then((r) => r);
};

// axe refuses a second check while one runs, and a test that passed its time limit leaves its check running:
// the next test starts once that check has ended, so one slow test does not fail the tests after it.
// shortcut: waits at most Vitest's 10 s hook limit, raise hookTimeout when a check runs longer than that past its test.
afterEach(() => running);
