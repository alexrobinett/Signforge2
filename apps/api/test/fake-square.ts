/**
 * A fake Square (#89) for the connector's tests, answered in memory by `fetch` at the sandbox's host, as Square's
 * documentation describes API version 2026-11-18: the code flow (a JSON token endpoint that checks the client and its
 * secret, that a code is used once, and answers a refresh with the same reusable refresh token), revocation as
 * `Client <secret>` of the seller's whole authorization or, with `revoke_only_access_token`, of one access token, and
 * the reads the connector makes (the seller, its locations, the catalog a page at a time, the inventory counts), each
 * refused without `Square-Version: 2026-11-18`. One seller (`MERCHANT` unless named), one café, two locations. `signedEvent` makes a webhook as
 * Square signs it.
 *
 * Square does not document the error code its token endpoint gives a revoked refresh token: this one answers
 * `ACCESS_TOKEN_REVOKED` unless told another (`refusesRevokedRefreshWith`), and the live sandbox run checks it.
 */
import { SQUARE_VERSION } from '../src/connectors/square';

const HOST = 'connect.squareupsandbox.com';
export const SQUARE_CLIENT = { id: 'sandbox-sq0idb-signforge', secret: 'sandbox-sq0csb-secret' };
export const MERCHANT = 'MERCHANT1';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refused = (status: number, code: string) => json({ errors: [{ category: 'AUTHENTICATION_ERROR', code, detail: 'refused' }] }, status);

const variation = (id: string, item: string, name: string, cents: number, extra: Record<string, unknown> = {}) => ({
  type: 'ITEM_VARIATION',
  id,
  present_at_all_locations: true,
  item_variation_data: { item_id: item, name, pricing_type: 'FIXED_PRICING', price_money: { amount: cents, currency: 'USD' }, ...extra },
});

