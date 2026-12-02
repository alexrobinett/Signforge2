/**
 * Square (#89): a seller's locations, and one location's menu as a table (`squareMenu` in `@signforge/feeds`) for Menu
 * board's items, prices and sold-out state. Checked against Square's documentation, API version 2026-11-18, on
 * 2026-12-02.
 *
 * OAuth departs from ./oauth.ts, so it is written here (developer.squareup.com/docs/oauth-api):
 * - PKCE flow: the authorize URL carries `code_challenge` (Square's S256, with no `code_challenge_method`), and the token
 *   endpoint takes `code_verifier` with no client secret. Square's other flow, for confidential clients, takes the secret
 *   instead of a verifier and cannot be mixed with PKCE; PKCE keeps the code bound to this authorization, as every
 *   connector's is (RFC 9700).
 * - Token requests are JSON, `client_id` in the body, and the answer's lifetime is `expires_at` (ISO 8601): 30 days.
 * - A PKCE refresh token is single-use and lasts 90 days: each refresh answers a new one, stored over the old.
 * - Revocation (`/oauth2/revoke`) authenticates as `Client <application secret>` and revokes every token the seller
 *   granted this application, so another org's connection to the same seller stops working too.
 * - The redirect URI is the application's registered one: Square takes `redirect_uri` only for PKCE's dynamic ports.
 * - `session=false` makes a seller with several Square accounts pick one (production; the sandbox ignores it).
 *
 * The application id says which Square: a sandbox application's starts `sandbox-`.
 */
import { FeedError, squareMenu } from '@signforge/feeds';
import { type Grant, type ProviderAdapter, ProviderError, type ProviderFetch } from './adapter';

/** The Square-Version every request sends. */
export const SQUARE_VERSION = '2026-11-18';
/** Read the catalog (ITEMS_READ), the location's inventory (INVENTORY_READ), and the seller and its locations (MERCHANT_PROFILE_READ). */
const SQUARE_SCOPES = ['ITEMS_READ', 'INVENTORY_READ', 'MERCHANT_PROFILE_READ'] as const;
/** Pages of the catalog, and of the inventory counts, read at most (1,000 each): a menu past that cannot fit a snapshot. */
const MAX_PAGES = 4;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function square(env: Env): ProviderAdapter | undefined {
  const { SQUARE_APPLICATION_ID: id, SQUARE_APPLICATION_SECRET: secret } = env;
  return id && secret ? squareAdapter({ id, secret }) : undefined;
}

