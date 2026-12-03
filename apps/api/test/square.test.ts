// Square (#89) against a fake Square (test/fake-square.ts): connecting a seller through the real routes with the code flow,
// picking a location, a published Menu board reading the location's bakery items with their prices and sold-out
// state, a signed webhook polling it at once and nudging the screen, and every unsigned, replayed or stale webhook
// acting on nothing. The clock is a parameter.
import { MANIFEST_SCHEMA, type Spot, type SyncResponse, templateKey, type TemplateManifest } from '@signforge/contract';
import { seedOrg, type SeededOrg, testScope } from '@signforge/db/testing';
import { resolveSpotData } from '@signforge/player-core';
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import menuBoard from '@signforge/template-menu-board/template.json';
import { ProviderError, providerFetch } from '../src/connectors/adapter';
import { REFRESH_MARGIN_MS } from '../src/connectors/grants';
import { squareAdapter } from '../src/connectors/square';
import { squareWebhook } from '../src/connectors/square-webhook';
import { openGrant, sealGrant } from '../src/connectors/vault';
import { feedUrlSealer } from '../src/data/cipher';
import { pollDataSources, pollNow } from '../src/data/poller';
import type { PublishNotice } from '../src/device/screens';
import { manifestKey } from '../src/r2';
import { mintCredential } from '../src/device/credential';
import { Client, email, testApp } from './client';
import { fakeSquare, MERCHANT, SQUARE_CLIENT, signedEvent } from './fake-square';
import { syncAs, syncBody } from './sync-client';

const NOW = Date.UTC(2026, 11, 2, 12);
let clock = NOW;
const square = fakeSquare({ now: () => clock });
const adapter = squareAdapter(SQUARE_CLIENT);
const connectors = { adapters: [adapter], fetch: square.fetch };
const CALLBACK = 'https://api.test/api/connections/callback';
const HOOK_URL = 'https://api.test/v1/webhooks/square';
const KEY = 'square-signature-key';

const json = async (res: Response) => {
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return JSON.parse(text);
};

