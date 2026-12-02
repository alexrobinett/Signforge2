// Connectors (#83): the OAuth round trip through the real routes against a fake provider
// (test/fake-provider.ts), credentials sealed at rest and never shown or audited, refresh,
// revoke on disconnect, and provider data sources polled through their adapter.
import { testScope } from '@signforge/db/testing';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { ProviderError, type ProviderFetch, providerFetch } from '../src/connectors/adapter';
import { oauth2 } from '../src/connectors/oauth';
import { openGrant, sealGrant } from '../src/connectors/vault';
import { REFRESH_MARGIN_MS } from '../src/connectors/grants';
import { pollDataSources } from '../src/data/poller';
import { Client, email, testApp } from './client';
import { fakeProvider } from './fake-provider';

const fake = fakeProvider();
const t = testApp({ connectors: { adapters: [fake.adapter], fetch: fake.fetch } });
const owner = new Client(t);
const stranger = new Client(t);
let orgId: string;

const json = async (res: Response) => {
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return JSON.parse(text);
};

/** Through the provider's consent page and back to the callback; returns the callback's redirect. */
async function connect(who: Client, input: { provider: string; connectionId?: string } = { provider: 'fake' }) {
  const { authorizeUrl } = await json(await who.tool('start_connection', input));
  const back = fake.consent(authorizeUrl);
  const res = await who.get(`${back.pathname}${back.search}`);
  expect(res.status).toBe(303);
  return new URL(res.headers.get('location') ?? '', 'https://api.test');
}

const connectionIdOf = async (who: Client) => (await connect(who)).searchParams.get('connected') ?? '';

/** Everything SignForge stores or shows about this org that a token could leak into. */
async function everythingShown(who: Client, id: string) {
  const org = testScope(env.DB, id);
  return JSON.stringify([
    await json(await who.tool('list_connections', {})),
    await json(await who.tool('list_data_sources', {})),
    await org.auditLog.list({ limit: 500 }),
    await org.connections.list(),
    await org.connections.authorizations.list(),
  ]);
}

/** A new org with one provider source, connected at a fake provider that rotates refresh tokens. */
async function rotatingSource(sourceId: string) {
  const rotating = fakeProvider({ rotateRefreshTokens: true });
  const who = new Client(testApp({ connectors: { adapters: [rotating.adapter], fetch: rotating.fetch } }));
  await who.signIn(email(sourceId));
  const id = (await who.createOrg(`Rotating ${sourceId}`)).id;
  const o = testScope(env.DB, id);
  const { authorizeUrl } = await json(await who.tool('start_connection', { provider: 'fake' }));
  const back = rotating.consent(authorizeUrl);
  const conn = new URL((await who.get(`${back.pathname}${back.search}`)).headers.get('location') ?? '', 'https://x').searchParams.get('connected') ?? '';
  await json(await who.tool('save_data_source', { id: sourceId, name: sourceId, format: 'json', connectionId: conn, resource: 'rooms' }));
  return { rotating, id, o, conn, expiry: (await o.connections.get(conn))?.expiresAt ?? 0 };
}

beforeAll(async () => {
  await owner.signIn(email('connector-owner'));
  orgId = (await owner.createOrg('Connectors')).id;
  await stranger.signIn(email('connector-stranger'));
  await stranger.createOrg('Elsewhere');
});

