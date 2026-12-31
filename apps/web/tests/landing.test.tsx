import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within, act } from '@testing-library/react';
import Landing from '@/app/page';
import { DATA_MAP_URL } from '@/components/TelemetryNotice';
import { ANNOUNCER_IDS } from '@/lib/announce';
import { axe } from './helpers/axe';

const HEADLINE = 'Studio-quality remote recording that never uploads your footage';

const CHECKOUT = 'https://buy.polar.sh/openmeet';
const THANKS = 'Thank you! Sponsors who give $25 or more appear here once approved.';
const EMPTY = 'openMeet is free. Sponsor it with $25 or more and your logo appears here.';
const LONG_NAME = 'The Extraordinarily Long Winded Podcast Network of Nova Scot';

// Not alphabetical, so a strip that re-sorts them shows another order.
const FIVE = [
  { name: 'Northwind', url: 'https://northwind.example', logo: 'https://northwind.example/logo.png' },
  { name: 'Harbor Lane', url: 'https://harbor.example', logo: null },
  { name: 'Copper Kettle', url: null, logo: 'https://copper.example/logo.svg' },
  { name: LONG_NAME, url: 'https://long.example', logo: null },
  { name: 'Tin Can Radio', url: null, logo: null },
];

const roomCalls = () =>
  (fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
    ([url, init]) => String(url).includes('/api/rooms') && init?.method === 'POST'
  ) as [string, RequestInit][];

const lookupCalls = () =>
  (fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).includes('/api/rooms/')) as [
    string,
    RequestInit | undefined,
  ][];

function mockFetch(
  roomReply: () => Response | Promise<Response> = () => new Response('{}', { status: 500 }),
  lookupReply: (url: string) => Response | Promise<Response> = () => new Response('{}', { status: 404 })
) {
  vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => {
    const target = String(url);
    if (target.includes('/api/sponsors')) {
      return new Response(JSON.stringify({ checkoutUrl: null, sponsors: [] }), { status: 200 });
    }
    if (target.includes('/api/rooms/')) return lookupReply(target);
    return roomReply();
  });
}