describe('connecting a Square seller (#89)', () => {
  const owner = new Client(testApp({ connectors }));
  let orgId: string;
  let connectionId: string;

  beforeAll(async () => {
    await owner.signIn(email('square-owner'));
    orgId = (await owner.createOrg('Corner Café')).id;
  });

  it("asks Square's code flow for read-only catalog, inventory and profile access, and names the seller's business", async () => {
    const { authorizeUrl } = await json(await owner.tool('start_connection', { provider: 'square' }));
    const u = new URL(authorizeUrl);
    expect(u.origin + u.pathname).toBe('https://connect.squareupsandbox.com/oauth2/authorize');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: SQUARE_CLIENT.id,
      scope: 'ITEMS_READ INVENTORY_READ MERCHANT_PROFILE_READ',
      session: 'false',
      state: expect.stringMatching(/^[\w-]{43}$/),
    });
    const back = square.consent(authorizeUrl, CALLBACK);
    const res = await owner.get(`${back.pathname}${back.search}`);
    expect(res.status).toBe(303);
    connectionId = new URL(res.headers.get('location') ?? '', 'https://x').searchParams.get('connected') ?? '';
    const { connections } = await json(await owner.tool('list_connections', {}));
    expect(connections).toEqual([
      expect.objectContaining({
        id: connectionId,
        provider: 'square',
        account: 'Corner Café',
        scopes: ['ITEMS_READ', 'INVENTORY_READ', 'MERCHANT_PROFILE_READ'],
      }),
    ]);
    expect(await testScope(env.DB, orgId).connections.get(connectionId)).toMatchObject({ externalId: MERCHANT, status: 'active' });
  });

  it("lists the seller's open locations to pick from, and never shows or audits a token", async () => {
    expect(await json(await owner.tool('find_connection_resources', { connectionId }))).toEqual({
      resources: [{ id: 'L1MAIN', name: 'Main St', kind: 'Location' }],
    });
    await json(await owner.tool('save_data_source', { id: 'main-st', name: 'Main St menu', format: 'json-table', connectionId, resource: 'L1MAIN' }));
    const org = testScope(env.DB, orgId);
    const shown = JSON.stringify([
      await json(await owner.tool('list_connections', {})),
      await json(await owner.tool('list_data_sources', {})),
      await org.auditLog.list({ limit: 500 }),
      await org.connections.list(),
    ]);
    for (const t of square.issuedTokens()) expect(shown).not.toContain(t);
  });

  it("revokes the seller's whole authorization at Square on disconnect, when no other connection holds a grant from it", async () => {
    await json(await owner.tool('delete', { type: 'data_source', id: 'main-st' }));
    expect(square.liveTokens()).toBeGreaterThan(0);
    expect(await json(await owner.tool('disconnect', { connectionId }))).toEqual({ deleted: true, dataSourceIds: [] });
    expect(square.liveTokens()).toBe(0);
    expect(square.requests.at(-1)).toEqual({ path: '/oauth2/revoke', onlyToken: false });
  });

  it('revokes, its token only, a grant whose seller could not be read, as no connection stores it', async () => {
    const back = square.consent(adapter.authorizeUrl({ state: 's', codeChallenge: 'unused', redirectUri: CALLBACK }), CALLBACK);
    square.fail('/v2/merchants/me');
    const exchanged = adapter.exchange(
      { code: back.searchParams.get('code') ?? '', codeVerifier: 'unused', redirectUri: CALLBACK },
      providerFetch(adapter, square.fetch),
      clock,
    );
    await expect(exchanged).rejects.toMatchObject({ code: 'http-status' });
    square.heal('/v2/merchants/me');
    expect(square.requests.at(-1)).toEqual({ path: '/oauth2/revoke', onlyToken: true });
    const issued = square.issuedTokens().filter((t) => t.startsWith('sq-access-'));
    expect(square.takes(issued.at(-1) ?? '')).toBe(false);
  });

  it('revokes, its token only, the grant of a doubled callback that lost to its refused twin', async () => {
    let answered: Promise<unknown> = Promise.resolve();
    const held: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      // The granted callback looks the seller up only once its refused twin has been answered and committed.
      if (new URL(req.url).pathname === '/v2/merchants/me') await answered;
      return square.fetch(req);
    };
    const who = new Client(testApp({ connectors: { adapters: [adapter], fetch: held } }));
    await who.signIn(email('square-doubled'));
    const id = (await who.createOrg('Doubled café')).id;
    const { authorizeUrl } = await json(await who.tool('start_connection', { provider: 'square' }));
    const back = square.consent(authorizeUrl, CALLBACK);
    const callbacks = [who.get(`${back.pathname}${back.search}`), who.get(`${back.pathname}${back.search}`)];
    answered = Promise.race(callbacks);
    await Promise.all(callbacks);
    expect(await testScope(env.DB, id).connections.list()).toEqual([]);
    expect(square.requests.at(-1)).toEqual({ path: '/oauth2/revoke', onlyToken: true });
  });
});

