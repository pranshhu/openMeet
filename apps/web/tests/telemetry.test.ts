import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scrub } from '@/lib/telemetry';

const sentryInit = vi.fn();
const transitionStart = vi.fn();
const posthogInit = vi.fn();
const gone = () => {
  throw new Error('the file is gone after a new deploy');
};

const KEYS = { NEXT_PUBLIC_SENTRY_DSN: 'https://key@o1.ingest.sentry.io/1', NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: 'phc_test' };

const { origin, href } = window.location;

async function boot(env: Record<string, string>, path = '/') {
  window.history.replaceState(null, '', origin + path);
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  return import('../instrumentation-client');
}

/** Boots and waits for the SDKs to load, or for the load to have been left out. */
async function booted(env: Record<string, string>, path?: string) {
  await boot(env, path);
  await vi.dynamicImportSettled();
}

beforeEach(() => {
  vi.doMock('@sentry/nextjs', () => ({ init: sentryInit, captureRouterTransitionStart: transitionStart }));
  vi.doMock('posthog-js', () => ({ default: { init: posthogInit } }));
});

afterEach(() => {
  window.history.replaceState(null, '', href);
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('telemetry is opt-in per build', () => {
  it('starts neither SDK when the build sets no variable', async () => {
    await booted({});
    expect(sentryInit).not.toHaveBeenCalled();
    expect(posthogInit).not.toHaveBeenCalled();
  });

  it('starts only the SDK whose variable is set', async () => {
    await booted({ NEXT_PUBLIC_SENTRY_DSN: 'https://key@o1.ingest.sentry.io/1' });
    expect(sentryInit).toHaveBeenCalledOnce();
    expect(posthogInit).not.toHaveBeenCalled();
  });

  it.each(['/', '/r/x/'])('starts both SDKs at %s', async (path) => {
    await booted(KEYS, path);
    expect(sentryInit).toHaveBeenCalledOnce();
    expect(posthogInit).toHaveBeenCalledOnce();
  });

  it.each([
    '/abc-defg-hij/',
    '/ABC-DEFG-HIJ',
    '/room/abc-defg-hij',
    '/R/abc-defg-hij/',
    '/r/',
    '/r//abc-defg-hij/',
    '/r/room/abc-defg-hij',
    '/r/room/abc-defg-hij/',
    '/r/a/b/c',
    '/r/room,abc-defg-hij',
    '/r/room;abc-defg-hij',
    '/r/(abc-defg-hij)',
  ])(
    'starts neither SDK at %s',
    async (path) => {
      await booted(KEYS, path);
      expect(sentryInit).not.toHaveBeenCalled();
      expect(posthogInit).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['Sentry', '@sentry/nextjs', posthogInit],
    ['PostHog', 'posthog-js', sentryInit],
  ])('stays silent when %s fails to load, and still starts the other SDK', async (_, file, otherInit) => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    vi.doMock(file, gone);
    try {
      await booted(KEYS);
      // Node reports an unhandled rejection only after the microtasks have run.
      await new Promise((resolve) => setTimeout(resolve));
    } finally {
      process.off('unhandledRejection', unhandled);
    }
    expect(otherInit).toHaveBeenCalledOnce();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('passes a navigation to Sentry only once Sentry has loaded', async () => {
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    vi.doMock('@sentry/nextjs', async () => {
      await arrived;
      return { init: sentryInit, captureRouterTransitionStart: transitionStart };
    });
    const { onRouterTransitionStart } = await boot(KEYS);
    onRouterTransitionStart('/early', 'push');
    expect(transitionStart).not.toHaveBeenCalled();
    arrive();
    await vi.dynamicImportSettled();
    onRouterTransitionStart('/r/x/', 'push');
    expect(transitionStart.mock.calls).toEqual([['/r/x/', 'push']]);
  });

  it('starts PostHog without click capture, session replay, page-leave, device model, or browser storage', async () => {
    await booted({ NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: 'phc_test' });
    expect(posthogInit).toHaveBeenCalledWith(
      'phc_test',
      expect.objectContaining({
        autocapture: false,
        disable_session_recording: true,
        // Heatmap data is keyed by the raw page address, which scrub never rewrites, and the
        // flags request skips before_send.
        capture_heatmaps: false,
        advanced_disable_flags: true,
        capture_pageleave: false,
        disableDeviceModel: true,
        cookieless_mode: 'always',
        save_referrer: false,
        save_campaign_params: false,
      }),
    );
    expect(posthogInit.mock.calls[0]![1]).not.toHaveProperty('persistence');
  });

  it('keeps Sentry from collecting user info or URL query strings', async () => {
    await booted({ NEXT_PUBLIC_SENTRY_DSN: 'https://key@o1.ingest.sentry.io/1' });
    expect(sentryInit).toHaveBeenCalledWith(
      expect.objectContaining({ dataCollection: { userInfo: false, urlQueryParams: false } }),
    );
  });

  // PostHog adds the tab title, which names the room, and the search that led here to a page view.
  it('drops the page title and the search from a PostHog event and still scrubs the rest', async () => {
    await booted({ NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: 'phc_test' });
    const { before_send } = posthogInit.mock.calls[0]![1] as { before_send: (event: unknown) => unknown };
    const pageview = {
      uuid: 'u-1',
      event: '$pageview',
      properties: {
        title: 'In my-show · openMeet',
        $search_engine: 'google',
        ph_keyword: 'dummy words',
        $current_url: 'https://openmeet.example/r/my-show/?view=guest&name=Asha',
        $pathname: '/r/my-show/',
      },
    };
    expect(before_send(pageview)).toEqual({
      uuid: 'u-1',
      event: '$pageview',
      properties: { $current_url: 'https://openmeet.example/r/[slug]/', $pathname: '/r/[slug]/' },
    });
    expect(before_send(null)).toBeNull();
  });
});

describe('scrub', () => {
  it('blanks the labels in an element description, as click breadcrumbs and interaction spans carry them', () => {
    expect(scrub('div.panel > button.chip[aria-label="Let Asha Rao in"][type="button"]')).toBe(
      'div.panel > button.chip[aria-label][type="button"]',
    );
    expect(scrub('input[name="Asha"] img[alt="Asha"] a[title="Copy link to my-show"]')).toBe('input[name] img[alt] a[title]');
    expect(scrub('button[aria-label="Remove "AR" Rao"]')).toBe('button[aria-label]');
    // A video tile's tooltip is the name, a line break, then the name-tag title.
    expect(scrub('div.tile > span[title="Asha Rao\nProducer"]')).toBe('div.tile > span[title]');
  });

  it('reaches the selector attributes of a streamed span', () => {
    const span = { name: 'ui.interaction.click', attributes: { 'browser.web_vital.inp.target': 'button[aria-label="Remove Asha"]' } };
    expect(scrub(span).attributes['browser.web_vital.inp.target']).toBe('button[aria-label]');
  });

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

  it('removes the slug from an address in another case or with repeated slashes', () => {
    expect(scrub('https://openmeet.example/R/my-show/')).toBe('https://openmeet.example/r/[slug]/');
    expect(scrub('https://openmeet.example/r//my-show/')).toBe('https://openmeet.example/r/[slug]/');
    expect(scrub('https://openmeet.example//r/my-show')).toBe('https://openmeet.example/r/[slug]');
    expect(scrub('GET https://api.example/api/ROOMS/x')).toBe('GET https://api.example/api/rooms/[slug]');
  });

  it('removes an off-pattern slug from a breadcrumb and a page-view property', () => {
    const breadcrumb = { category: 'navigation', data: { from: '/R/my-show/', to: '/r//my-show/' } };
    expect(scrub(breadcrumb).data).toEqual({ from: '/r/[slug]/', to: '/r/[slug]/' });
    const pageview = {
      event: '$pageview',
      properties: { $current_url: 'http://localhost:3000//r/my-show', $pathname: '/ROOMS/x' },
    };
    expect(scrub(pageview).properties).toEqual({ $current_url: 'http://localhost:3000/r/[slug]', $pathname: '/rooms/[slug]' });
  });

  // A route segment in front of the real one must not be taken for the room, or the slug after it stays.
  const stacked = [
    ['/R/r/my-show/', '/r/[slug]/'],
    ['/Rooms/r/my-show/', '/rooms/[slug]/'],
    ['/R/rooms/my-show/', '/r/[slug]/'],
    ['/r/r/my-show/', '/r/[slug]/'],
    ['/r/rooms/my-show/', '/r/[slug]/'],
  ];

  it.each(stacked)('removes the slug from %s inside a URL', (path, clean) => {
    expect(scrub(`https://openmeet.example${path}`)).toBe(`https://openmeet.example${clean}`);
  });

  it.each(stacked)('removes the slug from %s inside a breadcrumb and a page-view property', (path, clean) => {
    expect(scrub({ category: 'navigation', data: { from: path, to: path } }).data).toEqual({ from: clean, to: clean });
    const pageview = { event: '$pageview', properties: { $current_url: `http://localhost:3000${path}`, $pathname: path } };
    expect(scrub(pageview).properties).toEqual({ $current_url: `http://localhost:3000${clean}`, $pathname: clean });
  });

  // The page after "This page doesn’t exist" sends that address once more, as the page the visitor came from.
  describe.each(['/abc-defg-hij/', '/ABC-DEFG-HIJ', '/room/abc-defg-hij'])('the address %s on this site', (path) => {
    const typed = origin + path;
    const clean = `${origin}/[page]`;

    it('becomes [page], also when it is scrubbed twice', () => {
      expect(scrub(typed)).toBe(clean);
      expect(scrub(scrub(typed))).toBe(clean);
    });

    it('becomes [page] inside a longer text', () => {
      expect(scrub(`Failed at '${typed}', then "${typed}?name=Asha" (${typed}).`)).toBe(
        `Failed at '${clean}', then "${clean}" (${clean}).`,
      );
      expect(scrub(`https://other.example/x,${typed}`)).toBe(`https://other.example/x,${clean}`);
    });

    it('becomes [page] inside an event', () => {
      const event = { properties: { $referrer: typed }, request: { headers: { Referer: typed } } };
      expect(scrub(event)).toEqual({ properties: { $referrer: clean }, request: { headers: { Referer: clean } } });
    });
  });

  it.each(['/rabbit/x', "/'abc-defg-hij", '//abc-defg-hij'])('replaces all of the path in %s on this site', (path) => {
    expect(scrub(origin + path)).toBe(`${origin}/[page]`);
  });

  it.each([
    origin,
    `${origin}/`,
    `Blocked '${origin}/'.`,
    `${origin}/r/[slug]/`,
    `${origin}/rooms/[slug]`,
    `${origin}/api/rooms/[slug]`,
    `${origin}/ws/r/[slug]`,
    `at x (${origin}/_next/static/chunks/app/r/%5Bslug%5D/page-1a2b.js:1:2)`,
    'https://other.example/abc-defg-hij/',
    `${origin}1/abc-defg-hij/`,
    '/abc-defg-hij/',
  ])('leaves %s as it is', (text) => {
    expect(scrub(text)).toBe(text);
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

  it('swallows extra segments under /r/ and /rooms/, including after [slug]', () => {
    expect(scrub('/r/room/abc-defg-hij')).toBe('/r/[slug]');
    expect(scrub('/r/room/abc-defg-hij/')).toBe('/r/[slug]/');
    expect(scrub('/r/[slug]/abc-defg-hij')).toBe('/r/[slug]');
    expect(scrub('/r/[slug]/abc-defg-hij/')).toBe('/r/[slug]/');
    expect(scrub('/r/%5Bslug%5D/abc-defg-hij')).toBe('/r/[slug]');
    expect(scrub('/r/r/room/abc-defg-hij/')).toBe('/r/[slug]/');
    expect(scrub('/rooms/x/abc-defg-hij')).toBe('/rooms/[slug]');
    expect(scrub(`${origin}/rooms/x/abc-defg-hij`)).toBe(`${origin}/rooms/[slug]`);
    expect(scrub('https://api.example/api/rooms/x/abc-defg-hij')).toBe('https://api.example/api/rooms/[slug]');
  });

  it.each([
    '/api/abc-defg-hij',
    '/ws/abc-defg-hij',
    '/_next/abc-defg-hij',
    '/api/recordings/rec-123',
    '/api/health/abc-defg-hij',
    '/api/turn-cred/abc-defg-hij',
    '/api/sponsors/abc-defg-hij',
  ])('turns unknown same-origin path %s into [page]', (path) => {
    expect(scrub(`${origin}${path}`)).toBe(`${origin}/[page]`);
  });

  it.each([
    `${origin}/api/health`,
    `${origin}/api/health/`,
    `${origin}/api/rooms`,
    `${origin}/api/rooms/`,
    `${origin}/api/turn-cred`,
    `${origin}/api/sponsors`,
  ])('leaves known same-origin route %s unchanged', (url) => {
    expect(scrub(url)).toBe(url);
  });

  it('keeps surrounding punctuation intact around scrubbed room paths', () => {
    expect(scrub('(/r/room/abc-defg-hij).')).toBe('(/r/[slug]).');
    expect(scrub(`'${origin}/r/room/abc-defg-hij', "${origin}/r/room/abc-defg-hij?a=1" (${origin}/r/room/abc-defg-hij).`)).toBe(
      `'${origin}/r/[slug]', "${origin}/r/[slug]" (${origin}/r/[slug]).`,
    );
  });

  it('does not let punctuation inside a path hide a room code', () => {
    for (const [path, clean] of [
      ['/r/room,abc-defg-hij', '/r/[slug]'],
      ['/r/room;abc-defg-hij', '/r/[slug]'],
      ['/r/(abc-defg-hij)', '/r/[slug])'],
    ] as const) {
      expect(scrub(path)).not.toContain('abc-defg-hij');
      expect(scrub(path)).toBe(clean);
    }
    for (const [path, clean] of [
      ['/api/rooms/(abc-defg-hij)', `${origin}/api/rooms/[slug])`],
      ['/api/rooms/,abc-defg-hij', `${origin}/api/rooms/[slug]`],
      ['/api/health,abc-defg-hij', `${origin}/[page]`],
    ] as const) {
      expect(scrub(`${origin}${path}`)).not.toContain('abc-defg-hij');
      expect(scrub(`${origin}${path}`)).toBe(clean);
    }
  });

  it('is idempotent on double slashes, deeper room paths, and unknown same-origin paths', () => {
    for (const input of [
      '/r/room/abc//',
      `${origin}/r/[slug]//`,
      `${origin}/api/rooms//`,
      `${origin}/api/health//`,
      `${origin}/r/room/abc-defg-hij`,
      `${origin}/api/abc-defg-hij`,
    ]) {
      const once = scrub(input);
      expect(scrub(once)).toBe(once);
    }
  });

  it('stops /_next/static/ exemption at commas so a following room path is still scrubbed', () => {
    expect(scrub(`${origin}/_next/static/a,${origin}/r/abc-defg-hij`)).toBe(
      `${origin}/_next/static/a,${origin}/r/[slug]`,
    );
  });

  it.each([
    [`Failed to load ${origin}/r/abc-defg-hij.`, `Failed to load ${origin}/r/[slug].`],
    [`${origin}/api/rooms: 500`, `${origin}/api/rooms: 500`],
    [`${origin}/api/health.abc-defg-hij`, `${origin}/[page]`],
    [`${origin}/api/rooms,,abc-defg-hij`, `${origin}/[page]`],
    [`${origin}/api/health).abc-defg-hij`, `${origin}/[page]`],
    [
      `Error at ${origin}/_next/static/chunks/a.js:1:2 while opening /r/abc-defg-hij`,
      `Error at ${origin}/_next/static/chunks/a.js:1:2 while opening /r/[slug]`,
    ],
    ['/r/room.abc-defg-hij', '/r/[slug]'],
    ['GET /r/abc-defg-hij, then /r/abc-defg-hij; failed', 'GET /r/[slug], then /r/[slug]; failed'],
    ['/_next/static/a.js;/r/abc-defg-hij', '/_next/static/a.js;/r/[slug]'],
  ])('scrubs %s to %s and is idempotent', (input, expected) => {
    const once = scrub(input);
    expect(once).toBe(expected);
    expect(scrub(once)).toBe(once);
  });

  it.each([
    `${origin}/r/room',abc-defg-hij`,
    `${origin}/r/room'.abc-defg-hij`,
    '/r/[slug],abc-defg-hij',
    '/r/[slug](abc-defg-hij)',
    'https://api.example/r/%5Bslug%5D,abc-defg-hij',
  ])('leaves no part of the room code in %s and is idempotent', (input) => {
    const once = scrub(input);
    expect(once).not.toContain('abc-defg-hij');
    expect(scrub(once)).toBe(once);
  });

  it('scrubs a long run of closing parentheses linearly', () => {
    const input = `/r/${')'.repeat(40_000)}a`;
    const start = performance.now();
    const once = scrub(input);
    const elapsed = performance.now() - start;
    expect(once).toBe('/r/[slug]');
    expect(scrub(once)).toBe(once);
    expect(elapsed).toBeLessThan(200);
  });
});
