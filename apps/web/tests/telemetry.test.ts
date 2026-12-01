import { afterEach, describe, expect, it, vi } from 'vitest';
import { scrub } from '@/lib/telemetry';

const { sentryInit, posthogInit } = vi.hoisted(() => ({ sentryInit: vi.fn(), posthogInit: vi.fn() }));
vi.mock('@sentry/nextjs', () => ({ init: sentryInit, captureRouterTransitionStart: vi.fn() }));
vi.mock('posthog-js', () => ({ default: { init: posthogInit } }));

async function boot(env: Record<string, string>) {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  await import('../instrumentation-client');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('telemetry is opt-in per build', () => {
  it('starts neither SDK when the build sets no variable', async () => {
    await boot({});
    expect(sentryInit).not.toHaveBeenCalled();
    expect(posthogInit).not.toHaveBeenCalled();
  });

  it('starts only the SDK whose variable is set', async () => {
    await boot({ NEXT_PUBLIC_SENTRY_DSN: 'https://key@o1.ingest.sentry.io/1' });
    expect(sentryInit).toHaveBeenCalledOnce();
    expect(posthogInit).not.toHaveBeenCalled();
  });

  it('starts PostHog without click capture or session replay', async () => {
    await boot({ NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: 'phc_test' });
    expect(posthogInit).toHaveBeenCalledWith(
      'phc_test',
      expect.objectContaining({ autocapture: false, disable_session_recording: true }),
    );
  });
});

describe('scrub', () => {
  it('removes the room slug and the query string from a room link', () => {
    expect(scrub('https://openmeet.example/r/dpf-luri-pag/?view=guest&name=Asha%20Rao')).toBe(
      'https://openmeet.example/r/[slug]/',
    );
  });

  it('removes the query string from a path that has no origin, as a navigation breadcrumb holds it', () => {
    expect(scrub('/r/dpf-luri-pag/?view=guest&name=Asha%20Rao')).toBe('/r/[slug]/');
  });

  it('removes the slug from API and socket addresses', () => {
    expect(scrub('GET https://api.example/api/rooms/my-show')).toBe('GET https://api.example/api/rooms/[slug]');
    expect(scrub('wss://api.example/ws/r/my-show?producer=1')).toBe('wss://api.example/ws/r/[slug]');
  });

  it('reaches strings nested anywhere in an event', () => {
    const event = { request: { url: 'http://localhost:3000/r/abc-defg-hij/' }, breadcrumbs: [{ data: { to: '/r/abc-defg-hij/' } }] };
    expect(scrub(event)).toEqual({ request: { url: 'http://localhost:3000/r/[slug]/' }, breadcrumbs: [{ data: { to: '/r/[slug]/' } }] });
  });

  it('keeps the route name in a stack frame, so source maps still match', () => {
    const frame = 'https://openmeet.example/_next/static/chunks/app/r/%5Bslug%5D/page-1a2b.js';
    expect(scrub(frame)).toBe(frame);
  });

  it('survives an object that points back at itself', () => {
    const event: Record<string, unknown> = { url: '/r/abc-defg-hij/' };
    event.self = event;
    expect(scrub(event).url).toBe('/r/[slug]/');
  });
});