describe('connecting an account', () => {
  it('sends the person to the provider with a state and an S256 PKCE challenge, and back through the callback', async () => {
    const { authorizeUrl } = await json(await owner.tool('start_connection', { provider: 'fake' }));
    const p = new URL(authorizeUrl).searchParams;
    expect(Object.fromEntries(p)).toMatchObject({
      response_type: 'code',
      client_id: 'signforge-client',
      redirect_uri: 'https://api.test/api/connections/callback',
      scope: 'calendar.read',
      code_challenge_method: 'S256',
    });
    expect(p.get('state')).toMatch(/^[\w-]{43}$/);
    expect(p.get('code_challenge')).toMatch(/^[\w-]{43}$/);

    const back = fake.consent(authorizeUrl);
    const res = await owner.get(`${back.pathname}${back.search}`);
    expect(res.status).toBe(303);
    const location = new URL(res.headers.get('location') ?? '', 'https://api.test');
    expect(location.pathname).toBe('/integrations');
    const id = location.searchParams.get('connected') ?? '';
    // The fake provider checked the verifier against the challenge before it granted.
    expect(fake.requests.some((r) => r.grantType === 'authorization_code')).toBe(true);

    const { connections } = await json(await owner.tool('list_connections', {}));
    expect(connections).toEqual([
      expect.objectContaining({
        id,
        provider: 'fake',
        account: 'facilities@example.test',
        scopes: ['calendar.read'],
        status: 'active',
        expiresAt: expect.any(Number),
      }),
    ]);
  });

  it('seals the tokens, bound to the org and connection, and never shows or audits one', async () => {
    const id = await connectionIdOf(owner);
    const row = await testScope(env.DB, orgId).connections.get(id);
    const grant = await openGrant(env, { orgId, id }, row?.credentialsSealed ?? '');
    expect(grant).toMatchObject({ accessToken: expect.stringMatching(/^fake-access-/), refreshToken: expect.stringMatching(/^fake-refresh-/) });
    expect(await openGrant(env, { orgId, id: 'con_other' }, row?.credentialsSealed ?? '')).toBeUndefined();
    expect(await openGrant(env, { orgId: 'org-other', id }, row?.credentialsSealed ?? '')).toBeUndefined();

    const shown = await everythingShown(owner, orgId);
    expect(shown).toContain('finish_connection');
    for (const token of fake.issuedTokens()) expect(shown, 'a token leaked').not.toContain(token);
  });

  it('refuses a replayed callback', async () => {
    const { authorizeUrl } = await json(await owner.tool('start_connection', { provider: 'fake' }));
    const back = fake.consent(authorizeUrl);
    const first = await owner.get(`${back.pathname}${back.search}`);
    expect(new URL(first.headers.get('location') ?? '', 'https://x').searchParams.get('connected')).toMatch(/^con_/);
    const replay = await owner.get(`${back.pathname}${back.search}`);
    expect(new URL(replay.headers.get('location') ?? '', 'https://x').searchParams.get('connectionError')).toBe('not_found');
  });

  it('sends a signed-out browser to the Integrations page, carrying neither code nor state, and uses nothing up', async () => {
    const { authorizeUrl } = await json(await owner.tool('start_connection', { provider: 'fake' }));
    const back = fake.consent(authorizeUrl);
    const res = await new Client(t).get(`${back.pathname}${back.search}`);
    expect(res.status).toBe(303);
    const to = new URL(res.headers.get('location') ?? '', 'https://x');
    expect(to.pathname + to.search).toBe('/integrations?connectionError=signed_out');
    // The member who started it can still finish it.
    const mine = await owner.get(`${back.pathname}${back.search}`);
    expect(new URL(mine.headers.get('location') ?? '', 'https://x').searchParams.get('connected')).toMatch(/^con_/);
  });

  it("refuses a callback for another org's authorization, which its member can still finish", async () => {
    const { authorizeUrl } = await json(await owner.tool('start_connection', { provider: 'fake' }));
    const back = fake.consent(authorizeUrl);
    const before = (await testScope(env.DB, orgId).connections.list()).length;
    const wrong = await stranger.get(`${back.pathname}${back.search}`);
    expect(new URL(wrong.headers.get('location') ?? '', 'https://x').searchParams.get('connectionError')).toBe('not_found');
    const right = await owner.get(`${back.pathname}${back.search}`);
    expect(new URL(right.headers.get('location') ?? '', 'https://x').searchParams.get('connected')).toMatch(/^con_/);
    expect((await testScope(env.DB, orgId).connections.list()).length).toBe(before + 1);
  });

  it('refuses a code issued for another PKCE challenge (an attacker swapping in their own code)', async () => {
    const { authorizeUrl } = await json(await owner.tool('start_connection', { provider: 'fake' }));
    const back = fake.consent(authorizeUrl, { challenge: 'a-challenge-from-another-authorization' });
    const res = await owner.get(`${back.pathname}${back.search}`);
    expect(new URL(res.headers.get('location') ?? '', 'https://x').searchParams.get('connectionError')).toBe('invalid_input');
  });

  /**
   * Two callbacks for one state at once (a browser sending the navigation twice): the provider
   * grants its single-use code to one and refuses the other. `hold` decides which commits first.
   */
  async function doubledCallback(hold: 'second-exchange' | 'account-lookup') {
    const provider = fakeProvider();
    let gate: Promise<unknown> = Promise.resolve();
    let exchanges = 0;
    const held: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      const isExchange = new URLSearchParams(await req.clone().text()).get('grant_type') === 'authorization_code';
      // Wait for the other callback to be answered.
      if ((hold === 'second-exchange' && isExchange && ++exchanges === 2) || (hold === 'account-lookup' && url.pathname === '/v1/me')) await gate;
      return provider.fetch(req);
    };
    const who = new Client(testApp({ connectors: { adapters: [provider.adapter], fetch: held } }));
    await who.signIn(email(`doubled-${hold}`));
    const id = (await who.createOrg(`Doubled ${hold}`)).id;
    const { authorizeUrl } = await json(await who.tool('start_connection', { provider: 'fake' }));
    const back = provider.consent(authorizeUrl);
    const callbacks = [who.get(`${back.pathname}${back.search}`), who.get(`${back.pathname}${back.search}`)];
    gate = Promise.race(callbacks);
    const answers = await Promise.all(callbacks);
    const outcomes = answers.map((r) => {
      expect(r.status).toBe(303);
      return Object.fromEntries(new URL(r.headers.get('location') ?? '', 'https://x').searchParams);
    });
    return { provider, outcomes, connections: await testScope(env.DB, id).connections.list() };
  }

  it('answers a doubled callback cleanly when the granted one commits first: one connection, one refusal', async () => {
    const { outcomes, connections } = await doubledCallback('second-exchange');
    expect(connections).toHaveLength(1);
    expect(outcomes).toEqual(expect.arrayContaining([{ connected: connections[0]?.id }, { connectionError: 'not_found' }]));
  });

  it('revokes the grant of a doubled callback that lost to its refused twin', async () => {
    const { provider, outcomes, connections } = await doubledCallback('account-lookup');
    expect(connections).toEqual([]);
    expect(outcomes).toEqual(expect.arrayContaining([{ connectionError: 'invalid_input' }, { connectionError: 'not_found' }]));
    // The provider issued a grant for the lost one; it must not stay live.
    expect(provider.issuedTokens().length).toBeGreaterThan(0);
    expect(provider.liveRefreshTokens()).toEqual([]);
  });

  it('says so when the person refused at the provider', async () => {
    const res = await owner.get('/api/connections/callback?error=access_denied&state=whatever');
    expect(new URL(res.headers.get('location') ?? '', 'https://x').searchParams.get('connectionError')).toBe('denied');
  });

  it('revokes the grant at the provider on disconnect, and deletes the credentials', async () => {
    const id = await connectionIdOf(owner);
    const row = await testScope(env.DB, orgId).connections.get(id);
    const grant = await openGrant(env, { orgId, id }, row?.credentialsSealed ?? '');
    expect(fake.liveRefreshTokens()).toContain(grant?.refreshToken);
    expect(await json(await owner.tool('disconnect', { connectionId: id }))).toEqual({ deleted: true, dataSourceIds: [] });
    expect(fake.liveRefreshTokens()).not.toContain(grant?.refreshToken);
    expect(await testScope(env.DB, orgId).connections.get(id)).toBeUndefined();
  });
});