export function squareAdapter(client: { id: string; secret: string }): ProviderAdapter {
  const host = client.id.startsWith('sandbox-') ? 'connect.squareupsandbox.com' : 'connect.squareup.com';
  const base = `https://${host}`;
  const headers = (authorization?: string) => ({
    'square-version': SQUARE_VERSION,
    'content-type': 'application/json',
    accept: 'application/json',
    ...(authorization && { authorization }),
  });

  /** A token answer as a grant, and the seller it is for; a refused code or refresh token is `invalid_grant`. */
  const token = async (http: ProviderFetch, body: Obj) => {
    const res = await http(`${base}/oauth2/token`, { method: 'POST', headers: headers(), body: JSON.stringify({ client_id: client.id, ...body }) });
    const answer: unknown = await res.json().catch(() => undefined);
    // Square answers a code that is used, expired or another's, and a refresh token it no longer takes, 400 or 401.
    if (res.status === 400 || res.status === 401) throw new ProviderError('invalid_grant', 'Square refused the grant');
    if (!res.ok) throw new ProviderError('http-status', `Square's token endpoint answered ${res.status}`);
    if (!isObj(answer)) throw new ProviderError('malformed', 'the token answer is not a JSON object');
    const { access_token, token_type, expires_at, refresh_token, merchant_id } = answer;
    const expiresAt = typeof expires_at === 'string' ? Date.parse(expires_at) : Number.NaN;
    if (typeof access_token !== 'string' || !access_token || String(token_type).toLowerCase() !== 'bearer' || Number.isNaN(expiresAt))
      throw new ProviderError('malformed', 'the token answer is not a bearer token with an expiry');
    if (typeof merchant_id !== 'string' || !merchant_id) throw new ProviderError('malformed', 'the token answer names no seller');
    const grant: Grant = { accessToken: access_token, refreshToken: typeof refresh_token === 'string' && refresh_token ? refresh_token : null, expiresAt };
    return { grant, merchantId: merchant_id };
  };

  /** A Square API answer, as JSON. A refused access token is `unauthorized`. */
  const api = async (http: ProviderFetch, grant: Grant, path: string, body?: Obj): Promise<Obj> => {
    const res = await http(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: headers(`Bearer ${grant.accessToken}`),
      ...(body && { body: JSON.stringify(body) }),
    });
    if (res.status === 401) {
      await res.body?.cancel();
      throw new ProviderError('unauthorized', 'Square refused the access token');
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new ProviderError('http-status', `Square answered ${res.status}`);
    }
    const answer: unknown = await res.json().catch(() => undefined);
    if (!isObj(answer)) throw new ProviderError('malformed', 'Square did not answer a JSON object');
    return answer;
  };

  /** Every page of a POST that pages with `cursor`, each answer's `key` (and `also`) joined. */
  const pages = async (http: ProviderFetch, grant: Grant, path: string, body: Obj, key: string, also?: string) => {
    const out: unknown[] = [];
    const more: unknown[] = [];
    let cursor: unknown;
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = await api(http, grant, path, { ...body, ...(typeof cursor === 'string' && { cursor }) });
      out.push(...(Array.isArray(answer[key]) ? answer[key] : []));
      if (also) more.push(...(Array.isArray(answer[also]) ? answer[also] : []));
      cursor = answer.cursor;
      if (typeof cursor !== 'string' || !cursor) return { out, more };
    }
    throw new FeedError('too-large', `the location's ${key} run past ${MAX_PAGES} pages`);
  };

  return {
    provider: 'square',
    hosts: [host],

    authorizeUrl({ state, codeChallenge }) {
      const url = new URL(`${base}/oauth2/authorize`);
      url.searchParams.set('client_id', client.id);
      url.searchParams.set('scope', SQUARE_SCOPES.join(' '));
      url.searchParams.set('session', 'false');
      url.searchParams.set('state', state);
      url.searchParams.set('code_challenge', codeChallenge);
      return url.href;
    },

    async exchange({ code, codeVerifier }, http) {
      const { grant, merchantId } = await token(http, { grant_type: 'authorization_code', code, code_verifier: codeVerifier });
      const { merchant } = await api(http, grant, '/v2/merchants/me');
      const name = isObj(merchant) && typeof merchant.business_name === 'string' && merchant.business_name ? merchant.business_name : merchantId;
      return { grant, account: name, externalId: merchantId, scopes: [...SQUARE_SCOPES] };
    },

    async refresh(grant, http) {
      if (!grant.refreshToken) throw new ProviderError('invalid_grant', 'the grant has no refresh token');
      const fresh = (await token(http, { grant_type: 'refresh_token', refresh_token: grant.refreshToken })).grant;
      return { ...fresh, refreshToken: fresh.refreshToken ?? grant.refreshToken };
    },

    async revoke(grant, http) {
      const res = await http(`${base}/oauth2/revoke`, {
        method: 'POST',
        headers: headers(`Client ${client.secret}`),
        body: JSON.stringify({ client_id: client.id, access_token: grant.accessToken }),
      });
      await res.body?.cancel();
      if (!res.ok) throw new ProviderError('http-status', `Square's revoke endpoint answered ${res.status}`);
    },

    async resources(grant, http) {
      const { locations } = await api(http, grant, '/v2/locations');
      return (Array.isArray(locations) ? locations : []).flatMap((l) =>
        isObj(l) && typeof l.id === 'string' && l.status === 'ACTIVE' ? [{ id: l.id, name: typeof l.name === 'string' ? l.name : l.id, kind: 'Location' }] : [],
      );
    },

    async fetch(locationId, grant, http) {
      // A location id goes into a path: a dot segment or a slash would leave it.
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(locationId)) throw new ProviderError('malformed', 'the resource is not a Square location id');
      const { location } = await api(http, grant, `/v2/locations/${locationId}`);
      const catalog = await pages(
        http,
        grant,
        '/v2/catalog/search',
        { object_types: ['ITEM'], include_related_objects: true, limit: 1000 },
        'objects',
        'related_objects',
      );
      const counts = await pages(
        http,
        grant,
        '/v2/inventory/counts/batch-retrieve',
        { location_ids: [locationId], states: ['IN_STOCK'], limit: 1000 },
        'counts',
      );
      return squareMenu({ location, objects: catalog.out, related: catalog.more, counts: counts.out });
    },
  };
}