describe("a Menu board fed by a Square location, kept fresh by Square's webhooks (#89)", () => {
  const manifest: TemplateManifest = JSON.parse(JSON.stringify(menuBoard));
  const key = templateKey(manifest);
  const SRC = 'main-st';
  const table = { columns: { name: 'Name', price: 'Price', soldOut: 'Sold out' }, filter: { column: 'Category', equals: 'Bakery' } };
  const sent: MessageSendRequest<PublishNotice>[] = [];
  const pollEnv = { ...env, PUBLISH_NOTICES: { sendBatch: async (m: MessageSendRequest<PublishNotice>[]) => void sent.push(...m) } } as unknown as Env;
  let o: SeededOrg;
  let connection: string;
  let credential: string;
  let spot: Extract<Spot, { kind: 'template' }>;

  /** A webhook through the handler, with its polls run (as `waitUntil` would) before it returns. */
  const hook = async (req: Request, at = clock) => {
    const after: Promise<unknown>[] = [];
    const res = await squareWebhook({ DB: env.DB, SQUARE_WEBHOOK_SIGNATURE_KEY: KEY }, req, {
      now: at,
      later: (work) => after.push(work),
      poll: (orgId, connectionId) => pollNow(pollEnv, orgId, connectionId, { now: at, connectors }),
    });
    await Promise.all(after);
    return { status: res.status, body: await res.json() };
  };
  const event = (type: string, createdAt: number, merchant = MERCHANT) => ({
    merchant_id: merchant,
    type,
    event_id: crypto.randomUUID(),
    created_at: new Date(createdAt).toISOString(),
    data: { type: 'catalog_version', id: '', object: { catalog_version: { updated_at: new Date(createdAt).toISOString() } } },
  });
  /** What the screen shows: its next sync's snapshot through the published spot. */
  const board = async () => {
    const { snapshots }: SyncResponse = await syncAs(credential, syncBody());
    return resolveSpotData(spot, manifest.fields, new Map(snapshots.map((s) => [s.id, s])), clock, true, 'en-US').data.items;
  };

  beforeAll(async () => {
    o = await seedOrg(env.DB, 'square-org');
    await o.scope.dataSources.update(o.dataSource, { nextPollAt: Number.MAX_SAFE_INTEGER });
    // A seller who approved SignForge: the code exchanged, as the callback does.
    const back = square.consent(adapter.authorizeUrl({ state: 's', codeChallenge: 'unused', redirectUri: CALLBACK }), CALLBACK);
    const { grant, externalId } = await adapter.exchange(
      { code: back.searchParams.get('code') ?? '', codeVerifier: 'unused', redirectUri: CALLBACK },
      providerFetch(adapter, square.fetch),
      NOW,
    );
    const row = await o.scope.connections.insert({
      provider: 'square',
      nickname: 'Square 1',
      account: 'Corner Café',
      scopesJson: '[]',
      status: 'active',
      createdBy: 'u',
      externalId,
    });
    connection = row.id;
    await o.scope.connections.update(row.id, { credentialsSealed: await sealGrant(env, { orgId: o.orgId, id: row.id }, grant), expiresAt: grant.expiresAt });
    await o.scope.dataSources.insert({
      id: SRC,
      name: 'Main St menu',
      format: 'json-table',
      connectionId: connection,
      urlEncrypted: await feedUrlSealer(env).seal({ orgId: o.orgId, id: SRC }, 'L1MAIN'),
      refreshS: 300,
      nextPollAt: 0,
    });
    const { credential: c, secretHash } = await mintCredential(o.screen);
    await o.scope.screens.credentials.insert({ screenId: o.screen, secretHash });
    credential = c;
    const binding = { source: SRC, path: 'rows', table };
    const version = await o.scope.templates.versions.insert({
      templateId: o.template,
      version: manifest.version,
      manifestJson: JSON.stringify(manifest),
      bundleSha256: 'e'.repeat(64),
      status: 'approved',
    });
    const fallback = { title: 'Bakery', soldOut: 'mark', items: [{ name: 'Ask at the counter', price: '-' }] };
    const published = await o.scope.spots.update(o.templateSpot, {
      templateVersionId: version.id,
      dataJson: JSON.stringify(fallback),
      bindingsJson: JSON.stringify({ items: binding }),
    });
    await o.scope.commit(o.scope.spots.stage.publish(published!).writes);
    spot = { id: 'menu', name: 'Menu', kind: 'template', template: key, durationMs: 12_000, data: fallback, assets: {}, bindings: { items: binding } };
    const m = {
      id: 'm-square',
      schema: MANIFEST_SCHEMA,
      files: {},
      templates: { [key]: { manifest, html: 'e'.repeat(64) } },
      dataSources: { [SRC]: { id: SRC, refreshS: 300 } },
      spots: { menu: spot },
      screen: { id: o.screen, name: 'Counter', timezone: 'UTC', locale: 'en-US', orientation: 'landscape' },
    };
    await env.BLOBS.put(manifestKey(o.orgId, o.screen, m.id), JSON.stringify(m));
    await o.scope.screens.setDesiredManifest(o.screen, m.id);
  });

  it("shows the location's bakery items with its prices, read with Square-Version 2026-11-18, every catalog page", async () => {
    const searches = () => square.requests.filter((r) => r.path === '/v2/catalog/search').length;
    const before = searches();
    await pollDataSources(pollEnv, { now: clock, connectors });
    expect(await o.scope.dataSources.get(SRC)).toMatchObject({ failures: 0, lastError: null });
    expect(await board()).toEqual([
      expect.objectContaining({ name: 'Croissant', price: '$3.25', soldOut: false }),
      expect.objectContaining({ name: 'Scone', price: '$3.50', soldOut: false }),
    ]);
    // Three items, one a page.
    expect(searches() - before).toBe(3);
    // The cron's poll nudges no one: screens take it on their next sync.
    expect(sent).toEqual([]);
  });

  it('marks an item Square marked sold out, through its webhook at once, and nudges the screen', async () => {
    clock += 60_000;
    square.soldOut('CROISSANT-R', 'L1MAIN');
    const sold = event('catalog.version.updated', clock - 2_000);
    expect(await hook(await signedEvent(HOOK_URL, KEY, sold))).toEqual({ status: 200, body: { polled: 1 } });
    expect(await board()).toEqual([expect.objectContaining({ name: 'Croissant', soldOut: true }), expect.objectContaining({ name: 'Scone', soldOut: false })]);
    expect(sent).toEqual([{ body: { screens: [{ screenId: o.screen, manifestId: 'm-square' }], source: { orgId: o.orgId, id: SRC } } }]);

    // Square sends an event again at times: the same one, or an older one after it, reads nothing.
    const asked = square.requests.length;
    expect(await hook(await signedEvent(HOOK_URL, KEY, sold))).toEqual({ status: 200, body: { ignored: 'replayed or unknown' } });
    expect(await hook(await signedEvent(HOOK_URL, KEY, event('inventory.count.updated', clock - 3_000)))).toMatchObject({
      body: { ignored: 'replayed or unknown' },
    });
    expect(square.requests.length).toBe(asked);
    expect(sent).toHaveLength(1);
  });

  it('marks an item that tracks its stock sold out when the till runs out, through the inventory webhook', async () => {
    clock += 60_000;
    square.setCount('SCONE-R', 0);
    expect(await hook(await signedEvent(HOOK_URL, KEY, event('inventory.count.updated', clock - 1_000)))).toEqual({ status: 200, body: { polled: 1 } });
    expect(await board()).toEqual([expect.objectContaining({ name: 'Croissant', soldOut: true }), expect.objectContaining({ name: 'Scone', soldOut: true })]);
  });

  it('acts on nothing for an unsigned, wrongly signed, stale, unknown or other webhook', async () => {
    clock += 60_000;
    const asked = square.requests.length;
    const nudges = sent.length;
    const fresh = event('catalog.version.updated', clock);
    const cases: [Request, number, unknown][] = [
      [await signedEvent(HOOK_URL, KEY, fresh, null), 401, { error: expect.any(String) }],
      [await signedEvent(HOOK_URL, KEY, fresh, 'AAAA'), 401, { error: expect.any(String) }],
      [await signedEvent(HOOK_URL, 'another-key', fresh), 401, { error: expect.any(String) }],
      // Signed for another notification URL: the URL is part of what is signed.
      [await signedEvent('https://elsewhere.test/hook', KEY, fresh).then((r) => new Request(HOOK_URL, r)), 401, { error: expect.any(String) }],
      [await signedEvent(HOOK_URL, KEY, event('catalog.version.updated', clock - 5 * 60_000 - 1)), 200, { ignored: 'stale' }],
      [await signedEvent(HOOK_URL, KEY, event('catalog.version.updated', clock + 5 * 60_000 + 1)), 200, { ignored: 'stale' }],
      [await signedEvent(HOOK_URL, KEY, event('catalog.version.updated', clock, 'SOMEONE-ELSE')), 200, { ignored: 'replayed or unknown' }],
      [await signedEvent(HOOK_URL, KEY, event('payment.created', clock)), 200, { ignored: 'type' }],
    ];
    for (const [req, status, body] of cases) expect(await hook(req)).toEqual({ status, body });
    expect(square.requests.length).toBe(asked);
    expect(sent.length).toBe(nudges);
  });

  it('reads a burst of webhooks once, and polls what came within the gap once it ends', async () => {
    clock += 60_000;
    const searches = () => square.requests.filter((r) => r.path === '/v2/catalog/search').length;
    const before = searches();
    expect(await hook(await signedEvent(HOOK_URL, KEY, event('inventory.count.updated', clock - 1_000)))).toEqual({ status: 200, body: { polled: 1 } });
    expect(searches() - before).toBe(3);
    clock += 10_000;
    square.setCount('SCONE-R', 4);
    // Within the gap: the source is made due, and polled by no one now.
    expect(await hook(await signedEvent(HOOK_URL, KEY, event('inventory.count.updated', clock - 1_000)))).toEqual({ status: 200, body: { polled: 0 } });
    expect(searches() - before).toBe(3);
    expect(await board()).toEqual([expect.objectContaining({ name: 'Croissant' }), expect.objectContaining({ name: 'Scone', soldOut: true })]);
    // Due, so the cron's run once the gap ends reads the change.
    expect((await o.scope.dataSources.get(SRC))?.nextPollAt).toBeLessThanOrEqual(clock);
    await pollDataSources(pollEnv, { now: clock + 10_000, connectors });
    expect(searches() - before).toBe(3);
    clock += 30_000;
    await pollDataSources(pollEnv, { now: clock, connectors });
    expect(await board()).toEqual([expect.objectContaining({ name: 'Croissant' }), expect.objectContaining({ name: 'Scone', soldOut: false })]);
  });

  it("leaves due a source that a webhook made due while the cron's poll of it was reading Square", async () => {
    clock += 60_000;
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let reading = () => {};
    const searching = new Promise<void>((r) => {
      reading = r;
    });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (new URL(new Request(input).url).pathname === '/v2/catalog/search') {
        reading();
        await held;
      }
      return square.fetch(input, init);
    };
    // Due for the cron's five-minute poll.
    await o.scope.dataSources.update(SRC, { nextPollAt: clock });
    const cron = pollDataSources(pollEnv, { now: clock, connectors: { adapters: [adapter], fetch } });
    await searching;
    expect(await hook(await signedEvent(HOOK_URL, KEY, event('inventory.count.updated', clock)), clock + 1_000)).toEqual({
      status: 200,
      body: { polled: 0 },
    });
    release();
    await cron;
    // The event came after the poll began reading, so the poll's save keeps the source due, not five minutes away, and
    // the cron reads Square again once the gap ends.
    expect((await o.scope.dataSources.get(SRC))?.nextPollAt).toBeLessThanOrEqual(clock + 1_000);
    const searches = () => square.requests.filter((r) => r.path === '/v2/catalog/search').length;
    const before = searches();
    clock += 30_000;
    await pollDataSources(pollEnv, { now: clock, connectors });
    expect(searches() - before).toBe(3);
  });

  it('takes a body signed over its bytes as sent, and refuses one over 256 kB unread', async () => {
    clock += 60_000;
    // A byte-order mark: decoding drops it, so a signature checked over the decoded text would not match.
    const json = new TextEncoder().encode(JSON.stringify(event('catalog.version.updated', clock)));
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...json]);
    expect(await hook(await signedEvent(HOOK_URL, KEY, bom))).toEqual({ status: 200, body: { polled: 1 } });
    const asked = square.requests.length;
    const big = await signedEvent(HOOK_URL, KEY, new Uint8Array(256 * 1024 + 1));
    expect(await hook(big)).toEqual({ status: 413, body: { error: expect.any(String) } });
    expect(square.requests.length).toBe(asked);
  });

  it("refreshes the grant a week after it was issued, keeping Square's reusable refresh token", async () => {
    const before = (await o.scope.connections.get(connection))!;
    const old = await openGrant(env, before, before.credentialsSealed!);
    // Renewed weekly, as Square asks, though its access token lasts 30 days.
    expect(before.expiresAt).toBe(NOW + 7 * 86_400_000);
    clock = (before.expiresAt ?? 0) - 60_000;
    await o.scope.dataSources.update(SRC, { nextPollAt: 0 });
    await pollDataSources(pollEnv, { now: clock, connectors });
    const after = (await o.scope.connections.get(connection))!;
    const fresh = await openGrant(env, after, after.credentialsSealed!);
    expect(fresh?.accessToken).not.toBe(old?.accessToken);
    expect(fresh?.refreshToken).toBe(old?.refreshToken);
    expect(after.expiresAt).toBe(clock + 7 * 86_400_000);
    expect(await o.scope.dataSources.get(SRC)).toMatchObject({ failures: 0, lastError: null });
  });

  it('is routed at POST /v1/webhooks/square, refused while no signature key is set', async () => {
    const res = await exports.default.fetch(await signedEvent(HOOK_URL, KEY, event('catalog.version.updated', Date.now())));
    expect(res.status).toBe(404);
  });
});