describe('Landing page', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    delete (window as any).location;
    (window as any).location = new URL('http://localhost:3000/');
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function showStrip(sponsors: (typeof FIVE)[number][], search = '') {
    (window as any).location = new URL(`http://localhost:3000/${search}`);
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ checkoutUrl: CHECKOUT, sponsors }), { status: 200 })
    );
    const { container } = render(<Landing />);
    const strip = await screen.findByRole('region', { name: 'Sponsors' });
    return { container, strip };
  }

  it('checkoutUrl: null → today’s plain landing (no wall)', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(
        JSON.stringify({
          checkoutUrl: null,
          sponsors: [],
        }),
        { status: 200 }
      )
    );

    const { container } = render(<Landing />);

    expect(await screen.findByRole('heading', { level: 1, name: HEADLINE })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New Room/i })).toBeInTheDocument();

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

    expect(strip.previousElementSibling).toBe(screen.getByRole('main'));
    expect(strip.nextElementSibling).toBe(footer);
    expect(within(strip).getByText('Sponsors')).toBeInTheDocument();
    const list = within(strip).getByRole('list');
    expect(list).toHaveClass('min-w-50');
    expect(list.parentElement).toHaveClass('flex-wrap');
    const items = within(list).getAllByRole('listitem');
    expect(items.map((li) => li.querySelector('img')?.alt ?? li.textContent)).toEqual(FIVE.map((s) => s.name));
    for (const li of items) expect(li.firstElementChild).toHaveClass('h-16', 'w-50');

    const link = within(strip).getByRole('link', { name: 'Sponsor openMeet' });
    expect(link).toHaveAttribute('href', CHECKOUT);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('?sponsored=1 with sponsors: the line stands above the tiles, which phones do not show', async () => {
    const { container, strip } = await showStrip(FIVE, '?sponsored=1');
    expect(strip).not.toHaveClass('hidden');
    const row = within(strip).getByRole('list').parentElement!;
    expect(row).toHaveClass('hidden', 'sm:flex', 'sm:flex-wrap');
    expect(row).toContainElement(within(strip).getByText('Sponsors'));
    expect(row).toContainElement(within(strip).getByRole('link', { name: 'Sponsor openMeet' }));
    const line = screen.getByText(THANKS).closest('p')!;
    expect([...strip.children]).toEqual([line, row]);
    expect(line.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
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
    const { container, strip } = await showStrip(FIVE);
    expect(strip).toHaveClass('hidden', 'sm:block');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('a logo loads lazily with no referrer, and one that fails becomes the name', async () => {
    const { container } = await showStrip([
      { name: 'Acme', url: 'https://acme.com', logo: 'https://acme.com/bad.png' },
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
      { name: 'Acme', url: 'https://acme.com', logo: null },
      { name: 'Secret Sponsor', url: null, logo: null },
      { name: 'Quiet Logo', url: null, logo: 'https://quiet.example/logo.png' },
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
      vi.fn(async () => new Response(JSON.stringify({ checkoutUrl: null, sponsors: [] }), { status: 200 }))
    );
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    delete (window as any).location;
    (window as any).location = { href: '/', search: '', host: 'localhost:3000', origin: 'http://localhost:3000' };
    localStorage.clear();
    sessionStorage.clear();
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

  it('lets the header and its nav wrap when text is doubled on a small phone', async () => {
    const container = await showPage();
    const header = screen.getByRole('banner');
    expect(header).toHaveClass('min-h-18', 'flex-wrap');
    expect(header).not.toHaveClass('h-18');
    const nav = within(header).getByRole('navigation');
    expect(nav).toHaveClass('flex-wrap', 'gap-x-6');
    expect(nav).not.toHaveClass('gap-6');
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
    const container = await showPage();
    vi.mocked(fetch).mockReturnValue(new Promise((_, reject) => (fail = reject)));
    fireEvent.click(screen.getByRole('button', { name: 'New Room' }));
    const busy = screen.getByRole('button', { name: 'Creating your room…' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    const choose = screen.getByRole('button', { name: 'Choose your own link' });
    expect(choose).toHaveAttribute('aria-disabled', 'true');
    const calls = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(busy);
    expect(fetch).toHaveBeenCalledTimes(calls);

    fail(new TypeError('Failed to fetch'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Can’t reach openMeet right now');
    expect(alert).toHaveTextContent('Check your connection and try again.');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Room' })).toBeInTheDocument();
    expect(window.location.href).toBe('/');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Choose your own link', () => {
  async function showPage(roomReply: () => Response | Promise<Response> = () => new Response('{}', { status: 500 })) {
    mockFetch(roomReply);
    const { container } = render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    return container;
  }

  async function openForm(roomReply?: () => Response | Promise<Response>) {
    const container = await showPage(roomReply);
    fireEvent.click(screen.getByRole('button', { name: 'Choose your own link' }));
    return container;
  }

  function submit(typed: string) {
    fireEvent.change(screen.getByLabelText('Choose your own link'), { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    delete (window as any).location;
    (window as any).location = { href: '/', search: '', host: 'localhost:3000', origin: 'http://localhost:3000' };
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('describes the field and the terms of the link', async () => {
    const container = await openForm();
    const input = screen.getByLabelText('Choose your own link') as HTMLInputElement;
    expect(screen.queryByRole('button', { name: 'Choose your own link' })).toBeNull();
    expect(input.closest('details')).toBeNull();
    expect(container.querySelector('summary')).toBeNull();
    const prefixText = screen.getByText('localhost:3000/r/');
    expect(prefixText).toHaveClass('truncate');
    expect(prefixText.parentElement).toHaveAttribute('aria-hidden', 'true');
    const newRoom = screen.getByRole('button', { name: 'New Room' });
    expect(newRoom).not.toHaveClass('bg-primary');
    expect(newRoom).toHaveClass('border-hairline');
    expect(screen.queryByText('Up to 4 on camera, or 8 on microphone only')).toBeNull();
    expect(screen.queryByText('Video, plus studio audio in Chrome, Edge or Arc')).toBeNull();
    expect(screen.queryByText('Host from Chrome, Edge or Arc on a computer')).toBeNull();
    expect(input).toHaveFocus();
    expect(input.placeholder).toBe('my-show');
    expect(input.maxLength).toBe(32);
    expect(input.getAttribute('autocapitalize')).toBe('none');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
    expect(input).toHaveAccessibleDescription(
      'Use it at least once every 30 days, or the name is gone for good. ' +
        'Guests wait until you let them in. Lowercase letters, digits and hyphens, 3 to 32.'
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
    const button = await screen.findByRole('button', { name: 'Creating your room…' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'New Room' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveAttribute('aria-disabled', 'true');
    const input = screen.getByLabelText('Choose your own link');
    expect(input).toHaveAttribute('readonly');
    fireEvent.click(button);
    fireEvent.submit(input.closest('form')!);
    expect(roomCalls()).toHaveLength(1);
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
    [409, 'That name is taken. Try another one.'],
    [400, 'Use 3 to 32 lowercase letters, digits or hyphens, starting and ending with a letter or digit.'],
  ])('keeps %i errors on the field and drops the 30-day line', async (status, line) => {
    const container = await openForm(() => new Response('{}', { status }));
    submit('my-show');
    expect(await screen.findByRole('alert')).toHaveTextContent(line);
    const input = screen.getByLabelText('Choose your own link');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveValue('my-show');
    expect(screen.queryByText('Use it at least once every 30 days, or the name is gone for good.')).toBeNull();
    expect(screen.getByText('Guests wait until you let them in.')).toBeInTheDocument();
    expect(screen.getByText('Lowercase letters, digits and hyphens, 3 to 32.')).toBeInTheDocument();
    expect(window.location.href).toBe('/');
    expect(screen.getByRole('button', { name: 'Create link' })).not.toHaveAttribute('aria-busy');
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    [() => new Response('{}', { status: 429 }), 'Too many new rooms from this network', 'Try again in a minute.'],
    [() => new Response('{}', { status: 500 }), 'Could not create the room', 'Try again.'],
    [
      () => Promise.reject(new TypeError('Failed to fetch')),
      'Can’t reach openMeet right now',
      'Check your connection and try again.',
    ],
  ])('moves non-field failures to the page callout and keeps the form open', async (reply, title, text) => {
    const container = await openForm(reply);
    submit('my-show');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(title);
    expect(alert).toHaveTextContent(text);
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    const input = screen.getByLabelText('Choose your own link');
    expect(input).toHaveValue('my-show');
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByText('Use it at least once every 30 days, or the name is gone for good.')).toBeInTheDocument();
    expect(window.location.href).toBe('/');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('clears the line when the input changes', async () => {
    await openForm();
    submit('ab');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Choose your own link'), { target: { value: 'abc' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('leaves New Room posting with no body', async () => {
    await showPage();
    fireEvent.click(screen.getByRole('button', { name: /New Room/i }));
    await waitFor(() => expect(roomCalls()).toHaveLength(1));
    expect(roomCalls().map(([, init]) => init.body)).toEqual([undefined]);
  });

  it('Cancel closes the form, clears text and both errors, restores chips, and focuses Choose your own link', async () => {
    let status = 500;
    await openForm(() => new Response('{}', { status }));
    submit('my-show');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the room');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    const choose = screen.getByRole('button', { name: 'Choose your own link' });
    expect(choose).toHaveFocus();
    expect(screen.queryByLabelText('Choose your own link')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Up to 4 on camera, or 8 on microphone only')).toBeInTheDocument();
    expect(screen.getByText('Video, plus studio audio in Chrome, Edge or Arc')).toBeInTheDocument();
    expect(screen.getByText('Host from Chrome, Edge or Arc on a computer')).toHaveClass('hidden', 'sm:inline-flex');

    status = 409;
    fireEvent.click(choose);
    expect(screen.getByLabelText('Choose your own link')).toHaveValue('');
    submit('taken-one');
    expect(await screen.findByRole('alert')).toHaveTextContent('That name is taken. Try another one.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Choose your own link' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Choose your own link' }));
    expect(screen.getByLabelText('Choose your own link')).toHaveValue('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('New Room while the form is open closes it, clears errors, spins alone, and retries with no body', async () => {
    let rejectNext = (_: Error) => {};
    let attempt = 0;
    const container = await openForm(() => {
      attempt += 1;
      if (attempt === 1) return new Response('{}', { status: 500 });
      return new Promise<Response>((_, reject) => {
        rejectNext = reject;
      });
    });
    submit('my-show');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the room');

    fireEvent.click(screen.getByRole('button', { name: 'New Room' }));
    expect(screen.queryByLabelText('Choose your own link')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    const busy = container.querySelectorAll('[aria-busy="true"]');
    expect(busy).toHaveLength(1);
    expect(busy[0]).toHaveTextContent('Creating your room…');
    expect(screen.getByRole('button', { name: 'Choose your own link' })).toHaveAttribute('aria-disabled', 'true');

    rejectNext(new TypeError('Failed to fetch'));
    const alert = await screen.findByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(roomCalls()).toHaveLength(3));
    expect(roomCalls()[2]![1].body).toBeUndefined();
  });

  it('editing the input after a 500 removes the danger callout and sends the new name', async () => {
    let attempt = 0;
    await openForm(() => {
      attempt += 1;
      return attempt === 1
        ? new Response('{}', { status: 500 })
        : new Response(JSON.stringify({ slug: 'other-show', host_token: 'tok-2', expires_at: 1 }), { status: 201 });
    });
    submit('my-show');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the room');

    fireEvent.change(screen.getByLabelText('Choose your own link'), { target: { value: 'other-show' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
    await waitFor(() => expect(window.location.href).toBe('/r/other-show/'));
    expect(roomCalls().map(([, init]) => init.body)).toEqual(['{"name":"my-show"}', '{"name":"other-show"}']);
  });

  it('submitting an unusable name after a 500 removes the danger callout', async () => {
    await openForm(() => new Response('{}', { status: 500 }));
    submit('my-show');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the room');
    submit('ab');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Use 3 to 32 lowercase letters, digits or hyphens, starting and ending with a letter or digit.'
    );
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('Try again after failed New Room resends no body and moves focus to the busy button', async () => {
    let attempt = 0;
    await showPage(() => {
      attempt += 1;
      return attempt === 1 ? new Response('{}', { status: 500 }) : new Promise<Response>(() => {});
    });
    fireEvent.click(screen.getByRole('button', { name: 'New Room' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    const busy = await screen.findByRole('button', { name: 'Creating your room…' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveFocus();
    expect(roomCalls().map(([, init]) => init.body)).toEqual([undefined, undefined]);
  });

  it('Try again after failed Create link resends the same name and moves focus to the busy button', async () => {
    let attempt = 0;
    await openForm(() => {
      attempt += 1;
      return attempt === 1 ? new Response('{}', { status: 500 }) : new Promise<Response>(() => {});
    });
    submit('my-show');
    const retry = await screen.findByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    const busy = await screen.findByRole('button', { name: 'Creating your room…' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveFocus();
    expect(roomCalls().map(([, init]) => init.body)).toEqual(['{"name":"my-show"}', '{"name":"my-show"}']);
  });

  it('scrolls the problem notice into view once per failed Create link, not on every redraw', async () => {
    const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const targets: Element[] = [];
    const scrollIntoView = vi.fn(function (this: Element) {
      targets.push(this);
    });
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      let resolveSponsors = (_: Response) => {};
      vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => {
        if (String(url).includes('/api/sponsors')) {
          return new Promise<Response>((resolve) => {
            resolveSponsors = resolve;
          });
        }
        return new Response('{}', { status: 500 });
      });

      render(<Landing />);
      await screen.findByRole('heading', { level: 1, name: HEADLINE });
      fireEvent.click(screen.getByRole('button', { name: 'Choose your own link' }));
      submit('my-show');

      const alert = await screen.findByRole('alert');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
      expect(targets[0]).toBe(alert);

      // A redraw while the same notice stays mounted must not scroll again.
      await act(async () => {
        resolveSponsors(new Response(JSON.stringify({ checkoutUrl: CHECKOUT, sponsors: [] }), { status: 200 }));
      });
      await screen.findByRole('region', { name: 'Sponsors' });
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      // Retrying removes and re-adds the notice, so a second failure scrolls again.
      fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
      const secondAlert = await screen.findByRole('alert');
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
      expect(targets[1]).toBe(secondAlert);
    } finally {
      if (prevScrollIntoView === undefined) delete (HTMLElement.prototype as any).scrollIntoView;
      else HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
    }
  });

  it('two presses in one tick on New Room send 1 POST', async () => {
    await showPage(() => new Promise<Response>(() => {}));
    const button = screen.getByRole('button', { name: 'New Room' });
    act(() => {
      button.click();
      button.click();
    });
    expect(roomCalls()).toHaveLength(1);
  });

  it('two presses in one tick on Create link send 1 POST', async () => {
    await openForm(() => new Promise<Response>(() => {}));
    fireEvent.change(screen.getByLabelText('Choose your own link'), { target: { value: 'my-show' } });
    const button = screen.getByRole('button', { name: 'Create link' });
    act(() => {
      button.click();
      button.click();
    });
    expect(roomCalls()).toHaveLength(1);
  });

  it('persisted pageshow clears the busy state after a successful New Room and clears a failure callout', async () => {
    let attempt = 0;
    await showPage(() => {
      attempt += 1;
      if (attempt === 1) {
        return new Response(JSON.stringify({ slug: 'abc-defg-hij', host_token: 'tok-1', expires_at: 1 }), {
          status: 201,
        });
      }
      if (attempt === 2) return new Response('{}', { status: 500 });
      return new Promise<Response>(() => {});
    });

    fireEvent.click(screen.getByRole('button', { name: 'New Room' }));
    await waitFor(() => expect(window.location.href).toBe('/r/abc-defg-hij/'));

    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    const newRoom = screen.getByRole('button', { name: 'New Room' });
    expect(newRoom).not.toHaveAttribute('aria-busy');

    fireEvent.click(newRoom);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the room');
    expect(roomCalls()).toHaveLength(2);

    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'New Room' }));
    expect(roomCalls()).toHaveLength(3);
  });

  it('leaves focus on document.body on a normal load', async () => {
    await showPage();
    expect(screen.getByRole('button', { name: 'New Room' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose your own link' })).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });

  it('New Room focused and pressed while the form is open keeps the focus after the form closes', async () => {
    await openForm(() => new Promise<Response>(() => {}));
    const newRoom = screen.getByRole('button', { name: 'New Room' });
    newRoom.focus();
    fireEvent.click(newRoom);
    expect(screen.queryByLabelText('Choose your own link')).toBeNull();
    expect(newRoom).toHaveFocus();
  });

  it('keeps focus on the input when the form is sent with Enter', async () => {
    await openForm(() => new Promise<Response>(() => {}));
    const input = screen.getByLabelText('Choose your own link');
    fireEvent.change(input, { target: { value: 'my-show' } });
    input.focus();
    fireEvent.submit(input.closest('form')!);
    expect(await screen.findByRole('button', { name: 'Creating your room…' })).toHaveAttribute('aria-busy', 'true');
    expect(input).toHaveFocus();
  });

  it('clears the field alert when Create link is pressed again after a 409, and shows one alert on a 500', async () => {
    let resolveSecond = (_: Response) => {};
    let attempt = 0;
    await openForm(() => {
      attempt += 1;
      if (attempt === 1) return new Response('{}', { status: 409 });
      return new Promise<Response>((resolve) => {
        resolveSecond = resolve;
      });
    });
    submit('my-show');
    expect(await screen.findByRole('alert')).toHaveTextContent('That name is taken. Try another one.');

    fireEvent.click(screen.getByRole('button', { name: 'Create link' }));
    expect(await screen.findByRole('button', { name: 'Creating your room…' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('alert')).toBeNull();

    await act(async () => {
      resolveSecond(new Response('{}', { status: 500 }));
    });
    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent('Could not create the room');
  });

  it('non-persisted pageshow leaves New Room busy and ignores another press', async () => {
    await showPage(() => new Promise<Response>(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'New Room' }));
    const busy = screen.getByRole('button', { name: 'Creating your room…' });
    expect(busy).toHaveAttribute('aria-busy', 'true');

    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    act(() => {
      busy.click();
      busy.click();
    });
    expect(roomCalls()).toHaveLength(1);
  });
});

describe('Landing browser checks', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    delete (window as any).location;
    (window as any).location = { href: '/', search: '', host: 'localhost:3000', origin: 'http://localhost:3000' };
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('without showDirectoryPicker on a computer: shows the computer callout, two chips, and copies the origin', async () => {
    (window as any).location.search = '?sponsored=1';
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Firefox/135.0',
      clipboard: { writeText },
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    mockFetch();

    const { container } = render(
      <>
        <div id={ANNOUNCER_IDS.polite} />
        <div id={ANNOUNCER_IDS.assertive} />
        <Landing />
      </>
    );

    const status = await screen.findByRole('status');
    expect(status).toHaveAttribute('aria-atomic', 'false');
    expect(status).toHaveTextContent('Hosting needs Chrome, Edge or Arc on a computer');
    expect(status).toHaveTextContent('Guests can join from any browser. In Firefox they are in the call but not recorded.');
    expect(screen.queryByRole('button', { name: 'New Room' })).toBeNull();
    expect(screen.getByText('Up to 4 on camera, or 8 on microphone only')).toBeInTheDocument();
    expect(screen.getByText('Video, plus studio audio in Chrome, Edge or Arc')).toBeInTheDocument();
    expect(screen.queryByText('Host from Chrome, Edge or Arc on a computer')).toBeNull();
    expect(setItem).not.toHaveBeenCalled();

    fireEvent.click(within(status).getByRole('button', { name: 'Copy openMeet address' }));
    expect(writeText).toHaveBeenCalledWith('http://localhost:3000/');
    expect(await within(status).findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(document.getElementById(ANNOUNCER_IDS.polite)?.textContent).toBe('');
    expect(document.getElementById(ANNOUNCER_IDS.assertive)?.textContent).toBe('');

    writeText.mockRejectedValueOnce(new Error('denied'));
    fireEvent.click(within(status).getByRole('button', { name: 'Copied' }));
    expect(await within(status).findByRole('button', { name: 'Couldn’t copy' })).toBeInTheDocument();
    expect(document.getElementById(ANNOUNCER_IDS.assertive)?.textContent).toBe('');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('without showDirectoryPicker on an iPhone: shows the phone callout, full-width copy button, and two chips', async () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
    });
    mockFetch();

    const { container } = render(<Landing />);
    const status = await screen.findByRole('status');
    expect(status).toHaveAttribute('aria-atomic', 'false');
    expect(status).toHaveTextContent('To host, open openMeet in Chrome, Edge or Arc on a computer');
    expect(status).toHaveTextContent('You can join a room from this phone.');
    expect(within(status).getByRole('button', { name: 'Copy openMeet address' })).toHaveClass('w-full');
    expect(screen.getByText('Up to 4 on camera, or 8 on microphone only')).toBeInTheDocument();
    expect(screen.getByText('Video, plus studio audio in Chrome, Edge or Arc')).toBeInTheDocument();
    expect(screen.queryByText('Host from Chrome, Edge or Arc on a computer')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    [
      'throwing',
      () =>
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
          throw new DOMException('blocked', 'SecurityError');
        }),
    ],
    ['silent no-op', () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {})],
  ])('storage probe failing on load (%s): shows storage alert, sends no POST, does not move focus', async (_, setup) => {
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    setup();
    mockFetch();

    const { container } = render(<Landing />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This browser blocks site storage');
    expect(alert).toHaveTextContent(
      'A room you start here can’t be hosted from it. Allow site data for openMeet, or open this page in a regular Chrome, Edge or Arc window.'
    );
    expect(within(alert).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New Room' })).toBeNull();
    expect(document.activeElement).toBe(document.body);
    expect(roomCalls()).toHaveLength(0);
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each([
    [
      'throwing on om_host_*',
      () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    ],
    ['silent no-op on om_host_*', () => {}],
  ])(
    'storage write failing after POST (%s): stays on /, clears creating, restores chips, focuses alert without leaking token',
    async (_, onHostKey) => {
      const secret = 'secret-host-token-9f8e7d6c';
      vi.stubGlobal('showDirectoryPicker', vi.fn());
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
        if (k.startsWith('om_host_')) {
          onHostKey();
          return;
        }
        setItem.call(this, k, v);
      });
      mockFetch(
        () => new Response(JSON.stringify({ slug: 'my-show', host_token: secret, expires_at: 1 }), { status: 201 })
      );

      const { container } = render(<Landing />);
      await screen.findByRole('heading', { level: 1, name: HEADLINE });
      fireEvent.click(screen.getByRole('button', { name: 'Choose your own link' }));
      fireEvent.change(screen.getByLabelText('Choose your own link'), { target: { value: 'my-show' } });
      fireEvent.click(screen.getByRole('button', { name: 'Create link' }));

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('This browser blocks site storage');
      // The focus moves in an effect, just after the message is there.
      await waitFor(() => expect(alert).toHaveFocus());
      expect(roomCalls()).toHaveLength(1);
      expect(window.location.href).toBe('/');
      expect(container.querySelector('[aria-busy="true"]')).toBeNull();
      expect(screen.getByText('Up to 4 on camera, or 8 on microphone only')).toBeInTheDocument();
      expect(screen.getByText('Video, plus studio audio in Chrome, Edge or Arc')).toBeInTheDocument();
      expect(screen.getByText('Host from Chrome, Edge or Arc on a computer')).toHaveClass('hidden', 'sm:inline-flex');
      expect(container.textContent).not.toContain(secret);
      expect(window.location.href).not.toContain(secret);
    }
  );

  it('persisted pageshow checks storage again', async () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    mockFetch();
    render(<Landing />);
    expect(await screen.findByRole('button', { name: 'New Room' })).toBeInTheDocument();

    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('This browser blocks site storage');
    expect(screen.queryByRole('button', { name: 'New Room' })).toBeNull();

    setItem.mockRestore();
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(screen.getByRole('button', { name: 'New Room' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Back to your room', () => {
  const seed = (slug: string, token = 'tok-secret') => {
    localStorage.setItem(`om_host_${slug}`, token);
    localStorage.setItem('om_last_host', slug);
  };
  const roomOk = (slug: string) =>
    new Response(JSON.stringify({ slug, expires_at: 9999999999999, consumed: 0 }), { status: 200 });
  const cardBox = () => screen.getByRole('link', { name: 'Back to your room' }).parentElement!;

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    delete (window as any).location;
    (window as any).location = { href: '/', search: '', host: 'localhost:3000', origin: 'http://localhost:3000' };
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reserves the card invisibly while the room lookup is pending and keeps New Room primary', async () => {
    seed('my-show');
    mockFetch(undefined, () => new Promise<Response>(() => {}));
    const { container } = render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });

    expect(cardBox()).toHaveClass('invisible');
    expect(screen.getByRole('button', { name: 'New Room' })).toHaveClass('bg-primary');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the live card with mono slug, link, and secondary New Room on 200', async () => {
    seed('my-show');
    mockFetch(undefined, () => roomOk('my-show'));
    const { container } = render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });

    await waitFor(() => expect(cardBox()).not.toHaveClass('invisible'));
    expect(cardBox()).toHaveTextContent('You’re hosting my-show in this browser');
    expect(within(cardBox()).getByText('my-show')).toHaveClass('font-mono');
    expect(screen.getByRole('link', { name: 'Back to your room' })).toHaveAttribute('href', '/r/my-show/');
    const newRoom = screen.getByRole('button', { name: 'New Room' });
    expect(newRoom).not.toHaveClass('bg-primary');
    expect(newRoom).toHaveClass('border-hairline');
    expect(localStorage.getItem('om_last_host')).toBe('my-show');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('closes the card and clears only om_last_host on 404', async () => {
    seed('my-show');
    let reply = (_: Response) => {};
    mockFetch(undefined, () => new Promise<Response>((resolve) => { reply = resolve; }));
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });

    expect(cardBox()).toHaveClass('invisible');
    await act(async () => {
      reply(new Response('{}', { status: 404 }));
    });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Back to your room' })).toBeNull());
    expect(screen.getByRole('button', { name: 'New Room' })).toHaveClass('bg-primary');
    expect(localStorage.getItem('om_last_host')).toBeNull();
    expect(localStorage.getItem('om_host_my-show')).toBe('tok-secret');
  });

  it('does not clear a newer om_last_host when an earlier lookup returns 404', async () => {
    seed('room-a', 'tok-a');
    let reply = (_: Response) => {};
    mockFetch(undefined, () => new Promise<Response>((resolve) => { reply = resolve; }));
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });

    expect(cardBox()).toHaveClass('invisible');
    seed('room-b', 'tok-b');
    await act(async () => {
      reply(new Response('{}', { status: 404 }));
    });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Back to your room' })).toBeNull());
    expect(localStorage.getItem('om_last_host')).toBe('room-b');
  });

  it.each([
    ['500', () => new Response('{}', { status: 500 })],
    ['429', () => new Response('{}', { status: 429 })],
    ['TypeError', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['bad JSON', () => new Response('not json', { status: 200 })],
  ])('closes the card without error or clearing om_last_host on %s', async (_, makeError) => {
    seed('my-show');
    let reply = (_: Promise<Response>) => {};
    mockFetch(undefined, () => new Promise<Response>((resolve, reject) => {
      reply = (p) => { p.then(resolve, reject); };
    }));
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });

    expect(cardBox()).toHaveClass('invisible');
    await act(async () => {
      reply(Promise.resolve().then(makeError));
    });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Back to your room' })).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'New Room' })).toHaveClass('bg-primary');
    expect(localStorage.getItem('om_last_host')).toBe('my-show');
    expect(localStorage.getItem('om_host_my-show')).toBe('tok-secret');
  });

  it('hides the card while Choose your own link is open and restores it on Cancel', async () => {
    seed('my-show');
    mockFetch(undefined, () => roomOk('my-show'));
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    await waitFor(() => expect(cardBox()).not.toHaveClass('invisible'));

    fireEvent.click(screen.getByRole('button', { name: 'Choose your own link' }));
    expect(screen.queryByRole('link', { name: 'Back to your room' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Create link' })).toHaveClass('bg-primary');
    expect(screen.getByRole('button', { name: 'New Room' })).not.toHaveClass('bg-primary');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cardBox()).not.toHaveClass('invisible');
    expect(screen.getByRole('link', { name: 'Back to your room' })).toHaveAttribute('href', '/r/my-show/');
    expect(screen.getByRole('button', { name: 'New Room' })).not.toHaveClass('bg-primary');
  });

  it('keeps the live card above the spinning secondary New Room button while creating', async () => {
    seed('my-show');
    mockFetch(() => new Promise<Response>(() => {}), () => roomOk('my-show'));
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    await waitFor(() => expect(cardBox()).not.toHaveClass('invisible'));

    fireEvent.click(screen.getByRole('button', { name: 'New Room' }));
    const busy = screen.getByRole('button', { name: 'Creating your room…' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).not.toHaveClass('bg-primary');
    expect(cardBox()).not.toHaveClass('invisible');
    expect(cardBox().compareDocumentPosition(busy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('persisted pageshow keeps the live card, secondary New Room and focus while rechecking the same room, then closes it on 404', async () => {
    seed('my-show');
    let attempt = 0;
    let reply = (_: Response) => {};
    mockFetch(undefined, () => {
      attempt += 1;
      if (attempt === 1) return roomOk('my-show');
      return new Promise<Response>((resolve) => {
        reply = resolve;
      });
    });
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    await waitFor(() => expect(cardBox()).not.toHaveClass('invisible'));

    const backLink = screen.getByRole('link', { name: 'Back to your room' });
    backLink.focus();
    expect(backLink).toHaveFocus();

    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(lookupCalls()).toHaveLength(2);
    expect(cardBox()).not.toHaveClass('invisible');
    expect(screen.getByRole('button', { name: 'New Room' })).not.toHaveClass('bg-primary');
    expect(screen.getByRole('link', { name: 'Back to your room' })).toHaveFocus();

    await act(async () => {
      reply(new Response('{}', { status: 404 }));
    });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Back to your room' })).toBeNull());
    expect(screen.getByRole('button', { name: 'New Room' })).toHaveClass('bg-primary');
    expect(localStorage.getItem('om_last_host')).toBeNull();
  });

  it('persisted pageshow with a newer room stored hides the card until the answer arrives', async () => {
    seed('room-a', 'tok-a');
    let reply = (_: Response) => {};
    mockFetch(undefined, (url) => {
      if (url.includes('/api/rooms/room-a')) return roomOk('room-a');
      return new Promise<Response>((resolve) => {
        reply = resolve;
      });
    });
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    await waitFor(() => expect(cardBox()).not.toHaveClass('invisible'));

    seed('room-b', 'tok-b');
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(lookupCalls()).toHaveLength(2);
    expect(cardBox()).toHaveClass('invisible');
    expect(cardBox()).toHaveTextContent('You’re hosting room-b in this browser');
    expect(screen.getByRole('button', { name: 'New Room' })).toHaveClass('bg-primary');

    await act(async () => {
      reply(roomOk('room-b'));
    });
    await waitFor(() => expect(cardBox()).not.toHaveClass('invisible'));
    expect(cardBox()).toHaveTextContent('You’re hosting room-b in this browser');
    expect(screen.getByRole('button', { name: 'New Room' })).not.toHaveClass('bg-primary');
  });

  it('persisted pageshow asks for the newer room and ignores a late reply for the older one', async () => {
    seed('room-a', 'tok-a');
    const pending: Record<string, (res: Response) => void> = {};
    mockFetch(undefined, (url) => new Promise<Response>((resolve) => {
      pending[url] = resolve;
    }));
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    expect(lookupCalls().map(([url]) => url)).toEqual([expect.stringContaining('/api/rooms/room-a')]);

    seed('room-b', 'tok-b');
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(lookupCalls().map(([url]) => url)).toEqual([
      expect.stringContaining('/api/rooms/room-a'),
      expect.stringContaining('/api/rooms/room-b'),
    ]);

    const keyA = Object.keys(pending).find((u) => u.includes('/api/rooms/room-a'))!;
    const keyB = Object.keys(pending).find((u) => u.includes('/api/rooms/room-b'))!;
    await act(async () => {
      pending[keyA]!(roomOk('room-a'));
    });
    expect(cardBox()).toHaveClass('invisible');

    await act(async () => {
      pending[keyB]!(roomOk('room-b'));
    });
    await waitFor(() => expect(cardBox()).not.toHaveClass('invisible'));
    expect(cardBox()).toHaveTextContent('You’re hosting room-b in this browser');
  });

  it('persisted pageshow hides the card when storage was cleared', async () => {
    seed('my-show');
    mockFetch(undefined, () => roomOk('my-show'));
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    await waitFor(() => expect(cardBox()).not.toHaveClass('invisible'));
    expect(lookupCalls()).toHaveLength(1);

    localStorage.clear();
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(screen.queryByRole('link', { name: 'Back to your room' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New Room' })).toHaveClass('bg-primary');
    expect(lookupCalls()).toHaveLength(1);
  });

  it('persisted pageshow hides the card and shows storage alert with 0 lookups when storage is blocked', async () => {
    seed('my-show');
    mockFetch(undefined, () => roomOk('my-show'));
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    await waitFor(() => expect(cardBox()).not.toHaveClass('invisible'));
    expect(lookupCalls()).toHaveLength(1);

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(screen.queryByRole('link', { name: 'Back to your room' })).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('This browser blocks site storage');
    expect(lookupCalls()).toHaveLength(1);
  });

  it.each([
    ['no pointer', () => {}],
    ['pointer without token', () => localStorage.setItem('om_last_host', 'my-show')],
    [
      'invalid slug',
      () => {
        localStorage.setItem('om_last_host', '../bad');
        localStorage.setItem('om_host_../bad', 'tok-bad');
      },
    ],
  ])('shows no card and makes 0 lookups with %s', async (_, setup) => {
    setup();
    mockFetch();
    render(<Landing />);
    await screen.findByRole('heading', { level: 1, name: HEADLINE });
    expect(screen.queryByRole('link', { name: 'Back to your room' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New Room' })).toHaveClass('bg-primary');
    expect(lookupCalls()).toHaveLength(0);
  });

  it('without showDirectoryPicker: shows no card and makes 0 lookups even with pointer and token', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', vi.fn());
    seed('my-show');
    mockFetch();
    render(<Landing />);
    expect(await screen.findByRole('status')).toHaveTextContent('Hosting needs Chrome, Edge or Arc on a computer');
    expect(screen.queryByRole('link', { name: 'Back to your room' })).toBeNull();
    expect(lookupCalls()).toHaveLength(0);
  });
});

describe('Error-reporting notice in the footer', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ checkoutUrl: null, sponsors: [] }), { status: 200 })));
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
