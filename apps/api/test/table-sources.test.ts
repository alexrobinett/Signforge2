// A CSV or JSON link mapped onto a list field (#84), end to end on the server: a published
// menu-board spot binds its items to a csv source, the poller reads the file through the guards,
// the screen's sync carries the snapshot, and the player's own rule (player-core) fills the items.
// No network: the file is served by stubbed guards, and the clock is a parameter.
import { MANIFEST_SCHEMA, type Spot, type SyncResponse, templateKey, type TemplateManifest } from '@signforge/contract';
import { seedOrg, type SeededOrg } from '@signforge/db/testing';
import { resolveSpotData } from '@signforge/player-core';
import { ToolError } from '@signforge/tools';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import menuBoard from '@signforge/template-menu-board/template.json';
import { feedUrlSealer } from '../src/data/cipher';
import { feedGuards, type FetchGuards } from '../src/data/fetch';
import { pollDataSources } from '../src/data/poller';
import { tableReader } from '../src/data/tables';
import { mintCredential } from '../src/device/credential';
import { manifestKey } from '../src/r2';
import { Client, clockLimits, email, nextIp, testApp } from './client';
import { syncAs, syncBody } from './sync-client';

const NOW = Date.UTC(2026, 11, 1, 12);
const MIN = 60_000;
const URL_ = 'https://menu.test/menu.csv';
const manifest: TemplateManifest = JSON.parse(JSON.stringify(menuBoard));
const MAX = 12;

/** A CSV of `n` mains, 2x maxItems by default, with prices `price(i)`. */
const csv = (n = 2 * MAX, price = (i: number) => `${(4 + i / 4).toFixed(2)}`, header = 'Item,Price,Section,Tag') =>
  [header, ...Array.from({ length: n }, (_, i) => `Dish ${i + 1},${price(i)},${i % 2 ? 'Mains' : 'Starters'},${i === 0 ? 'vegan' : ''}`)].join('\r\n');

/** Guards that serve `file()` at URL_, and count the requests. */
function serving(file: () => string): FetchGuards & { requests: number } {
  const g = {
    requests: 0,
    resolve: async () => ['93.184.216.34'],
    fetch: async (input: RequestInfo | URL) => {
      g.requests++;
      return String(input instanceof Request ? input.url : input) === URL_ ? new Response(file()) : new Response('nope', { status: 404 });
    },
  };
  return g;
}

let o: SeededOrg;
let credential: string;
let src: string;
let spot: Extract<Spot, { kind: 'template' }>;
const key = templateKey(manifest);

const binding = { source: '', path: 'rows', table: { columns: { name: 'Item', price: 'Price', tag: 'Tag' } } };

beforeAll(async () => {
  o = await seedOrg(env.DB, 'tables-org');
  await o.scope.dataSources.update(o.dataSource, { nextPollAt: Number.MAX_SAFE_INTEGER });
  const { credential: c, secretHash } = await mintCredential(o.screen);
  await o.scope.screens.credentials.insert({ screenId: o.screen, secretHash });
  credential = c;
  src = 'tables-org-menu';
  await o.scope.dataSources.insert({
    id: src,
    name: 'Menu',
    format: 'csv',
    urlEncrypted: await feedUrlSealer(env).seal({ orgId: o.orgId, id: src }, URL_),
    refreshS: 300,
    nextPollAt: NOW,
  });
  binding.source = src;
  // The published spot the poller checks the file against: menu-board, items from the table.
  const version = await o.scope.templates.versions.insert({
    templateId: o.template,
    version: manifest.version,
    manifestJson: JSON.stringify(manifest),
    bundleSha256: 'e'.repeat(64),
    status: 'approved',
  });
  const fallback = { title: 'Menu', items: [{ name: 'Soup of the day', price: '$5' }] };
  const row = await o.scope.spots.update(o.templateSpot, {
    templateVersionId: version.id,
    dataJson: JSON.stringify(fallback),
    bindingsJson: JSON.stringify({ items: binding }),
  });
  await o.scope.commit(o.scope.spots.stage.publish(row!).writes);
  // What the screen plays: the same spot, as the compiler writes it.
  spot = { id: 'menu', name: 'Menu', kind: 'template', template: key, durationMs: 12_000, data: fallback, assets: {}, bindings: { items: binding } };
  const m = {
    id: 'm-menu',
    schema: MANIFEST_SCHEMA,
    files: {},
    templates: { [key]: { manifest, html: 'e'.repeat(64) } },
    dataSources: { [src]: { id: src, refreshS: 300 } },
    spots: { menu: spot },
    screen: { id: o.screen, name: 'Lobby', timezone: 'America/New_York', locale: 'en-US', orientation: 'landscape' },
  };
  await env.BLOBS.put(manifestKey(o.orgId, o.screen, m.id), JSON.stringify(m));
  await o.scope.screens.setDesiredManifest(o.screen, m.id);
});

