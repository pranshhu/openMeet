import { render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import GlobalError from '@/app/global-error';
import { axe } from './helpers/axe';

vi.mock('@/app/fonts', () => ({
  geist: { variable: 'font-geist' },
  geistMono: { variable: 'font-geist-mono' },
}));

const captureException = vi.fn();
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
  vi.doMock('@sentry/nextjs', () => ({ captureException }));
  process.on('unhandledRejection', unhandled);
});

afterEach(() => {
  process.off('unhandledRejection', unhandled);
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  document.documentElement.className = '';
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
  expect(document.body.textContent).toContain('Something went wrong');
  expect(unhandled).not.toHaveBeenCalled();
});

it('has no axe violations on the full error document', async () => {
  await show('');
  // vitest-axe rewrites document.body.innerHTML when given <html>, detaching the nodes React unmounts in cleanup.
  const nodes = [...document.body.childNodes];
  const results = await axe(document.documentElement);
  document.body.replaceChildren(...nodes);
  expect(results).toHaveNoViolations();
  // vitest-axe checks only document.body after re-parsing outerHTML, so verify lang and title directly too.
  expect(document.documentElement).toHaveAttribute('lang', 'en');
  expect(document.title).toBe('Something went wrong · openMeet');
});