describe('two orgs connected to the same Square seller (#89)', () => {
  const a = new Client(testApp({ connectors }));
  const b = new Client(testApp({ connectors }));

  /** `who` connects the seller and reads its Main St location: their org, connection and source. */
  const connect = async (who: Client, name: string) => {
    await who.signIn(email(name));
    const orgId = (await who.createOrg(name)).id;
    const { authorizeUrl } = await json(await who.tool('start_connection', { provider: 'square' }));
    const back = square.consent(authorizeUrl, CALLBACK);
    const res = await who.get(`${back.pathname}${back.search}`);
    const connectionId = new URL(res.headers.get('location') ?? '', 'https://x').searchParams.get('connected') ?? '';
    await json(await who.tool('save_data_source', { id: 'menu', name: 'Menu', format: 'json-table', connectionId, resource: 'L1MAIN' }));
    return { orgId, connectionId };
  };

  it("revokes only A's token when A disconnects, so B's connection keeps polling", async () => {
    const ca = await connect(a, 'square-org-a');
    const cb = await connect(b, 'square-org-b');
    const tokenOf = async (c: { orgId: string; connectionId: string }) => {
      const row = (await testScope(env.DB, c.orgId).connections.get(c.connectionId))!;
      return (await openGrant(env, { orgId: c.orgId, id: row.id }, row.credentialsSealed!))!.accessToken;
    };
    const aToken = await tokenOf(ca);
    expect(await json(await a.tool('disconnect', { connectionId: ca.connectionId }))).toEqual({ deleted: false, dataSourceIds: ['menu'] });
    expect(square.requests.at(-1)).toEqual({ path: '/oauth2/revoke', onlyToken: true });
    expect(square.takes(aToken)).toBe(false);
    expect(square.takes(await tokenOf(cb))).toBe(true);

    await (await pollNow(env, cb.orgId, cb.connectionId, { now: clock, connectors })).done;
    const org = testScope(env.DB, cb.orgId);
    expect(await org.connections.get(cb.connectionId)).toMatchObject({ status: 'active', lastError: null });
    expect(await org.dataSources.get('menu')).toMatchObject({ failures: 0, lastError: null });
  });
});