describe('provider requests', () => {
  const hosts = { hosts: ['api.provider.test'] };
  const reached: string[] = [];
  const base: typeof fetch = async (input) => {
    reached.push(new Request(input).url);
    return new Response(null, { status: 302, headers: { location: 'https://elsewhere.test/' } });
  };

  it("go only to the adapter's hosts, over https on the default port, and follow no redirect", async () => {
    const http = providerFetch(hosts, base);
    for (const url of ['https://elsewhere.test/x', 'http://api.provider.test/x', 'https://api.provider.test:8443/x', 'https://u:p@api.provider.test/x'])
      await expect(http(url), url).rejects.toMatchObject({ code: 'host-not-allowed' });
    expect(reached).toEqual([]);
    await expect(http('https://api.provider.test/x')).rejects.toBeInstanceOf(ProviderError);
    await expect(http('https://api.provider.test/x')).rejects.toMatchObject({ code: 'redirect' });
    expect(reached).toEqual(['https://api.provider.test/x', 'https://api.provider.test/x']);
  });
});

describe('a token answer', () => {
  const client = oauth2({
    authorizeEndpoint: 'https://a.test/authorize',
    tokenEndpoint: 'https://a.test/token',
    clientId: 'c',
    clientSecret: 's',
    scopes: ['read'],
  });
  const answering =
    (body: unknown): ProviderFetch =>
    async () =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const exchange = (body: unknown) => client.exchange({ code: 'c', codeVerifier: 'v', redirectUri: 'https://api.test/cb' }, answering(body), 1_000);

  it('takes expires_in as a number or a numeric string, and refuses anything else', async () => {
    const base = { access_token: 'a', token_type: 'Bearer' };
    expect((await exchange({ ...base, expires_in: 3600 })).grant.expiresAt).toBe(1_000 + 3_600_000);
    expect((await exchange({ ...base, expires_in: '3600' })).grant.expiresAt).toBe(1_000 + 3_600_000);
    expect((await exchange(base)).grant.expiresAt).toBeNull();
    for (const expires_in of ['soon', '', -5, '1e3'])
      await expect(exchange({ ...base, expires_in }), String(expires_in)).rejects.toMatchObject({ code: 'malformed' });
  });
});

