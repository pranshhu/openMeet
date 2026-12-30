import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import app from '../src/index.js';

// Each interceptor answers one GET to api.polar.sh; any other outbound request fails,
// and an interceptor a test leaves unused fails that test.
type Interceptor = { path: (p: string) => boolean; status: number; body: unknown };
let pending: Interceptor[] = [];
function intercept(path: Interceptor['path'], status: number, body: unknown) {
  pending.push({ path, status, body });
}

describe('GET /api/sponsors', () => {
  beforeEach(async () => {
    pending = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      const i =
        url.origin === 'https://api.polar.sh' && req.method === 'GET'
          ? pending.findIndex((x) => x.path(url.pathname + url.search))
          : -1;
      if (i < 0) throw new Error(`unmocked fetch: ${req.method} ${req.url}`);
      const { status, body } = pending.splice(i, 1)[0]!;
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    });
    try {
      await caches.default.delete(new Request('https://test/api/sponsors', { method: 'GET' }));
    } catch {}
  });

  afterEach(() => {
    vi.restoreAllMocks();
    expect(pending).toEqual([]);
  });

  it('unconfigured returns checkoutUrl: null', async () => {
    const res = await SELF.fetch('https://test/api/sponsors');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      checkoutUrl: null,
      sponsors: [],
    });
  });

  it('unconfigured when token, product id, or checkout url is missing', async () => {
    // Missing token
    const resNoToken = await app.fetch(
      new Request('https://test/api/sponsors'),
      {
        ...env,
        POLAR_PRODUCT_ID: 'prod_123',
        SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/c1',
      }
    );
    expect(await resNoToken.json()).toEqual({ checkoutUrl: null, sponsors: [] });

    // Missing product id
    const resNoProd = await app.fetch(
      new Request('https://test/api/sponsors'),
      {
        ...env,
        POLAR_ACCESS_TOKEN: 'token_123',
        SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/c1',
      }
    );
    expect(await resNoProd.json()).toEqual({ checkoutUrl: null, sponsors: [] });

    // Missing checkout url
    const resNoUrl = await app.fetch(
      new Request('https://test/api/sponsors'),
      {
        ...env,
        POLAR_ACCESS_TOKEN: 'token_123',
        POLAR_PRODUCT_ID: 'prod_123',
      }
    );
    expect(await resNoUrl.json()).toEqual({ checkoutUrl: null, sponsors: [] });
  });

  it('only approved customers >= $25 appear', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('/v1/orders/'), 200, {
      items: [
        {
          id: 'ord_1',
          status: 'paid',
          net_amount: 2500,
          customer_id: 'cust_approved_exact',
          customer: {
            id: 'cust_approved_exact',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Exact $25' },
        },
        {
          id: 'ord_2',
          status: 'paid',
          net_amount: 2499,
          customer_id: 'cust_approved_under',
          customer: {
            id: 'cust_approved_under',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Under $25' },
        },
        {
          id: 'ord_3',
          status: 'paid',
          net_amount: 5000,
          customer_id: 'cust_unapproved',
          customer: {
            id: 'cust_unapproved',
            metadata: { sponsor_approved: false },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Unapproved $50' },
        },
        {
          id: 'ord_4',
          status: 'paid',
          net_amount: 3000,
          customer_id: 'cust_string_true',
          customer: {
            id: 'cust_string_true',
            metadata: { sponsor_approved: 'true' },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'String True $30' },
        },
      ],
      pagination: { max_page: 1 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.checkoutUrl).toBe('https://buy.polar.sh/test');
    expect(body.sponsors).toHaveLength(2);
    const names = body.sponsors.map((s: any) => s.name);
    expect(names).toContain('Exact $25');
    expect(names).toContain('String True $30');
    expect(names).not.toContain('Under $25');
    expect(names).not.toContain('Unapproved $50');
  });

  it('totals add up across several orders and pages', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('page=1'), 200, {
      items: [
        {
          id: 'ord_1',
          status: 'paid',
          net_amount: 1500,
          customer_id: 'cust_multi',
          customer: {
            id: 'cust_multi',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Multi Order' },
        },
      ],
      pagination: { max_page: 2 },
    });

    intercept((p) => p.includes('page=2'), 200, {
      items: [
        {
          id: 'ord_2',
          status: 'paid',
          net_amount: 1500,
          customer_id: 'cust_multi',
          customer: {
            id: 'cust_multi',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-02T00:00:00Z',
          custom_field_data: { sponsor_name: 'Multi Order' },
        },
      ],
      pagination: { max_page: 2 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.sponsors).toHaveLength(1);
    expect(body.sponsors[0]).toEqual({ name: 'Multi Order', url: null, logo: null });
    expect(body).not.toHaveProperty('available');
  });

  it('refunds subtract', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('/v1/orders/'), 200, {
      items: [
        {
          id: 'ord_1',
          status: 'partially_refunded',
          net_amount: 5000,
          refunded_amount: 3000,
          refunded_tax_amount: 500,
          customer_id: 'cust_partially_refunded',
          customer: {
            id: 'cust_partially_refunded',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Refunded Net $25' },
        },
        {
          id: 'ord_2',
          status: 'partially_refunded',
          net_amount: 3000,
          refunded_amount: 1000,
          refunded_tax_amount: 0,
          customer_id: 'cust_refunded_below',
          customer: {
            id: 'cust_refunded_below',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Refunded Under' },
        },
      ],
      pagination: { max_page: 1 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.sponsors).toHaveLength(1);
    expect(body.sponsors[0].name).toBe('Refunded Net $25');
  });

  it('non-https url/logo become null', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('/v1/orders/'), 200, {
      items: [
        {
          id: 'ord_1',
          status: 'paid',
          net_amount: 5000,
          customer_id: 'cust_urls',
          customer: {
            id: 'cust_urls',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: {
            sponsor_name: 'URL Tester',
            sponsor_website: 'http://insecure.org',
            sponsor_logo_url: 'ftp://ftp.example.com/logo.svg',
          },
        },
        {
          id: 'ord_2',
          status: 'paid',
          net_amount: 5000,
          customer_id: 'cust_valid_urls',
          customer: {
            id: 'cust_valid_urls',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: {
            sponsor_name: 'Valid URL Tester',
            sponsor_website: 'https://example.com',
            sponsor_logo_url: 'https://example.com/logo.png',
          },
        },
      ],
      pagination: { max_page: 1 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    const urlTester = body.sponsors.find((s: any) => s.name === 'URL Tester');
    expect(urlTester.url).toBeNull();
    expect(urlTester.logo).toBeNull();

    const validTester = body.sponsors.find((s: any) => s.name === 'Valid URL Tester');
    expect(validTester.url).toBe('https://example.com');
    expect(validTester.logo).toBe('https://example.com/logo.png');
  });

  it('missing name is skipped and name is trimmed to max 60 chars', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    const longName = 'A'.repeat(80);
    intercept((p) => p.includes('/v1/orders/'), 200, {
      items: [
        {
          id: 'ord_1',
          status: 'paid',
          net_amount: 5000,
          customer_id: 'cust_no_name',
          customer: {
            id: 'cust_no_name',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: {
            sponsor_name: '   ',
          },
        },
        {
          id: 'ord_2',
          status: 'paid',
          net_amount: 5000,
          customer_id: 'cust_long_name',
          customer: {
            id: 'cust_long_name',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: {
            sponsor_name: `   ${longName}   `,
          },
        },
      ],
      pagination: { max_page: 1 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.sponsors).toHaveLength(1);
    expect(body.sponsors[0].name).toBe('A'.repeat(60));
  });

  it('Polar error returns 200 empty-but-configured with short max-age', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('/v1/orders/'), 500, 'Internal Server Error');

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toEqual({
      checkoutUrl: 'https://buy.polar.sh/test',
      sponsors: [],
    });
    expect(res.headers.get('Cache-Control')).toContain('max-age=60');
  });

  it('response never contains amount, email or the token', async () => {
    const secretToken = 'super_secret_polar_token_xyz';
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: secretToken,
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('/v1/orders/'), 200, {
      items: [
        {
          id: 'ord_1',
          status: 'paid',
          net_amount: 10000,
          customer_id: 'cust_1',
          customer: {
            id: 'cust_1',
            email: 'donor@example.com',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Donor' },
        },
      ],
      pagination: { max_page: 1 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    const text = await res.text();
    expect(text).not.toContain('amount');
    expect(text).not.toContain('email');
    expect(text).not.toContain('donor@example.com');
    expect(text).not.toContain(secretToken);
    expect(text).not.toContain('weight');
    expect(text).not.toContain('available');
    expect(text).not.toContain('totalCents');
    const body = JSON.parse(text) as any;
    expect(Object.keys(body)).toEqual(['checkoutUrl', 'sponsors']);
    expect(Object.keys(body.sponsors[0])).toEqual(['name', 'url', 'logo']);
  });

  it('sponsors are sorted descending by total without exposing amounts', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('/v1/orders/'), 200, {
      items: [
        {
          id: 'ord_1',
          status: 'paid',
          net_amount: 3000,
          customer_id: 'cust_smaller',
          customer: {
            id: 'cust_smaller',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Smaller Sponsor' },
        },
        {
          id: 'ord_2',
          status: 'paid',
          net_amount: 10000,
          customer_id: 'cust_larger',
          customer: {
            id: 'cust_larger',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Larger Sponsor' },
        },
      ],
      pagination: { max_page: 1 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.sponsors).toEqual([
      { name: 'Larger Sponsor', url: null, logo: null },
      { name: 'Smaller Sponsor', url: null, logo: null },
    ]);
  });

  it('places a higher total first even when its name sorts last', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('/v1/orders/'), 200, {
      items: [
        {
          id: 'ord_able',
          status: 'paid',
          net_amount: 3000,
          customer_id: 'cust_able',
          customer: { id: 'cust_able', metadata: { sponsor_approved: true } },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Able Smaller' },
        },
        {
          id: 'ord_zeta',
          status: 'paid',
          net_amount: 10000,
          customer_id: 'cust_zeta',
          customer: { id: 'cust_zeta', metadata: { sponsor_approved: true } },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Zeta Larger' },
        },
      ],
      pagination: { max_page: 1 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.sponsors.map((s: any) => s.name)).toEqual(['Zeta Larger', 'Able Smaller']);
  });

  it('shows the sponsor name from the newest order when Polar lists older first', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('/v1/orders/'), 200, {
      items: [
        {
          id: 'ord_old',
          status: 'paid',
          net_amount: 2000,
          customer_id: 'cust_renamed',
          customer: { id: 'cust_renamed', metadata: { sponsor_approved: true } },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Old Name' },
        },
        {
          id: 'ord_new',
          status: 'paid',
          net_amount: 2000,
          customer_id: 'cust_renamed',
          customer: { id: 'cust_renamed', metadata: { sponsor_approved: true } },
          created_at: '2026-02-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'New Name' },
        },
      ],
      pagination: { max_page: 1 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.sponsors).toEqual([{ name: 'New Name', url: null, logo: null }]);
  });

  it('caches successful response for 10 minutes (max-age=600)', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('/v1/orders/'), 200, {
      items: [
        {
          id: 'ord_1',
          status: 'paid',
          net_amount: 5000,
          customer_id: 'cust_1',
          customer: {
            id: 'cust_1',
            metadata: { sponsor_approved: true },
          },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Cached Sponsor' },
        },
      ],
      pagination: { max_page: 1 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('max-age=600');

    // Second request should be served from cache without another request to Polar
    const cachedRes = await app.fetch(new Request('https://test/api/sponsors?extra=query'), testEnv);
    expect(cachedRes.status).toBe(200);
    const body = (await cachedRes.json()) as any;
    expect(body.sponsors[0].name).toBe('Cached Sponsor');
  });

  it('returns identical body across totals below and above the old $800 floor', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    const fetchWithTotals = async (alphaCents: number, betaCents: number) => {
      intercept((p) => p.includes('/v1/orders/'), 200, {
        items: [
          {
            id: 'ord_alpha',
            status: 'paid',
            net_amount: alphaCents,
            customer_id: 'cust_alpha',
            customer: { id: 'cust_alpha', metadata: { sponsor_approved: true } },
            created_at: '2026-01-01T00:00:00Z',
            custom_field_data: { sponsor_name: 'Alpha' },
          },
          {
            id: 'ord_beta',
            status: 'paid',
            net_amount: betaCents,
            customer_id: 'cust_beta',
            customer: { id: 'cust_beta', metadata: { sponsor_approved: true } },
            created_at: '2026-01-01T00:00:00Z',
            custom_field_data: { sponsor_name: 'Beta' },
          },
        ],
        pagination: { max_page: 1 },
      });
      const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
      expect(res.status).toBe(200);
      return res.text();
    };

    const belowText = await fetchWithTotals(50000, 3000);
    await caches.default.delete(new Request('https://test/api/sponsors', { method: 'GET' }));
    const aboveText = await fetchWithTotals(150000, 90000);

    expect(belowText).toBe(aboveText);
    const parsed = JSON.parse(belowText) as any;
    expect(parsed).toEqual({
      checkoutUrl: 'https://buy.polar.sh/test',
      sponsors: [
        { name: 'Alpha', url: null, logo: null },
        { name: 'Beta', url: null, logo: null },
      ],
    });
    expect(Object.keys(parsed)).toEqual(['checkoutUrl', 'sponsors']);
    for (const s of parsed.sponsors) {
      expect(Object.keys(s)).toEqual(['name', 'url', 'logo']);
    }
  });

  it('breaks equal-total ties by name regardless of created_at', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    const fetchWithDates = async (zedDate: string, amyDate: string) => {
      intercept((p) => p.includes('/v1/orders/'), 200, {
        items: [
          {
            id: 'ord_zed',
            status: 'paid',
            net_amount: 5000,
            customer_id: 'cust_zed',
            customer: { id: 'cust_zed', metadata: { sponsor_approved: true } },
            created_at: zedDate,
            custom_field_data: { sponsor_name: 'Zed' },
          },
          {
            id: 'ord_amy',
            status: 'paid',
            net_amount: 5000,
            customer_id: 'cust_amy',
            customer: { id: 'cust_amy', metadata: { sponsor_approved: true } },
            created_at: amyDate,
            custom_field_data: { sponsor_name: 'Amy' },
          },
        ],
        pagination: { max_page: 1 },
      });
      const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
      expect(res.status).toBe(200);
      return res.text();
    };

    const firstText = await fetchWithDates('2026-06-01T00:00:00Z', '2026-01-01T00:00:00Z');
    await caches.default.delete(new Request('https://test/api/sponsors', { method: 'GET' }));
    const swappedText = await fetchWithDates('2026-01-01T00:00:00Z', '2026-06-01T00:00:00Z');

    expect(firstText).toBe(swappedText);
    const body = JSON.parse(firstText) as any;
    expect(body.sponsors.map((s: any) => s.name)).toEqual(['Amy', 'Zed']);
  });

  it('sorts by aggregated post-refund total', async () => {
    const testEnv = {
      ...env,
      POLAR_ACCESS_TOKEN: 'test_token',
      POLAR_PRODUCT_ID: 'prod_123',
      SPONSOR_CHECKOUT_URL: 'https://buy.polar.sh/test',
    };

    intercept((p) => p.includes('/v1/orders/'), 200, {
      items: [
        {
          id: 'ord_refunded',
          status: 'partially_refunded',
          net_amount: 10000,
          refunded_amount: 7000,
          refunded_tax_amount: 0,
          customer_id: 'cust_refunded',
          customer: { id: 'cust_refunded', metadata: { sponsor_approved: true } },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Refunded' },
        },
        {
          id: 'ord_multi_1',
          status: 'paid',
          net_amount: 2000,
          customer_id: 'cust_multi',
          customer: { id: 'cust_multi', metadata: { sponsor_approved: true } },
          created_at: '2026-01-01T00:00:00Z',
          custom_field_data: { sponsor_name: 'Multi' },
        },
        {
          id: 'ord_multi_2',
          status: 'paid',
          net_amount: 2000,
          customer_id: 'cust_multi',
          customer: { id: 'cust_multi', metadata: { sponsor_approved: true } },
          created_at: '2026-01-02T00:00:00Z',
          custom_field_data: { sponsor_name: 'Multi' },
        },
      ],
      pagination: { max_page: 1 },
    });

    const res = await app.fetch(new Request('https://test/api/sponsors'), testEnv);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.sponsors.map((s: any) => s.name)).toEqual(['Multi', 'Refunded']);
  });

  it('includes CORS headers when Origin matches PAGES_ORIGIN', async () => {
    const res = await SELF.fetch('https://test/api/sponsors', {
      headers: { Origin: env.PAGES_ORIGIN },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(env.PAGES_ORIGIN);
  });
});