const poll = (guards: FetchGuards, at: number) => pollDataSources(env, { now: at, guards });

const sync = (held: Record<string, number> = {}) => syncAs(credential, syncBody({ snapshots: held }));

/** What the screen draws for the spot, from the snapshots it holds. */
const played = (snapshots: SyncResponse['snapshots'], at: number) =>
  resolveSpotData(spot, manifest.fields, new Map(snapshots.map((s) => [s.id, s])), at, true, 'en-US').data.items as {
    name: string;
    price: string;
    tag: string;
  }[];

describe('a menu-board spot fed by a CSV link', () => {
  let held: SyncResponse['snapshots'] = [];
  let file = csv();
  const guards = serving(() => file);

  it('plays maxItems of its rows after the first poll and sync, prices and tags as the file has them', async () => {
    await poll(guards, NOW);
    expect(await o.scope.dataSources.get(src)).toMatchObject({ failures: 0, lastError: null });
    held = (await sync()).snapshots;
    expect(held).toMatchObject([{ id: src, data: { columns: ['Item', 'Price', 'Section', 'Tag'] } }]);
    expect(held[0]?.data).toHaveProperty('rows.length', 2 * MAX);
    const items = played(held, NOW);
    expect(items).toHaveLength(MAX);
    expect(items[0]).toEqual({ name: 'Dish 1', price: '4.00', soldOut: false, description: '', tag: 'Vegan' });
  });

  it('plays the edited file after the next poll and sync', async () => {
    file = csv(2 * MAX, (i) => `$${10 + i}`);
    await poll(guards, NOW + 5 * MIN);
    const next = (await sync(Object.fromEntries(held.map((s) => [s.id, s.version])))).snapshots;
    expect(next).toHaveLength(1);
    held = next;
    expect(played(held, NOW + 5 * MIN)[1]).toEqual({ name: 'Dish 2', price: '$11', soldOut: false, description: '', tag: '' });
  });

  it('fails as malformed, missing-column or too-large, with the last good snapshot kept and nothing new sent', async () => {
    const versions = Object.fromEntries(held.map((s) => [s.id, s.version]));
    const cases: [string, string][] = [
      ['Item,Price,Section,Tag\r\n"Dish 1,4,Mains,\r\n', 'malformed'],
      [csv(3, undefined, 'Dish,Price,Section,Tag'), 'missing-column'],
      [csv(3000), 'too-large'],
      // 20 kB, short rows under a 3000-column header: refused before 9M cells are built.
      [[Array.from({ length: 3000 }, (_, i) => `c${i}`).join(','), ...Array(3000).fill('x')].join('\n'), 'too-large'],
      // Every row read, none fits (each price longer than the item's 10): not an empty menu.
      [csv(4, () => 'Twelve dollars fifty'), 'unfit'],
    ];
    let at = NOW + 10 * MIN;
    for (const [body, error] of cases) {
      file = body;
      await o.scope.dataSources.update(src, { nextPollAt: at });
      await poll(guards, at);
      expect(await o.scope.dataSources.get(src), error).toMatchObject({ lastError: error });
      expect((await sync(versions)).snapshots).toEqual([]);
      at += 10 * MIN;
    }
    expect(played(held, at)[1]?.price).toBe('$11');
  });
});

describe('a player from before #84', () => {
  it("is told to reload to play menu-board 1.3.0's table source, which it would refuse: a player that knows it is not", async () => {
    // What master's player reports before #84: schemas 2 and 3. Menu-board 1.3.0 declares live.source 'table', which its validator refuses.
    const before = await syncAs(credential, syncBody({ player: { version: '1.0.0', manifestSchemas: [2, 3], protocols: [1, 2] } }));
    expect(before.commands).toEqual([{ type: 'reload' }]);
    expect((await sync()).commands).toEqual([]);
  });
});