describe('a provider data source', () => {
  let connectionId: string;
  let expiresAt: number;
  const org = () => testScope(env.DB, orgId);
  const poll = (now: number, f = fake) => pollDataSources(env, { now, connectors: { adapters: [f.adapter], fetch: f.fetch } });
  const due = (id: string) => org().dataSources.update(id, { nextPollAt: 0 });
  const tokenRequests = () => fake.requests.filter((r) => r.grantType === 'refresh_token').length;

  beforeAll(async () => {
    connectionId = await connectionIdOf(owner);
    expiresAt = (await org().connections.get(connectionId))?.expiresAt ?? 0;
    for (const id of ['rooms-a', 'rooms-b'])
      await json(await owner.tool('save_data_source', { id, name: id, format: 'json', connectionId, resource: 'rooms' }));
  });

  it('polls through its adapter into a snapshot', async () => {
    await poll(expiresAt - 30 * 60_000);
    expect(JSON.parse((await org().dataSources.snapshot('rooms-a'))?.dataJson ?? 'null')).toEqual({ events: [{ title: 'Standup' }] });
    expect(await org().dataSources.get('rooms-a')).toMatchObject({ failures: 0, lastError: null });
    expect(tokenRequests()).toBe(0);
  });

  it('refreshes a grant about to run out, once for the sources that share it, and stores it sealed', async () => {
    const before = (await org().connections.get(connectionId))?.credentialsSealed;
    fake.resources.set('rooms', { events: [{ title: 'Review' }] });
    await due('rooms-a');
    await due('rooms-b');
    await poll(expiresAt - REFRESH_MARGIN_MS + 1000);
    expect(tokenRequests()).toBe(1);
    const row = await org().connections.get(connectionId);
    expect(row?.credentialsSealed).not.toBe(before);
    expect(row?.expiresAt).toBeGreaterThan(expiresAt);
    for (const id of ['rooms-a', 'rooms-b'])
      expect(JSON.parse((await org().dataSources.snapshot(id))?.dataJson ?? 'null')).toEqual({ events: [{ title: 'Review' }] });
    for (const token of fake.issuedTokens()) expect(await everythingShown(owner, orgId)).not.toContain(token);
    expiresAt = row?.expiresAt ?? 0;
  });

  it('refreshes once when the provider refuses an access token early, and carries on', async () => {
    const refreshes = tokenRequests();
    fake.expireAccessTokens();
    await due('rooms-a');
    await poll(expiresAt - 30 * 60_000);
    expect(tokenRequests()).toBe(refreshes + 1);
    expect(await org().dataSources.get('rooms-a')).toMatchObject({ failures: 0, lastError: null });
  });

  it('marks the connection needs_reconnect when the grant is revoked, and stops asking the provider', async () => {
    fake.revokeAll();
    await due('rooms-a');
    await due('rooms-b');
    await poll(expiresAt + 60_000);
    expect(await org().connections.get(connectionId)).toMatchObject({ status: 'needs_reconnect', lastError: 'invalid_grant' });
    for (const id of ['rooms-a', 'rooms-b']) expect(await org().dataSources.get(id)).toMatchObject({ failures: 1, lastError: 'needs-reconnect' });
    // The last good snapshot stays.
    expect(JSON.parse((await org().dataSources.snapshot('rooms-a'))?.dataJson ?? 'null')).toEqual({ events: [{ title: 'Review' }] });

    const asked = fake.requests.length;
    await due('rooms-a');
    await poll(expiresAt + 10 * 60_000);
    expect(fake.requests.length).toBe(asked);
    expect(await org().dataSources.get('rooms-a')).toMatchObject({ failures: 2, lastError: 'needs-reconnect' });
  });

  it('reads again once reconnected in place: its sources are polled at once, their backoff gone', async () => {
    // Backed off by the failed polls: not due even at the last one's time.
    for (const id of ['rooms-a', 'rooms-b']) expect((await org().dataSources.get(id))?.nextPollAt).toBeGreaterThan(expiresAt + 10 * 60_000);
    const back = await connect(owner, { provider: 'fake', connectionId });
    expect(back.searchParams.get('connected')).toBe(connectionId);
    expect(await org().connections.get(connectionId)).toMatchObject({ status: 'active', lastError: null });
    for (const id of ['rooms-a', 'rooms-b']) expect(await org().dataSources.get(id)).toMatchObject({ nextPollAt: 0, failures: 0, lastError: null });
    fake.resources.set('rooms', { events: [{ title: 'Retro' }] });
    await poll(expiresAt + 11 * 60_000);
    for (const id of ['rooms-a', 'rooms-b']) {
      expect(await org().dataSources.get(id)).toMatchObject({ failures: 0, lastError: null });
      expect(JSON.parse((await org().dataSources.snapshot(id))?.dataJson ?? 'null')).toEqual({ events: [{ title: 'Retro' }] });
    }
  });

  it('uses the grant another run refreshed when a rotating provider refuses the old refresh token', async () => {
    const { rotating, id, o, conn, expiry } = await rotatingSource('rot');

    // Only this source is due.
    for (const other of ['rooms-a', 'rooms-b']) await org().dataSources.update(other, { nextPollAt: Number.MAX_SAFE_INTEGER });
    const row = await o.connections.get(conn);
    const held = await openGrant(env, { orgId: id, id: conn }, row?.credentialsSealed ?? '');
    if (!held?.refreshToken || !row?.credentialsSealed) throw new Error('no grant to race with');
    const stored = row.credentialsSealed;

    // While this run's refresh is on its way, another run refreshes and stores its grant, rotating the refresh token out.
    let raced = false;
    const racing: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      if (!raced && new URLSearchParams(await req.clone().text()).get('refresh_token') === held.refreshToken) {
        raced = true;
        const fresh = await rotating.adapter.refresh(held, providerFetch(rotating.adapter, rotating.fetch), Date.now());
        await o.connections.saveGrant(conn, stored, { credentialsSealed: await sealGrant(env, { orgId: id, id: conn }, fresh), expiresAt: fresh.expiresAt });
      }
      return rotating.fetch(req);
    };
    await pollDataSources(env, { now: expiry + 60_000, connectors: { adapters: [rotating.adapter], fetch: racing } });
    expect(raced).toBe(true);
    expect(await o.connections.get(conn)).toMatchObject({ status: 'active', lastError: null });
    expect(await o.dataSources.get('rot')).toMatchObject({ failures: 0, lastError: null });
  });

  it('stores the second refresh of a run over the first, keeping the rotated refresh token', async () => {
    const { rotating, id, o, conn, expiry } = await rotatingSource('twice');
    for (const other of ['rooms-a', 'rooms-b']) await org().dataSources.update(other, { nextPollAt: Number.MAX_SAFE_INTEGER });

    // The access token the first refresh brings is refused at once: the run refreshes a second time.
    let refreshes = 0;
    const refusingOnce: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const isRefresh = new URLSearchParams(await req.clone().text()).get('grant_type') === 'refresh_token';
      const res = await rotating.fetch(req);
      if (isRefresh && ++refreshes === 1) rotating.expireAccessTokens();
      return res;
    };
    await pollDataSources(env, { now: expiry - REFRESH_MARGIN_MS + 1000, connectors: { adapters: [rotating.adapter], fetch: refusingOnce } });
    expect(refreshes).toBe(2);
    expect(await o.dataSources.get('twice')).toMatchObject({ failures: 0, lastError: null });
    const row = await o.connections.get(conn);
    const stored = await openGrant(env, { orgId: id, id: conn }, row?.credentialsSealed ?? '');
    expect(rotating.liveRefreshTokens()).toContain(stored?.refreshToken);
  });

  it("fails a source made in another format than its provider's, without asking the provider", async () => {
    const other = fakeProvider();
    const who = new Client(testApp({ connectors: { adapters: [other.adapter], fetch: other.fetch } }));
    await who.signIn(email('wrong-format'));
    const id = (await who.createOrg('Wrong format')).id;
    const { authorizeUrl } = await json(await who.tool('start_connection', { provider: 'fake' }));
    const back = other.consent(authorizeUrl);
    const conn = new URL((await who.get(`${back.pathname}${back.search}`)).headers.get('location') ?? '', 'https://x').searchParams.get('connected') ?? '';
    // The fake provider gives json, and the save refuses ical for it; a row made otherwise (a deployment without
    // connectors) has its spots read a CalendarFeed from it.
    expect((await who.tool('save_data_source', { id: 'cal', name: 'cal', format: 'ical', connectionId: conn, resource: 'agenda' })).status).toBe(400);
    await json(await who.tool('save_data_source', { id: 'cal', name: 'cal', format: 'json', connectionId: conn, resource: 'agenda' }));
    await env.DB.prepare("UPDATE data_sources SET format = 'ical' WHERE org_id = ? AND id = 'cal'").bind(id).run();
    other.resources.set('agenda', { events: [] });
    // Last in the file: a poll claims every org's due sources, and this one's provider is another fake.
    await poll(expiresAt - 30 * 60_000, other);
    expect(await testScope(env.DB, id).dataSources.get('cal')).toMatchObject({ failures: 1, lastError: 'wrong-format' });
    expect(await testScope(env.DB, id).dataSources.snapshot('cal')).toBeFalsy();
    expect(other.requests.filter((r) => r.url.includes('agenda'))).toEqual([]);
  });
});
