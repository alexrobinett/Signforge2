// Square (#89) against a fake Square (test/fake-square.ts): connecting a seller through the real routes with PKCE,
// picking a location, a published Menu board reading the location's bakery items with their prices and sold-out
// state, a signed webhook polling it at once and nudging the screen, and every unsigned, replayed or stale webhook
// acting on nothing. The clock is a parameter.
import { MANIFEST_SCHEMA, type Spot, type SyncResponse, templateKey, type TemplateManifest } from '@signforge/contract';
import { seedOrg, type SeededOrg, testScope } from '@signforge/db/testing';
import { resolveSpotData } from '@signforge/player-core';
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import menuBoard from '@signforge/template-menu-board/template.json';
import { b64url } from '../src/data/cipher';
import { providerFetch } from '../src/connectors/adapter';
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

  it("asks Square for read-only catalog, inventory and profile access with a PKCE challenge, and names the seller's business", async () => {
    const { authorizeUrl } = await json(await owner.tool('start_connection', { provider: 'square' }));
    const u = new URL(authorizeUrl);
    expect(u.origin + u.pathname).toBe('https://connect.squareupsandbox.com/oauth2/authorize');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: SQUARE_CLIENT.id,
      scope: 'ITEMS_READ INVENTORY_READ MERCHANT_PROFILE_READ',
      session: 'false',
      state: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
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
    await json(await owner.tool('save_data_source', { id: 'main-st', name: 'Main St menu', format: 'provider', connectionId, resource: 'L1MAIN' }));
    const org = testScope(env.DB, orgId);
    const shown = JSON.stringify([
      await json(await owner.tool('list_connections', {})),
      await json(await owner.tool('list_data_sources', {})),
      await org.auditLog.list({ limit: 500 }),
      await org.connections.list(),
    ]);
    for (const t of square.issuedTokens()) expect(shown).not.toContain(t);
  });

  it("revokes the seller's grant at Square on disconnect", async () => {
    await json(await owner.tool('delete', { type: 'data_source', id: 'main-st' }));
    expect(square.liveTokens()).toBeGreaterThan(0);
    expect(await json(await owner.tool('disconnect', { connectionId }))).toEqual({ deleted: true, dataSourceIds: [] });
    expect(square.liveTokens()).toBe(0);
    expect(square.requests.at(-1)?.path).toBe('/oauth2/revoke');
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
    // A seller who approved SignForge: the code exchanged with its verifier, as the callback does.
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const back = square.consent(adapter.authorizeUrl({ state: 's', codeChallenge: challenge, redirectUri: CALLBACK }), CALLBACK);
    const { grant, externalId } = await adapter.exchange(
      { code: back.searchParams.get('code') ?? '', codeVerifier: verifier, redirectUri: CALLBACK },
      providerFetch(adapter, square.fetch),
      NOW,
    );
    const row = await o.scope.connections.insert({
      provider: 'square',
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
      format: 'provider',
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

  it("refreshes the grant before it runs out, storing Square's new single-use refresh token over the old", async () => {
    const before = (await o.scope.connections.get(connection))!;
    const old = await openGrant(env, before, before.credentialsSealed!);
    clock = (before.expiresAt ?? 0) - 60_000;
    await o.scope.dataSources.update(SRC, { nextPollAt: 0 });
    await pollDataSources(pollEnv, { now: clock, connectors });
    const after = (await o.scope.connections.get(connection))!;
    const fresh = await openGrant(env, after, after.credentialsSealed!);
    expect(fresh?.refreshToken).not.toBe(old?.refreshToken);
    expect(after.expiresAt).toBeGreaterThan(clock);
    expect(await o.scope.dataSources.get(SRC)).toMatchObject({ failures: 0, lastError: null });
  });

  it('is routed at POST /v1/webhooks/square, refused while no signature key is set', async () => {
    const res = await exports.default.fetch(await signedEvent(HOOK_URL, KEY, event('catalog.version.updated', Date.now())));
    expect(res.status).toBe(404);
  });
});