describe('two connections to one Square seller disconnecting at once (#733)', () => {
  const seller = fakeSquare({ now: () => clock, merchant: 'MERCHANT-RACE' });
  let revokes = 0;
  const both = Promise.withResolvers<void>();
  // Each revoke waits for the other's, so the two disconnects overlap however their requests interleave.
  const held: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    if (new URL(req.url).pathname === '/oauth2/revoke') {
      if (++revokes === 2) both.resolve();
      await both.promise;
    }
    return seller.fetch(req);
  };
  const raceConnectors = { adapters: [adapter], fetch: held };

  const connect = async (who: Client, name: string) => {
    await who.signIn(email(name));
    await who.createOrg(name);
    const { authorizeUrl } = await json(await who.tool('start_connection', { provider: 'square' }));
    const back = seller.consent(authorizeUrl, CALLBACK);
    const res = await who.get(`${back.pathname}${back.search}`);
    return new URL(res.headers.get('location') ?? '', 'https://x').searchParams.get('connected') ?? '';
  };

  it('leaves no authorization at Square that no connection holds', async () => {
    const c = new Client(testApp({ connectors: raceConnectors }));
    const d = new Client(testApp({ connectors: raceConnectors }));
    const [cc, cd] = [await connect(c, 'square-race-c'), await connect(d, 'square-race-d')];
    expect(seller.liveTokens()).toBe(4);
    const answers = await Promise.all([c.tool('disconnect', { connectionId: cc }), d.tool('disconnect', { connectionId: cd })]);
    for (const res of answers) expect(await json(res)).toEqual({ deleted: true, dataSourceIds: [] });
    // The last to disconnect saw no other holder, and revoked the seller's whole authorization.
    expect(seller.requests.filter((r) => r.path === '/oauth2/revoke')).toContainEqual({ path: '/oauth2/revoke', onlyToken: false });
    expect(seller.liveTokens()).toBe(0);
  });
});

