/**
 * Square (#89): a seller's locations, and one location's menu as a table (`squareMenu` in `@signforge/feeds`) for Menu
 * board's items, prices and sold-out state. Checked against Square's documentation, API version 2026-11-18, on
 * 2026-12-02.
 *
 * OAuth departs from ./oauth.ts, so it is written here (developer.squareup.com/docs/oauth-api):
 * - The code flow, for a confidential client: the token endpoint takes the application secret, and its refresh token is
 *   reusable and never expires (Square's "a server-side app should use the code flow"). Square's PKCE flow cannot be
 *   mixed with it, and its refresh tokens are single-use and last 90 days, so a refresh whose answer is lost would
 *   strand the connection. The foundation's `state` closes login CSRF: only the person who started it, in that org,
 *   can finish it within 10 minutes. It does not bind the code, which the PKCE verifier the foundation makes (not
 *   sent) would have: a stolen unused code is limited by Square's rules alone (it works once, for 5 minutes, only with
 *   the application secret, and comes back only to the registered redirect URL), the residue of the code flow.
 * - Token requests are JSON, `client_id` in the body, and the answer's lifetime is `expires_at` (ISO 8601): 30 days.
 *   Square asks that tokens be renewed every 7 days or less, so the grant runs out, for the refresh, 7 days after it
 *   was issued (`RENEW_MS`).
 * - A refused grant is told by the error's code (`{ errors: [{ category, code }] }`, `REFUSED_GRANT`): only a token
 *   refusal is `invalid_grant`, so a refused client (a wrong application, a disabled one) does not mark connections
 *   for reconnecting. `UNAUTHORIZED` is one too when the API says the access token was revoked (`ACCESS_TOKEN_REVOKED`,
 *   #733): a seller who removed SignForge revoked every token, and a wrong client cannot make the API say so. A
 *   refresh that follows an API refusal has the API's answer; one before any API call (the week is up) asks
 *   `/v2/merchants/me` with the access token alone.
 * - Revocation (`/oauth2/revoke`) authenticates as `Client <application secret>`. By default it ends every token the
 *   seller granted this application, so while another active connection (another org's, too) holds a grant from the
 *   same seller, only this access token is revoked (`revoke_only_access_token`); a disconnect asks once its own
 *   credentials are deleted (#733). Its refresh token is deleted with the
 *   credentials, and the authorization stays listed at Square until the last connection to the seller disconnects.
 * - The redirect URI is the application's registered one.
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
/** How long a grant is used before it is refreshed: Square asks for "every 7 days or less". */
const RENEW_MS = 7 * 86_400_000;
/**
 * The error codes that name a refused token, not the client. `UNAUTHORIZED`, Square's general refusal, is left out: it
 * is also what a request with the wrong application's credentials gets, which must not mark every connection for
 * reconnecting, unless the API says the access token was revoked. What a revoked refresh token gets is not
 * documented; the live sandbox run checks it.
 */
