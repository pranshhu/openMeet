import { configureAxe } from 'vitest-axe';

// jsdom has no canvas, so axe's contrast rule would print "Not implemented" on every call:
// tests/tokens.test.ts owns contrast.
export const axe: ReturnType<typeof configureAxe> = configureAxe({ rules: { 'color-contrast': { enabled: false } } });
