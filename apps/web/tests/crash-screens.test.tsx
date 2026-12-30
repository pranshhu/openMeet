import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import GlobalError from '@/app/global-error';
import CrashScreen from '@/app/r/[slug]/error';
import { axe } from './helpers/axe';

vi.mock('@/app/fonts', () => ({
  geist: { variable: 'font-geist' },
  geistMono: { variable: 'font-geist-mono' },
}));

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock('@sentry/nextjs', () => ({ captureException }));

const FIRST_PARAGRAPH =
  'If this tab was recording, your camera and microphone have stopped. A screen you were sharing stops when you reload.';
const SECOND_PARAGRAPH =
  'If you are the host, wait a few seconds before you reload, so your files can finish closing in your folder. The lobby at the room’s normal link lists any recording or safety copy this browser still holds.';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.documentElement.className = '';
});

it('focuses the heading and keeps both exact paragraphs inside role="alert" without the heading', () => {
  const { container } = render(<CrashScreen error={new Error('boom')} />);
  const heading = screen.getByRole('heading', { level: 1, name: 'Something went wrong' });
  const alert = screen.getByRole('alert');

  expect(document.activeElement).toBe(heading);
  expect(alert.contains(heading)).toBe(false);
  expect(within(alert).getByText(FIRST_PARAGRAPH)).toBeInTheDocument();
  expect(within(alert).getByText(SECOND_PARAGRAPH)).toBeInTheDocument();

  const text = container.textContent ?? '';
  for (const forbidden of ['are in the folder', 'is safe', 'will offer to save', 'it has stopped']) {
    expect(text).not.toContain(forbidden);
  }
});

it('reloads the whole page on Reload and links Back to home to /', () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });

  render(<CrashScreen error={new Error('boom')} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect(reload).toHaveBeenCalledTimes(1);

  const home = screen.getByRole('link', { name: 'Back to home' });
  expect(home).toHaveAttribute('href', '/');
});

it('renders Details closed by default and holds the error message and digest on separate lines', () => {
  const error = Object.assign(new Error('boom'), { digest: 'abc123' });
  const { container } = render(<CrashScreen error={error} />);
  const details = container.querySelector('details');

  expect(details).not.toBeNull();
  expect(details!.open).toBe(false);
  expect(within(details!).getByText('Details')).toBeInTheDocument();
  expect(within(details!).getByText('boom')).toBeInTheDocument();
  expect(within(details!).getByText('abc123')).toBeInTheDocument();
});

it('renders a thrown string inside Details without throwing', () => {
  const { container } = render(<CrashScreen error="plain string failure" />);
  const details = container.querySelector('details');

  expect(details).not.toBeNull();
  expect(details!.open).toBe(false);
  expect(within(details!).getByText('plain string failure')).toBeInTheDocument();
});

it.each([
  ['an error whose message is an object', Object.defineProperty(new Error(), 'message', { value: { boom: true } })],
  ['a value that String() cannot turn into text', Object.create(null)],
])('still shows the screen for %s', (_name, error) => {
  render(<CrashScreen error={error} />);
  expect(screen.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeInTheDocument();
});

it('reports the error once to Sentry when NEXT_PUBLIC_SENTRY_DSN is set', async () => {
  const error = new Error('boom');
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
  render(<CrashScreen error={error} />);
  await vi.dynamicImportSettled();
  await vi.waitFor(() => {
    expect(captureException.mock.calls).toEqual([[error]]);
  });
});

it('reports nothing to Sentry when NEXT_PUBLIC_SENTRY_DSN is unset', async () => {
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
  render(<CrashScreen error={new Error('boom')} />);
  await vi.dynamicImportSettled();
  await new Promise((resolve) => setTimeout(resolve));
  expect(captureException).not.toHaveBeenCalled();
});

it('puts both Geist font classes on html and sets the document title in GlobalError', () => {
  render(<GlobalError error={new Error('root boom')} />, {
    container: document as unknown as HTMLElement,
  });

  expect(document.documentElement.classList.contains('font-geist')).toBe(true);
  expect(document.documentElement.classList.contains('font-geist-mono')).toBe(true);
  expect(document.title).toBe('Something went wrong · openMeet');
});

it('has no axe violations on CrashScreen', async () => {
  const { container } = render(<CrashScreen error={new Error('boom')} />);
  expect(await axe(container)).toHaveNoViolations();
});