const REFUSED_GRANT = new Set(['ACCESS_TOKEN_EXPIRED', 'ACCESS_TOKEN_REVOKED']);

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

  /**
   * A token answer as a grant to renew within `RENEW_MS` of `now`, and the seller it is for. `revoked`: whether the API
   * says the access token was revoked, asked only when Square answers its general refusal, which then names the grant.
   */
  const token = async (http: ProviderFetch, body: Obj, now: number, revoked?: () => Promise<boolean>) => {
    const res = await http(`${base}/oauth2/token`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ client_id: client.id, client_secret: client.secret, ...body }),
    });
    const answer: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const codes = (isObj(answer) && Array.isArray(answer.errors) ? answer.errors : []).flatMap((e) =>
        isObj(e) && e.category === 'AUTHENTICATION_ERROR' && typeof e.code === 'string' ? [e.code] : [],
      );
      const refused =
        (res.status === 400 || res.status === 401) &&
        (codes.some((c) => REFUSED_GRANT.has(c)) || (codes.includes('UNAUTHORIZED') && revoked !== undefined && (await revoked())));
      if (refused) throw new ProviderError('invalid_grant', 'Square refused the grant');
      throw new ProviderError('http-status', `Square's token endpoint answered ${res.status}`);
    }
    if (!isObj(answer)) throw new ProviderError('malformed', 'the token answer is not a JSON object');
    const { access_token, token_type, expires_at, refresh_token, merchant_id } = answer;
    const expiresAt = typeof expires_at === 'string' ? Date.parse(expires_at) : Number.NaN;
    if (typeof access_token !== 'string' || !access_token || String(token_type).toLowerCase() !== 'bearer' || Number.isNaN(expiresAt))
      throw new ProviderError('malformed', 'the token answer is not a bearer token with an expiry');
    if (typeof merchant_id !== 'string' || !merchant_id) throw new ProviderError('malformed', 'the token answer names no seller');
    const grant: Grant = {
      accessToken: access_token,
      refreshToken: typeof refresh_token === 'string' && refresh_token ? refresh_token : null,
      expiresAt: Math.min(expiresAt, now + RENEW_MS),
    };
    return { grant, merchantId: merchant_id };
  };

  const revoke = async (grant: Grant, http: ProviderFetch, reach: 'token' | 'account') => {
    const res = await http(`${base}/oauth2/revoke`, {
      method: 'POST',
      headers: headers(`Client ${client.secret}`),
      body: JSON.stringify({ client_id: client.id, access_token: grant.accessToken, revoke_only_access_token: reach === 'token' }),
    });
    await res.body?.cancel();
    if (!res.ok) throw new ProviderError('http-status', `Square's revoke endpoint answered ${res.status}`);
  };

  /** A Square API answer, as JSON. A refused access token is `unauthorized`. */
  const api = async (http: ProviderFetch, grant: Grant, path: string, body?: Obj): Promise<Obj> => {
    const res = await http(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: headers(`Bearer ${grant.accessToken}`),
      ...(body && { body: JSON.stringify(body) }),
    });
    if (res.status === 401) {
      const answer: unknown = await res.json().catch(() => undefined);
      const revoked = (isObj(answer) && Array.isArray(answer.errors) ? answer.errors : []).some((e) => isObj(e) && e.code === 'ACCESS_TOKEN_REVOKED');
      throw new ProviderError('unauthorized', 'Square refused the access token', { revoked });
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
    format: 'json-table',

    authorizeUrl({ state }) {
      const url = new URL(`${base}/oauth2/authorize`);
      url.searchParams.set('client_id', client.id);
      url.searchParams.set('scope', SQUARE_SCOPES.join(' '));
      url.searchParams.set('session', 'false');
      url.searchParams.set('state', state);
      return url.href;
    },

    async exchange({ code }, http, now) {
      const { grant, merchantId } = await token(http, { grant_type: 'authorization_code', code }, now);
      let merchant: unknown;
      try {
        ({ merchant } = await api(http, grant, '/v2/merchants/me'));
      } catch (e) {
        // Neither stored nor named: revoke it, its token only, as the seller may have granted other connections the
        // same authorization. A failure there leaves the error that came first.
        await revoke(grant, http, 'token').catch(() => undefined);
        throw e;
      }
      const name = isObj(merchant) && typeof merchant.business_name === 'string' && merchant.business_name ? merchant.business_name : merchantId;
      return { grant, account: name, externalId: merchantId, scopes: [...SQUARE_SCOPES] };
    },

    async refresh(grant, http, now, after) {
      if (!grant.refreshToken) throw new ProviderError('invalid_grant', 'the grant has no refresh token');
      // A refresh before any API call (the week is up) has no answer about the access token yet: ask the API for one,
      // with the access token alone, so a wrong client secret still cannot mark the connection.
      const revoked = async () =>
        after
          ? after.revoked
          : api(http, grant, '/v2/merchants/me').then(
              () => false,
              (e: unknown) => e instanceof ProviderError && e.revoked,
            );
      const fresh = (await token(http, { grant_type: 'refresh_token', refresh_token: grant.refreshToken }, now, revoked)).grant;
      return { ...fresh, refreshToken: fresh.refreshToken ?? grant.refreshToken };
    },

    revoke,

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
      const data = squareMenu({ location, objects: catalog.out, related: catalog.more, counts: counts.out });
      return { data, counts: { rows: data.rows.length } };
    },
  };
}
