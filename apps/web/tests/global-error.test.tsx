import { render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import GlobalError from '@/app/global-error';

const { captureException, sentry } = vi.hoisted(() => {
  const captureException = vi.fn();
  return { captureException, sentry: () => ({ captureException }) };
});
vi.mock('@sentry/nextjs', sentry);
const unhandled = vi.fn();
const error = new Error('render failed');

async function show(dsn: string) {
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', dsn);
  // The page renders its own <html>, so it takes the place of the whole document.
  render(<GlobalError error={error} />, { container: document as unknown as HTMLElement });
  await vi.dynamicImportSettled();
  // Node reports an unhandled rejection only after the microtasks have run.
  await new Promise((resolve) => setTimeout(resolve));
}

beforeEach(() => {
  vi.resetModules();
  vi.doMock('@sentry/nextjs', sentry);
  process.on('unhandledRejection', unhandled);
});

afterEach(() => {
  process.off('unhandledRejection', unhandled);
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it('reports the error once when the build set a Sentry key', async () => {
  await show('https://key@o1.ingest.sentry.io/1');
  expect(captureException.mock.calls).toEqual([[error]]);
});

it('reports nothing without a key', async () => {
  await show('');
  expect(captureException).not.toHaveBeenCalled();
});

it('still shows its message, and stays silent, when Sentry fails to load', async () => {
  vi.doMock('@sentry/nextjs', () => {
    throw new Error('the file is gone after a new deploy');
  });
  await show('https://key@o1.ingest.sentry.io/1');
  expect(document.body.textContent).toContain('error');
  expect(unhandled).not.toHaveBeenCalled();
});