describe('read_table', () => {
  it('reads what the poller would, and says why it cannot in words, never echoing the file', async () => {
    const guards = serving(() => 'Item,Price\nTea,2\n');
    expect(await tableReader(guards).read({ url: URL_, format: 'csv' })).toEqual({ columns: ['Item', 'Price'], rows: [['Tea', '2']] });
    const refusal = await tableReader(serving(() => '{"secret":"abc"}'))
      .read({ url: URL_, format: 'json-table', rowsPath: 'items' })
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ToolError);
    expect(refusal).toMatchObject({
      code: 'invalid_input',
      message: 'Could not read the table: the JSON is not a list of objects at that path',
      details: { reason: 'not-a-table' },
    });
    expect(JSON.stringify(refusal)).not.toContain('abc');
    // 71 kB of objects each with a key of its own: 36M cells, refused before they are built.
    const sparse = JSON.stringify(Array.from({ length: 6000 }, (_, i) => ({ [`k${i}`]: 1 })));
    await expect(tableReader(serving(() => sparse)).read({ url: URL_, format: 'json-table' })).rejects.toMatchObject({
      code: 'invalid_input',
      message: 'Could not read the table: the file is larger than a screen may hold',
      details: { reason: 'too-large' },
    });
    const local = await tableReader({ ...guards, resolve: async () => ['10.0.0.8'] })
      .read({ url: URL_, format: 'csv' })
      .catch((e: unknown) => e);
    expect(local).toMatchObject({ code: 'invalid_input', details: { reason: 'private-address' } });
  });

  it('in dev only, sends every feed to FEED_STUB_URL, keeping the path, with the URL checks run on what was typed', async () => {
    const asked: string[] = [];
    const fetcher: typeof fetch = async (input) => {
      asked.push(String(input));
      return new Response('A\n1\n');
    };
    const stubbed = feedGuards({ ENVIRONMENT: 'dev', FEED_STUB_URL: 'http://127.0.0.1:9' }, fetcher);
    expect(await tableReader(stubbed).read({ url: 'https://menu.test/a/menu.csv?v=2', format: 'csv' })).toEqual({ columns: ['A'], rows: [['1']] });
    expect(asked).toEqual(['http://127.0.0.1:9/a/menu.csv?v=2']);
    await expect(tableReader(stubbed).read({ url: 'https://printer.local/menu.csv', format: 'csv' })).rejects.toMatchObject({
      details: { reason: 'private-address' },
    });
    // Anywhere else the stub is never read: the real DNS lookup comes first.
    asked.length = 0;
    await tableReader(feedGuards({ ENVIRONMENT: 'prod', FEED_STUB_URL: 'http://127.0.0.1:9' }, fetcher))
      .read({ url: 'https://menu.test/menu.csv', format: 'csv' })
      .catch(() => undefined);
    expect(asked[0]).toMatch(/^https:\/\/cloudflare-dns\.com\//);
  });
});

