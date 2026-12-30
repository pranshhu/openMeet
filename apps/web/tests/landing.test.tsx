import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import Landing from '@/app/page';
import { DATA_MAP_URL } from '@/components/TelemetryNotice';
import { axe } from './helpers/axe';

const HEADLINE = 'Studio-quality remote recording that never uploads your footage';

const CHECKOUT = 'https://buy.polar.sh/openmeet';
const THANKS = 'Thank you! Sponsors who give $25 or more appear here once approved.';
const EMPTY = 'openMeet is free. Sponsor it with $25 or more and your logo appears here.';
const LONG_NAME = 'The Extraordinarily Long Winded Podcast Network of Nova Scot';

// Not sorted by weight, so a strip that sorts them shows another order.
const FIVE = [
  { name: 'Northwind', url: 'https://northwind.example', logo: 'https://northwind.example/logo.png', weight: 0.05 },
  { name: 'Harbor Lane', url: 'https://harbor.example', logo: null, weight: 0.5 },
  { name: 'Copper Kettle', url: null, logo: 'https://copper.example/logo.svg', weight: 0.025 },
  { name: LONG_NAME, url: 'https://long.example', logo: null, weight: 0.2 },
  { name: 'Tin Can Radio', url: null, logo: null, weight: 0.1 },
];