export function fakeSquare({ now, merchant = MERCHANT }: { now: () => number; merchant?: string }) {
  let n = 0;
  const codes = new Set<string>();
  const refreshTokens = new Map<string, boolean>();
  const accessTokens = new Map<string, { live: boolean; expiresAt: number }>();
  /** Paths that answer 500, as Square down. */
  const failing = new Set<string>();
  /** Every request Square got: its path, for the token endpoint its grant type, for a revoke whether one token only. */
  const requests: { path: string; grantType?: string; onlyToken?: boolean }[] = [];
  let revokedRefresh = 'ACCESS_TOKEN_REVOKED';
  const catalog = [
    {
      type: 'ITEM',
      id: 'LATTE',
      present_at_all_locations: true,
      item_data: {
        name: 'Latte',
        description_plaintext: 'Double shot',
        categories: [{ id: 'COFFEE' }],
        variations: [variation('LATTE-R', 'LATTE', 'Regular', 450)],
      },
    },
    {
      type: 'ITEM',
      id: 'CROISSANT',
      present_at_all_locations: true,
      item_data: { name: 'Croissant', categories: [{ id: 'BAKERY' }], variations: [variation('CROISSANT-R', 'CROISSANT', 'Regular', 325)] },
    },
    {
      type: 'ITEM',
      id: 'SCONE',
      present_at_all_locations: true,
      item_data: { name: 'Scone', categories: [{ id: 'BAKERY' }], variations: [variation('SCONE-R', 'SCONE', 'Regular', 350, { track_inventory: true })] },
    },
  ];
  const categories = [
    { type: 'CATEGORY', id: 'COFFEE', category_data: { name: 'Coffee' } },
    { type: 'CATEGORY', id: 'BAKERY', category_data: { name: 'Bakery' } },
  ];
  const counts = new Map([['SCONE-R', 6]]);
  const locations = [
    { id: 'L1MAIN', name: 'Main St', status: 'ACTIVE', language_code: 'en-US', currency: 'USD', merchant_id: merchant },
    { id: 'L2OLD', name: 'Old Town (closed)', status: 'INACTIVE', language_code: 'en-US', currency: 'USD', merchant_id: merchant },
  ];

  const issue = (refresh = `sq-refresh-${++n}-${crypto.randomUUID()}`) => {
    const access = `sq-access-${++n}-${crypto.randomUUID()}`;
    const expiresAt = now() + 30 * 86_400_000;
    accessTokens.set(access, { live: true, expiresAt });
    refreshTokens.set(refresh, true);
    return json({ access_token: access, token_type: 'bearer', expires_at: new Date(expiresAt).toISOString(), merchant_id: merchant, refresh_token: refresh });
  };

  /** Every token the seller granted this application. */
  const revokeAll = () => {
    for (const t of accessTokens.values()) t.live = false;
    for (const t of refreshTokens.keys()) refreshTokens.set(t, false);
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const body = req.method === 'POST' ? await req.json<Record<string, unknown>>() : {};
    requests.push({
      path: url.pathname,
      ...(typeof body.grant_type === 'string' && { grantType: body.grant_type }),
      ...(typeof body.revoke_only_access_token === 'boolean' && { onlyToken: body.revoke_only_access_token }),
    });
    if (url.host !== HOST) return json({ errors: [{ code: 'NOT_FOUND' }] }, 404);
    if (req.headers.get('square-version') !== SQUARE_VERSION) return json({ errors: [{ code: 'INVALID_VERSION' }] }, 400);
    if (failing.has(url.pathname)) return json({ errors: [{ category: 'API_ERROR', code: 'INTERNAL_SERVER_ERROR' }] }, 500);
    if (url.pathname === '/oauth2/token') {
      // The code flow: the client's secret, and no PKCE mixed in.
      if (body.client_id !== SQUARE_CLIENT.id || body.client_secret !== SQUARE_CLIENT.secret || 'code_verifier' in body) return refused(401, 'UNAUTHORIZED');
      if (body.grant_type === 'authorization_code') {
        if (!codes.delete(String(body.code))) return json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'BAD_REQUEST' }] }, 400);
        return issue();
      }
      if (body.grant_type === 'refresh_token') {
        if (!refreshTokens.get(String(body.refresh_token))) return refused(401, revokedRefresh);
        // The code flow's refresh token is reusable: the same one comes back.
        return issue(String(body.refresh_token));
      }
      return json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'BAD_REQUEST' }] }, 400);
    }
    if (url.pathname === '/oauth2/revoke') {
      if (req.headers.get('authorization') !== `Client ${SQUARE_CLIENT.secret}` || body.client_id !== SQUARE_CLIENT.id) return refused(401, 'UNAUTHORIZED');
      const named = accessTokens.get(String(body.access_token));
      if (body.revoke_only_access_token === true) {
        if (named) named.live = false;
        return json({ success: true });
      }
      revokeAll();
      return json({ success: true });
    }
    const token = accessTokens.get(req.headers.get('authorization')?.replace(/^Bearer /, '') ?? '');
    if (!token) return refused(401, 'UNAUTHORIZED');
    if (!token.live) return refused(401, 'ACCESS_TOKEN_REVOKED');
    if (token.expiresAt <= now()) return refused(401, 'ACCESS_TOKEN_EXPIRED');
    if (url.pathname === '/v2/merchants/me') return json({ merchant: { id: merchant, business_name: 'Corner Café', main_location_id: 'L1MAIN' } });
    if (url.pathname === '/v2/locations') return json({ locations });
    const location = locations.find((l) => url.pathname === `/v2/locations/${l.id}`);
    if (location) return json({ location });
    if (url.pathname === '/v2/catalog/search') {
      // One item a page, so the connector follows the cursor.
      const at = Number(body.cursor ?? 0);
      const next = at + 1 < catalog.length ? { cursor: String(at + 1) } : {};
      return json({ objects: catalog.slice(at, at + 1), related_objects: categories, ...next });
    }
    if (url.pathname === '/v2/inventory/counts/batch-retrieve') {
      const at = Array.isArray(body.location_ids) ? body.location_ids[0] : undefined;
      return json({
        counts: [...counts].map(([id, q]) => ({
          catalog_object_id: id,
          catalog_object_type: 'ITEM_VARIATION',
          state: 'IN_STOCK',
          location_id: at,
          quantity: String(q),
        })),
      });
    }
    return json({ errors: [{ code: 'NOT_FOUND' }] }, 404);
  };

  return {
    fetch,
    requests,
    /** The seller approving on Square's authorize page: where Square sends the browser back, with a code. */
    consent(authorizeUrl: string, redirectUri: string) {
      const u = new URL(authorizeUrl);
      const p = u.searchParams;
      if (u.host !== HOST || u.pathname !== '/oauth2/authorize' || p.get('client_id') !== SQUARE_CLIENT.id || p.has('code_challenge'))
        throw new Error(`not an authorize URL Square's code flow accepts: ${authorizeUrl}`);
      const code = `sq-code-${++n}`;
      codes.add(code);
      const back = new URL(redirectUri);
      back.searchParams.set('code', code);
      back.searchParams.set('state', p.get('state') ?? '');
      return back;
    },
    /** Make `path` answer 500 until `heal`. */
    fail(path: string) {
      failing.add(path);
    },
    heal(path: string) {
      failing.delete(path);
    },
    /** The seller removes SignForge in Square's dashboard: every token it granted is revoked. */
    removeApp: revokeAll,
    /** The error code the token endpoint answers a revoked refresh token with. */
    refusesRevokedRefreshWith(code: string) {
      revokedRefresh = code;
    },
    /** Whether Square still takes `accessToken`. */
    takes: (accessToken: string) => accessTokens.get(accessToken)?.live === true,
    /** The seller marks a variation sold out at a location in Square's dashboard. */
    soldOut(variationId: string, locationId: string) {
      for (const item of catalog)
        for (const v of item.item_data.variations)
          if (v.id === variationId) Object.assign(v.item_variation_data, { location_overrides: [{ location_id: locationId, sold_out: true }] });
    },
    /** A count changes at the till. */
    setCount(variationId: string, quantity: number) {
      counts.set(variationId, quantity);
    },
    liveTokens: () => [...accessTokens.values()].filter((t) => t.live).length + [...refreshTokens.values()].filter(Boolean).length,
    issuedTokens: () => [...accessTokens.keys(), ...refreshTokens.keys()],
  };
}

/** A webhook as Square sends it to `notificationUrl`, signed with `key` over the URL's bytes and the body's: an event as JSON, or bytes as they are. */
export async function signedEvent(notificationUrl: string, key: string, event: Record<string, unknown> | Uint8Array, signature?: string | null) {
  const body = event instanceof Uint8Array ? event : new TextEncoder().encode(JSON.stringify(event));
  const head = new TextEncoder().encode(notificationUrl);
  const signed = new Uint8Array(head.length + body.length);
  signed.set(head);
  signed.set(body, head.length);
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', k, signed))));
  const sig = signature === undefined ? mac : signature;
  return new Request(notificationUrl, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...(sig === null ? {} : { 'x-square-hmacsha256-signature': sig }) },
  });
}