describe('a seller who removes SignForge in Square (#733)', () => {
  const seller = fakeSquare({ now: () => clock, merchant: 'MERCHANT-GONE' });
  const goneConnectors = { adapters: [adapter], fetch: seller.fetch };

  const connect = async (name: string) => {
    const who = new Client(testApp({ connectors: goneConnectors }));
    await who.signIn(email(name));
    const orgId = (await who.createOrg(name)).id;
    const { authorizeUrl } = await json(await who.tool('start_connection', { provider: 'square' }));
    const back = seller.consent(authorizeUrl, CALLBACK);
    const res = await who.get(`${back.pathname}${back.search}`);
    const connectionId = new URL(res.headers.get('location') ?? '', 'https://x').searchParams.get('connected') ?? '';
    await json(await who.tool('save_data_source', { id: 'menu', name: 'Menu', format: 'json-table', connectionId, resource: 'L1MAIN' }));
    const org = testScope(env.DB, orgId);
    const weekUp = ((await org.connections.get(connectionId))?.expiresAt ?? 0) - REFRESH_MARGIN_MS;
    return { orgId, connectionId, org, weekUp };
  };

  it('asks for the connection to be reconnected though Square refuses the refresh as UNAUTHORIZED', async () => {
    const { orgId, connectionId } = await connect('square-gone');
    // Square's general refusal, as a wrong application's credentials get too: what Square answers a revoked refresh
    // token is not documented. The API's ACCESS_TOKEN_REVOKED before it is what says the grant is gone.
    seller.removeApp();
    seller.refusesRevokedRefreshWith('UNAUTHORIZED');
    await (await pollNow(env, orgId, connectionId, { now: clock, connectors: goneConnectors })).done;
    const org = testScope(env.DB, orgId);
    expect(await org.connections.get(connectionId)).toMatchObject({ status: 'needs_reconnect', lastError: 'invalid_grant' });
    expect(await org.dataSources.get('menu')).toMatchObject({ lastError: 'needs-reconnect' });
  });

  it('asks for reconnecting when the week is up and the refresh before any API call is refused as UNAUTHORIZED', async () => {
    const { orgId, connectionId, org, weekUp } = await connect('square-gone-week');
    seller.removeApp();
    seller.refusesRevokedRefreshWith('UNAUTHORIZED');
    await (await pollNow(env, orgId, connectionId, { now: weekUp, connectors: goneConnectors })).done;
    expect(await org.connections.get(connectionId)).toMatchObject({ status: 'needs_reconnect', lastError: 'invalid_grant' });
    expect(await org.dataSources.get('menu')).toMatchObject({ lastError: 'needs-reconnect' });
  });

  it("keeps connections active when the week is up and Square refuses SignForge's own client as UNAUTHORIZED", async () => {
    const { orgId, connectionId, org, weekUp } = await connect('square-wrong-secret');
    const wrong = { adapters: [squareAdapter({ ...SQUARE_CLIENT, secret: 'not-the-secret' })], fetch: seller.fetch };
    await (await pollNow(env, orgId, connectionId, { now: weekUp, connectors: wrong })).done;
    expect(await org.connections.get(connectionId)).toMatchObject({ status: 'active', lastError: null });
    expect(await org.dataSources.get('menu')).toMatchObject({ lastError: 'http-status' });
  });
});

