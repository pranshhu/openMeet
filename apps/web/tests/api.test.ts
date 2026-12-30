import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoom, createProblem, NOT_A_SLUG, getRoom, getTurnCred, patchRecording, getSponsors } from '@/lib/api';

describe('api client', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('createRoom POSTs with credentials and returns slug + host_token', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(
        JSON.stringify({ slug: 'xyz-abcd-pqr', host_token: 'abc', expires_at: 123 }),
        { status: 201 }
      )
    );
    const out = await createRoom();
    expect(out).toEqual({ slug: 'xyz-abcd-pqr', host_token: 'abc', expires_at: 123 });
    const [url, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(String(url)).toContain('/api/rooms');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
  });

  it('createRoom throws on non-201', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(new Response('{}', { status: 429 }));
    await expect(createRoom()).rejects.toThrow();
  });

  it('getRoom returns null on 404', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(new Response('{}', { status: 404 }));
    expect(await getRoom('xyz-abcd-pqr')).toBeNull();
  });

  it('getRoom returns metadata on 200', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(JSON.stringify({ slug: 'xyz-abcd-pqr', expires_at: 9, consumed: 0 }), {
        status: 200,
      })
    );
    expect(await getRoom('xyz-abcd-pqr')).toEqual({
      slug: 'xyz-abcd-pqr',
      expires_at: 9,
      consumed: 0,
    });
  });

  it('getTurnCred POSTs slug and returns ice config', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(
        JSON.stringify({ urls: ['stun:stun.cloudflare.com:3478'], username: 'u', credential: 'c', ttl: 600 }),
        { status: 200 }
      )
    );
    const cred = await getTurnCred('xyz-abcd-pqr');
    expect(cred.urls).toContain('stun:stun.cloudflare.com:3478');
    const [, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ slug: 'xyz-abcd-pqr' });
  });

  it('patchRecording sends Authorization: Bearer when a host token is given', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    await patchRecording('rec1', { status: 'finalized' }, 'tok-99');
    const [url, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(String(url)).toContain('/api/recordings/rec1');
    expect(init.method).toBe('PATCH');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-99');
  });

  it('patchRecording omits Authorization when no host token', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    await patchRecording('rec1', { status: 'finalized' });
    const [, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('getSponsors fetches /api/sponsors and returns sponsors data', async () => {
    const mockData = {
      checkoutUrl: 'https://buy.polar.sh/sample',
      sponsors: [{ name: 'Acme', url: 'https://acme.com', logo: null }],
    };
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(JSON.stringify(mockData), { status: 200 })
    );
    const data = await getSponsors();
    expect(data).toEqual(mockData);
    const [url] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(String(url)).toContain('/api/sponsors');
  });

  it('getSponsors throws on non-200', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(new Response('{}', { status: 500 }));
    await expect(getSponsors()).rejects.toThrow();
  });
});

describe('createRoom with a chosen name', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const created = () =>
    new Response(JSON.stringify({ slug: 'my-show', host_token: 'tok', expires_at: 1 }), { status: 201 });
  const firstCall = () => (fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];

  it('sends the name as a JSON body', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(created());
    const out = await createRoom('my-show');
    expect(out.slug).toBe('my-show');
    const [url, init] = firstCall();
    expect(String(url)).toContain('/api/rooms');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('include');
    expect(init.body).toBe('{"name":"my-show"}');
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
  });

  it('sends no body and no header without a name', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(created());
    await createRoom();
    const [, init] = firstCall();
    expect(init.body).toBeUndefined();
    expect(init.headers).toBeUndefined();
  });

  it('rejects with the HTTP status on a taken name', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(new Response('{}', { status: 409 }));
    const err = await createRoom('my-show').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('createRoom failed: 409');
    expect((err as Error & { status?: number }).status).toBe(409);
  });
});

describe('createProblem', () => {
  it('exports NOT_A_SLUG', () => {
    expect(NOT_A_SLUG).toBe(
      'Use 3 to 32 lowercase letters, digits or hyphens, starting and ending with a letter or digit.'
    );
  });

  it.each([
    [
      { status: 409, message: 'raw-409' },
      { at: 'link', title: 'That name is taken. Try another one.' },
    ],
    [{ status: 400, message: 'raw-400' }, { at: 'link', title: NOT_A_SLUG }],
    [
      { status: 429, message: 'raw-429' },
      { at: 'page', title: 'Too many new rooms from this network', text: 'Try again in a minute.' },
    ],
    [
      new TypeError('Failed to fetch'),
      { at: 'page', title: 'Can’t reach openMeet right now', text: 'Check your connection and try again.' },
    ],
    [null, { at: 'page', title: 'Could not create the room', text: 'Try again.' }],
    [new Error('secret-detail'), { at: 'page', title: 'Could not create the room', text: 'Try again.' }],
    [{ status: 500, message: 'secret-detail' }, { at: 'page', title: 'Could not create the room', text: 'Try again.' }],
    [
      Object.assign(new TypeError('Failed'), { status: 500 }),
      { at: 'page', title: 'Could not create the room', text: 'Try again.' },
    ],
  ])('maps %o without leaking raw error messages', (error, expected) => {
    expect(createProblem(error)).toEqual(expected);
  });
});