describe('Landing page', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    delete (window as any).location;
    (window as any).location = new URL('http://localhost:3000/');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function showStrip(sponsors: (typeof FIVE)[number][], search = '') {
    (window as any).location = new URL(`http://localhost:3000/${search}`);
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ checkoutUrl: CHECKOUT, sponsors, available: 0.125 }), { status: 200 })
    );
    const { container, unmount } = render(<Landing />);
    const strip = await screen.findByRole('region', { name: 'Sponsors' });
    return { container, unmount, strip };
  }

  it('checkoutUrl: null → today’s plain landing (no wall)', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(
        JSON.stringify({
          checkoutUrl: null,
          sponsors: [],
          available: 1,
        }),
        { status: 200 }
      )
    );

    const { container } = render(<Landing />);

    // Should render hero content
    expect(await screen.findByRole('heading', { level: 1, name: HEADLINE })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New Room/i })).toBeInTheDocument();

    // No sponsor strip
    expect(screen.queryByLabelText('Sponsors')).toBeNull();
    expect(screen.queryByRole('link', { name: /Sponsor openMeet/i })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('fetch failure → plain landing', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'));

    const { container } = render(<Landing />);

    expect(await screen.findByRole('heading', { level: 1, name: HEADLINE })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New Room/i })).toBeInTheDocument();
    expect(screen.queryByLabelText('Sponsors')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('page renders the one layout with every sponsor in a strip when configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
    const { container, strip } = await showStrip(FIVE);

    expect(screen.getByRole('banner')).toHaveTextContent('openMeet');
    expect(screen.getByRole('heading', { level: 1, name: HEADLINE })).toBeInTheDocument();
    const footer = screen.getByRole('contentinfo');
    const privacy = within(footer).getAllByRole('link', { name: /^Privacy/ });
    expect(privacy).toHaveLength(1);
    expect(privacy[0]).toHaveAttribute('href', DATA_MAP_URL);
    expect(footer).not.toHaveTextContent(/Sentry|PostHog/);
    expect(container.querySelector('header.head, aside.side')).toBeNull();
    expect(container).not.toHaveTextContent('self-hostable · MIT licensed');

    expect(within(strip).getByText('Sponsors')).toBeInTheDocument();
    const items = within(within(strip).getByRole('list')).getAllByRole('listitem');
    expect(items.map((li) => li.querySelector('img')?.alt ?? li.textContent)).toEqual(FIVE.map((s) => s.name));
    for (const li of items) expect(li.firstElementChild).toHaveClass('h-16', 'w-[200px]');

    const link = within(strip).getByRole('link', { name: 'Sponsor openMeet' });
    expect(link).toHaveAttribute('href', CHECKOUT);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('?sponsored=1 → thank-you line', async () => {
    const { container, strip } = await showStrip(FIVE, '?sponsored=1');
    expect(screen.getAllByText(THANKS)).toHaveLength(1);
    const line = within(strip).getByText(THANKS).closest('p')!;
    expect(line.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('?sponsored=1 with sponsors: the line stands above the tiles, which phones do not show', async () => {
    const { container, strip } = await showStrip(FIVE, '?sponsored=1');
    expect(strip).not.toHaveClass('hidden');
    const row = within(strip).getByRole('list').parentElement!;
    expect(row).toHaveClass('hidden', 'sm:flex');
    expect(row).toContainElement(within(strip).getByText('Sponsors'));
    expect(row).toContainElement(within(strip).getByRole('link', { name: 'Sponsor openMeet' }));
    expect([...strip.children]).toEqual([screen.getByText(THANKS).closest('p'), row]);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('?sponsored=1 without sponsors: the line replaces the empty sentence', async () => {
    const { container, strip } = await showStrip([], '?sponsored=1');
    expect(within(strip).getAllByText(THANKS)).toHaveLength(1);
    expect(screen.queryByText(EMPTY)).toBeNull();
    const link = within(strip).getByRole('link', { name: 'Sponsor openMeet' });
    expect(link).toHaveAttribute('href', CHECKOUT);
    expect(link.parentElement).toHaveClass('hidden', 'sm:block');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('no sponsors yet: one sentence and the link, with no label and no list', async () => {
    const { container, strip } = await showStrip([]);
    expect(within(strip).getByText(EMPTY)).toBeInTheDocument();
    expect(within(strip).getByRole('link', { name: 'Sponsor openMeet' })).toHaveAttribute('href', CHECKOUT);
    expect(within(strip).queryByText('Sponsors')).toBeNull();
    expect(within(strip).queryByRole('list')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('phones show the strip only for the thank-you line', async () => {
    const plain = await showStrip(FIVE);
    expect(plain.strip).toHaveClass('hidden', 'sm:block');
    expect(await axe(plain.container)).toHaveNoViolations();
    plain.unmount();

    const thanked = await showStrip(FIVE, '?sponsored=1');
    expect(thanked.strip).not.toHaveClass('hidden');
    expect(await axe(thanked.container)).toHaveNoViolations();
  });

  it('a logo loads lazily with no referrer, and one that fails becomes the name', async () => {
    const { container } = await showStrip([
      { name: 'Acme', url: 'https://acme.com', logo: 'https://acme.com/bad.png', weight: 0.6 },
    ]);
    const img = screen.getByRole('img', { name: 'Acme' });
    expect(img).toHaveAttribute('src', 'https://acme.com/bad.png');
    expect(img).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(img).toHaveAttribute('loading', 'lazy');

    fireEvent.error(img);
    expect(screen.queryByRole('img', { name: 'Acme' })).toBeNull();
    expect(screen.getByText('Acme')).toHaveAttribute('title', 'Acme');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('a tile links to the site of the sponsor, and is a plain box without one', async () => {
    const { container, strip } = await showStrip([
      { name: 'Acme', url: 'https://acme.com', logo: null, weight: 0.6 },
      { name: 'Secret Sponsor', url: null, logo: null, weight: 0.2 },
      { name: 'Quiet Logo', url: null, logo: 'https://quiet.example/logo.png', weight: 0.1 },
    ]);
    const link = within(strip).getByRole('link', { name: 'Sponsor: Acme' });
    expect(link).toHaveAttribute('href', 'https://acme.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'sponsored noopener noreferrer');

    const [, secret, quiet] = within(strip).getAllByRole('listitem');
    for (const li of [secret!, quiet!]) {
      expect(within(li).queryByRole('link')).toBeNull();
      expect(li.querySelector('[aria-label]')).toBeNull();
    }
    expect(within(secret!).getByText('Secret Sponsor')).toBeInTheDocument();
    expect(within(quiet!).getByRole('img', { name: 'Quiet Logo' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('a name of 60 characters is cut on the tile and whole in its title', async () => {
    expect(LONG_NAME).toHaveLength(60);
    const { container } = await showStrip(FIVE);
    const name = screen.getByText(LONG_NAME);
    expect(name).toHaveClass('truncate');
    expect(name).toHaveAttribute('title', LONG_NAME);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Landing page without sponsors', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ checkoutUrl: null, sponsors: [], available: 1 }), { status: 200 }))
    );
    delete (window as any).location;
    (window as any).location = { href: '/', search: '' };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function showPage() {
    const { container } = render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    return container;
  }

  it('says what openMeet does: the headline, the lede and three chips, the third from 640 px up', async () => {
    const container = await showPage();
    expect(
      screen.getByText(
        'Each person is recorded in their own browser at full quality and saved straight to your computer. Free, no account.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Up to 4 on camera, or 8 on microphone only')).not.toHaveClass('hidden');
    expect(screen.getByText('Video, plus studio audio in Chrome, Edge or Arc')).not.toHaveClass('hidden');
    expect(screen.getByText('Host from Chrome, Edge or Arc on a computer')).toHaveClass('hidden', 'sm:inline-flex');
    expect(container).not.toHaveTextContent('Share the link');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows a picture of a recording in progress that nobody can reach', async () => {
    const frame = (await showPage()).querySelector<HTMLElement>('.theme-dark')!;
    expect(frame).toHaveAttribute('aria-hidden', 'true');
    expect(frame).toHaveAttribute('inert');
    expect(
      frame.querySelectorAll('a, button, input, select, textarea, summary, video, audio, img, iframe, [tabindex]')
    ).toHaveLength(0);
    for (const name of ['End & save', 'Leave']) {
      expect(within(frame).getAllByText(name).length).toBeGreaterThan(0);
      expect(screen.queryByRole('button', { name })).toBeNull();
      expect(screen.queryByRole('link', { name })).toBeNull();
    }
  });

  it('draws two people with their lane chips from 640 px up, and the host alone below it', async () => {
    const frame = (await showPage()).querySelector('.theme-dark')!;
    const [desktop, phone, ...rest] = [...frame.children] as HTMLElement[];
    expect(rest).toEqual([]);
    expect(desktop).toHaveClass('hidden', 'sm:block');
    expect(phone).toHaveClass('sm:hidden');
    for (const text of ['my-show', 'All tracks receiving', 'Sam Rivera', 'Maya Chen (you)', 'Share', 'People', 'Marker']) {
      expect(within(desktop!).getByText(text)).toBeInTheDocument();
      expect(within(phone!).queryByText(text)).toBeNull();
    }
    expect(within(desktop!).getAllByText('1.2 GB')).toHaveLength(2);
    expect(within(phone!).queryByText('1.2 GB')).toBeNull();
    expect(within(phone!).getByText('Maya Chen')).toBeInTheDocument();
    for (const picture of [desktop!, phone!]) {
      expect(within(picture).getByText('00:12:31')).toBeInTheDocument();
      expect(within(picture).getByText('Take 2')).toBeInTheDocument();
      expect(within(picture).getByText('Host')).toBeInTheDocument();
    }
  });

  it('New Room says Creating… while the request runs, then why it failed', async () => {
    let fail = (_: Error) => {};
    await showPage();
    vi.mocked(fetch).mockReturnValue(new Promise((_, reject) => (fail = reject)));
    fireEvent.click(screen.getByRole('button', { name: 'New Room' }));
    const busy = screen.getByRole('button', { name: 'Creating…' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    const calls = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(busy);
    expect(fetch).toHaveBeenCalledTimes(calls);

    fail(new Error('Failed to fetch'));
    expect(await screen.findByText('Failed to fetch')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Room' })).toBeInTheDocument();
    expect(window.location.href).toBe('/');
  });
});

describe('Choose your own link', () => {
  const roomCalls = () =>
    (fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).includes('/api/rooms')) as [
      string,
      RequestInit,
    ][];

  async function showPage(roomReply: () => Response | Promise<Response> = () => new Response('{}', { status: 500 })) {
    (fetch as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) =>
      String(url).includes('/api/sponsors')
        ? new Response(JSON.stringify({ checkoutUrl: null, sponsors: [], available: 1 }), { status: 200 })
        : roomReply()
    );
    const { container } = render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    return container;
  }

  async function openForm(roomReply?: () => Response | Promise<Response>) {
    const container = await showPage(roomReply);
    fireEvent.click(screen.getByText('Choose your own link'));
    return container;
  }

  function submit(typed: string) {
    fireEvent.change(screen.getByLabelText('Link name'), { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    delete (window as any).location;
    (window as any).location = { href: '/', search: '' };
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('describes the field and the terms of the link', async () => {
    const container = await openForm();
    const input = screen.getByLabelText('Link name') as HTMLInputElement;
    expect(screen.getByText('Choose your own link').tagName).toBe('SUMMARY');
    expect(screen.getByText('Choose your own link').closest('details')).toContainElement(input);
    expect(screen.getByText('/r/')).toBeInTheDocument();
    expect(input.placeholder).toBe('my-show');
    expect(input.maxLength).toBe(32);
    expect(input.getAttribute('autocapitalize')).toBe('none');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
    expect(input).toHaveAccessibleDescription(
      'Lowercase letters, digits and hyphens, 3 to 32. Guests wait until you let them in. ' +
        'The link stays yours while it is used at least once every 30 days; after that nobody can use the name again.'
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('creates the room under the normalised name and goes to its lobby', async () => {
    await openForm(
      () => new Response(JSON.stringify({ slug: 'my-show', host_token: 'tok-1', expires_at: 1 }), { status: 201 })
    );
    submit('  My   Show ');
    await waitFor(() => expect(window.location.href).toBe('/r/my-show/'));
    expect(roomCalls()).toHaveLength(1);
    expect(roomCalls().map(([, init]) => init.body)).toEqual(['{"name":"my-show"}']);
    expect(localStorage.getItem('om_host_my-show')).toBe('tok-1');
  });

  it('shows Creating… and disables the button while the request runs', async () => {
    await openForm(() => new Promise<Response>(() => {}));
    submit('my-show');
    const button = await screen.findByRole('button', { name: 'Creating…' });
    expect(button).toBeDisabled();
  });

  it.each([
    ['ab', 'Use 3 to 32 lowercase letters, digits or hyphens, starting and ending with a letter or digit.'],
    ['-my-show', 'Use 3 to 32 lowercase letters, digits or hyphens, starting and ending with a letter or digit.'],
    ['my_show', 'Use 3 to 32 lowercase letters, digits or hyphens, starting and ending with a letter or digit.'],
    ['abc-defg-hij', 'That looks like a random room link. Choose another name.'],
  ])('says %s is unusable and sends nothing', async (typed, line) => {
    await openForm();
    submit(typed);
    expect(screen.getByRole('alert')).toHaveTextContent(line);
    expect(roomCalls()).toHaveLength(0);
  });

  it.each([
    [409, 'That name is taken. Choose another.'],
    [400, 'Use 3 to 32 lowercase letters, digits or hyphens, starting and ending with a letter or digit.'],
    [429, 'Too many new rooms from this network. Try again in a minute.'],
    [500, 'Could not create the room. Try again.'],
  ])('says the line for an answer of %i and stays on the page', async (status, line) => {
    await openForm(() => new Response('{}', { status }));
    submit('my-show');
    expect(await screen.findByRole('alert')).toHaveTextContent(line);
    expect(window.location.href).toBe('/');
    expect(screen.getByRole('button', { name: 'Create link' })).toBeEnabled();
  });

  it('says the general line when the network fails', async () => {
    await openForm(() => Promise.reject(new TypeError('Failed to fetch')));
    submit('my-show');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the room. Try again.');
  });

  it('clears the line when the input changes', async () => {
    await openForm();
    submit('ab');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Link name'), { target: { value: 'abc' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('leaves New Room posting with no body', async () => {
    await showPage();
    fireEvent.click(screen.getByRole('button', { name: /New Room/i }));
    await waitFor(() => expect(roomCalls()).toHaveLength(1));
    expect(roomCalls().map(([, init]) => init.body)).toEqual([undefined]);
  });
});

describe('Error-reporting notice in the footer', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ checkoutUrl: null, sponsors: [], available: 1 }), { status: 200 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function showPage() {
    const { container } = render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    return container;
  }

  it('says what is reported, with a link, when the build has a Sentry DSN', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', 'https://key@o1.ingest.sentry.io/1');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
    const container = await showPage();
    const footer = screen.getByRole('contentinfo');
    expect(footer).toHaveTextContent('Error reports and page-load timings go to Sentry. No room links or media are sent.');
    expect(within(footer).getByRole('link', { name: /^What is sent to Sentry/ })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows only a Privacy link on a build without telemetry keys', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    vi.stubEnv('NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN', '');
    const container = await showPage();
    const footer = screen.getByRole('contentinfo');
    expect(footer).not.toHaveTextContent(/Sentry|PostHog/);
    const links = within(footer).getAllByRole('link', { name: /^Privacy/ });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', DATA_MAP_URL);
    expect(await axe(container)).toHaveNoViolations();
  });
});