describe("Square's token endpoint refusals (#89)", () => {
  const answering = (status: number, body: unknown, after?: ProviderError) => {
    const http = providerFetch(adapter, async () => new Response(JSON.stringify(body), { status }));
    return adapter.refresh({ accessToken: 'a', refreshToken: 'r', expiresAt: NOW }, http, NOW, after);
  };

  it('reads only a refused token as invalid_grant, never a refused client or request', async () => {
    const refused = (code: string, category = 'AUTHENTICATION_ERROR') => ({ errors: [{ category, code, detail: 'x' }] });
    const cases: [number, unknown, string][] = [
      [401, refused('ACCESS_TOKEN_REVOKED'), 'invalid_grant'],
      [401, refused('ACCESS_TOKEN_EXPIRED'), 'invalid_grant'],
      [401, refused('UNAUTHORIZED'), 'http-status'],
      [401, refused('CLIENT_DISABLED'), 'http-status'],
      [400, refused('INVALID_VALUE', 'INVALID_REQUEST_ERROR'), 'http-status'],
      [400, { message: 'bad authorization header', type: 'bad_request.invalid_parameter' }, 'http-status'],
      [500, refused('ACCESS_TOKEN_REVOKED'), 'http-status'],
    ];
    for (const [status, body, code] of cases) {
      const e = await answering(status, body).catch((x: unknown) => x);
      expect(e, JSON.stringify(body)).toBeInstanceOf(ProviderError);
      expect(e, JSON.stringify(body)).toMatchObject({ code });
    }
  });

  it('reads UNAUTHORIZED as invalid_grant only after the API said the access token was revoked (#733)', async () => {
    const refused = (code: string) => ({ errors: [{ category: 'AUTHENTICATION_ERROR', code, detail: 'x' }] });
    const revoked = new ProviderError('unauthorized', 'refused', { revoked: true });
    const expired = new ProviderError('unauthorized', 'refused');
    const cases: [ProviderError | undefined, unknown, string][] = [
      [revoked, refused('UNAUTHORIZED'), 'invalid_grant'],
      [expired, refused('UNAUTHORIZED'), 'http-status'],
      [undefined, refused('UNAUTHORIZED'), 'http-status'],
      [revoked, refused('CLIENT_DISABLED'), 'http-status'],
    ];
    for (const [after, body, code] of cases) expect(await answering(401, body, after).catch((x: unknown) => x), `${after?.revoked}`).toMatchObject({ code });
  });
});