describe("a Google Sheet's link (#85)", () => {
  // As save_data_source and read_table store and read a published tab's link (`sheetCsvUrl`).
  const SHEET =
    'https://docs.google.com/spreadsheets/d/e/2PACX-1vRKr_1kDne212LSVpRLgMAvQQtqItsktEXn-dgBDvCnjXCcoK_Uv4uHlIoZQ-5H_Wl9g-YBKO8cAhTO/pub?gid=1310204758&single=true&output=csv';
  const SERVED = 'https://doc-00-48-sheets.googleusercontent.com/pub/x/y/1796219875000/1/*/e@2PACX-1vRKr?gid=1310204758&single=true&output=csv';

  /** Google as it answered on 2026-12-02: a published tab, a 307 to googleusercontent.com and the CSV there; otherwise `refused`. */
  const google = (refused?: number, body = '<!DOCTYPE html><html>Sign in</html>'): FetchGuards => ({
    resolve: async () => ['142.250.80.46'],
    fetch: async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === SHEET && refused) return new Response(body, { status: refused, headers: { 'content-type': 'text/html' } });
      if (url === SHEET) return new Response(null, { status: 307, headers: { location: SERVED } });
      if (url === SERVED) return new Response('First name,State,Join date\r\nAnn,WI,2/2/1990\r\n', { headers: { 'content-type': 'text/csv; charset=utf-8' } });
      return new Response('nope', { status: 404 });
    },
  });

  it('reads a published tab through the redirect Google answers with', async () => {
    expect(await tableReader(google()).read({ url: SHEET, format: 'csv' })).toEqual({
      columns: ['First name', 'State', 'Join date'],
      rows: [['Ann', 'WI', '2/2/1990']],
    });
  });

  it('says to publish a sheet Google refuses, and what that exposes, never as an HTTP error', async () => {
    for (const status of [401, 404, 410]) {
      const refusal = await tableReader(google(status))
        .read({ url: SHEET, format: 'csv' })
        .catch((e: unknown) => e);
      expect(refusal, String(status)).toMatchObject({
        code: 'invalid_input',
        message: expect.stringMatching(/Publish to web.*Anyone with that link can then read the tab, and it follows the sheet's changes/),
        details: { reason: 'sheet-not-published' },
      });
    }
    // Another address refused is the address's error.
    await expect(tableReader({ ...google(), fetch: async () => new Response('', { status: 401 }) }).read({ url: URL_, format: 'csv' })).rejects.toMatchObject({
      details: { reason: 'http-status' },
    });
  });

  it("says a 403, Cloudflare's refusal or a JSON read's refusal as the address's own error, not as an unpublished sheet", async () => {
    const reason = (guards: FetchGuards, format: 'csv' | 'json-table') =>
      tableReader(guards)
        .read({ url: SHEET, format })
        .catch((e: { details: { reason: string } }) => e.details.reason);
    expect(await reason(google(403), 'csv')).toBe('http-status');
    expect(await reason(google(403, 'error code: 1003'), 'csv')).toBe('blocked-address');
    expect(await reason(google(401), 'json-table')).toBe('http-status');
  });

  it('fails a polled JSON source at a sheet link Google refuses as an HTTP error', async () => {
    await o.scope.dataSources.update(src, { nextPollAt: Number.MAX_SAFE_INTEGER });
    const id = 'tables-org-sheet-json';
    await o.scope.dataSources.insert({
      id,
      name: 'Sheet as JSON',
      format: 'json-table',
      urlEncrypted: await feedUrlSealer(env).seal({ orgId: o.orgId, id }, SHEET),
      refreshS: 300,
      nextPollAt: NOW,
    });
    await poll(google(401), NOW);
    expect(await o.scope.dataSources.get(id)).toMatchObject({ failures: 1, lastError: 'http-status' });
    await o.scope.dataSources.update(id, { nextPollAt: Number.MAX_SAFE_INTEGER });
  });

  it('fails a polled sheet that stopped being published as sheet-not-published, keeping what it had', async () => {
    await o.scope.dataSources.update(src, { nextPollAt: Number.MAX_SAFE_INTEGER });
    const id = 'tables-org-sheet';
    await o.scope.dataSources.insert({
      id,
      name: 'Sheet',
      format: 'csv',
      urlEncrypted: await feedUrlSealer(env).seal({ orgId: o.orgId, id }, SHEET),
      refreshS: 300,
      nextPollAt: NOW,
    });
    await poll(google(), NOW);
    expect(await o.scope.dataSources.get(id)).toMatchObject({ failures: 0, lastError: null });
    await o.scope.dataSources.update(id, { nextPollAt: NOW + 5 * MIN });
    await poll(google(410), NOW + 5 * MIN);
    expect(await o.scope.dataSources.get(id)).toMatchObject({ failures: 1, lastError: 'sheet-not-published' });
    expect(await o.scope.dataSources.snapshots([id])).toMatchObject([{ dataJson: expect.stringContaining('Ann') }]);
  });
});

describe('read_table through /api/tools', () => {
  const t = testApp();

  it('lets one member read 30 tables a minute, then refuses with rate_limited until the next minute', async () => {
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime('2026-11-20T12:00:00Z');
    const member = new Client(t, nextIp(), clockLimits());
    await member.signIn(email('table-reader'));
    await member.setActive((await member.createOrg('Reader')).id);
    // Feeds go to a closed local port in the tests (vitest.config.ts): an allowed read fails upstream, as invalid_input.
    for (let i = 0; i < 30; i++) expect((await member.tool('read_table', { feedUrl: URL_, format: 'csv' })).status, `read ${i + 1}`).toBe(400);
    vi.setSystemTime('2026-11-20T12:00:59.999Z');
    const refused = await member.tool('read_table', { feedUrl: URL_, format: 'csv' });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: 'rate_limited' });
    vi.setSystemTime('2026-11-20T12:01:00Z');
    expect((await member.tool('read_table', { feedUrl: URL_, format: 'csv' })).status).toBe(400);
  });
});
