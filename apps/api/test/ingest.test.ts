// Pushes into a data source (#86), on the server: a published menu-board spot binds its items to a push-table
// source, a signed push stores the snapshot the screen's next sync carries, and the screens that read it are
// nudged, at most once every 10 s. A refusal before the token matches writes nothing; one after is recorded on the
// source, its snapshot kept. The clock is a parameter.
import { MANIFEST_SCHEMA, MAX_SNAPSHOT_BYTES, type Spot, type SyncResponse, templateKey, type TemplateManifest } from '@signforge/contract';
import { seedOrg, type SeededOrg } from '@signforge/db/testing';
import { resolveSpotData } from '@signforge/player-core';
import { env, exports } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import menuBoard from '@signforge/template-menu-board/template.json';
import { feedUrlSealer } from '../src/data/cipher';
import { ingest } from '../src/data/ingest';
import { mintCredential } from '../src/device/credential';
import type { PublishNotice } from '../src/device/screens';
import { deliverNotices } from '../src/publish';
import { manifestKey } from '../src/r2';
import { syncAs, syncBody } from './sync-client';

const NOW = Date.UTC(2026, 11, 2, 12);
const TOKEN = 'tok_'.padEnd(43, 'a');
const SECRET = 'whsec_'.padEnd(43, 'b');
const manifest: TemplateManifest = JSON.parse(JSON.stringify(menuBoard));
const key = templateKey(manifest);
const encoder = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', k, encoder.encode(message))), (b) => b.toString(16).padStart(2, '0')).join('');
}

interface Push {
  body?: string;
  at?: number;
  token?: string | null;
  secret?: string;
  /** The timestamp sent, when not `at`'s. */
  timestamp?: string;
  signature?: string | null;
  contentType?: string;
  /** The server's clock once the snapshot is saved, when not `at`. */
  savedAt?: number;
}

/** A push as a system sends it, signed at `at` (the server's clock too, unless `serverAt`). */
async function signed(id: string, { body = '[]', at = NOW, token = TOKEN, secret = SECRET, timestamp, signature, contentType = 'application/json' }: Push) {
  const ts = timestamp ?? String(Math.floor(at / 1000));
  const sig = signature === undefined ? `v1=${await hmacHex(secret, `${ts}.${body}`)}` : signature;
  return new Request(`https://api.test/v1/ingest/${id}`, {
    method: 'POST',
    body,
    headers: {
      'content-type': contentType,
      'signforge-timestamp': ts,
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...(sig === null ? {} : { 'signforge-signature': sig }),
    },
  });
}

/** The environment a push runs in, with the queue and the rate limit recorded. */
function world(allowed = () => true, db: D1Database = env.DB) {
  const sent: MessageSendRequest<PublishNotice>[] = [];
  const limited: string[] = [];
  const pushEnv = {
    DB: db,
    DATA_SOURCE_KEY: env.DATA_SOURCE_KEY,
    ENVIRONMENT: env.ENVIRONMENT,
    ORGS: env.ORGS,
    INGEST_LIMIT: {
      limit: async ({ key }: { key: string }) => {
        limited.push(key);
        return { success: allowed() };
      },
    } as RateLimit,
    PUBLISH_NOTICES: { sendBatch: async (m: MessageSendRequest<PublishNotice>[]) => void sent.push(...m) } as unknown as Queue<PublishNotice>,
  };
  const push = async (id: string, p: Push = {}) => {
    const times = [p.at ?? NOW, p.savedAt ?? p.at ?? NOW];
    return ingest(pushEnv, await signed(id, p), id, () => times.shift() ?? times[0]!);
  };
  return { push, sent, limited };
}

async function addPushSource(o: SeededOrg, id: string, format: 'push' | 'push-table', token = TOKEN) {
  await o.scope.dataSources.insert({
    id,
    name: id,
    format,
    urlEncrypted: await feedUrlSealer(env).seal({ orgId: o.orgId, id }, JSON.stringify({ token, secret: SECRET })),
    refreshS: 300,
  });
}

/**
 * The database, with a push held until `release` at `point`: as it claims its timestamp, or at its first batch after
 * the claim (between its claim and its save). `held` settles once it gets there.
 */
function holding(point: 'claim' | 'save') {
  let reached = () => {};
  const held = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let claimed = false;
  const wait = async () => {
    reached();
    await released;
  };
  /** The claim's statement, run only once released. */
  const heldClaim = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, prop) {
        const value = Reflect.get(target, prop);
        if (typeof value !== 'function') return value;
        if (prop === 'bind') return (...values: unknown[]) => heldClaim(target.bind(...values));
        return async (...args: unknown[]) => {
          await wait();
          return value.apply(target, args);
        };
      },
    });
  const db = new Proxy(env.DB, {
    get(target, prop) {
      if (prop === 'prepare')
        return (query: string) => {
          if (!/^update .*"push_signed_at" = \?/i.test(query)) return target.prepare(query);
          if (point === 'claim') return heldClaim(target.prepare(query));
          claimed = true;
          return target.prepare(query);
        };
      if (prop === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          if (claimed) {
            claimed = false;
            await wait();
          }
          return target.batch(statements);
        };
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db, held, release };
}

/** What a refusal leaves: the source's row and its snapshot, unchanged. */
const stateOf = async (o: SeededOrg, id: string) => ({ row: await o.scope.dataSources.get(id), snapshot: await o.scope.dataSources.snapshot(id) });

let o: SeededOrg;
let other: SeededOrg;
let credential: string;
let spot: Extract<Spot, { kind: 'template' }>;
const SRC = 'till';
const table = { columns: { name: 'Item', price: 'Price' } };

beforeAll(async () => {
  o = await seedOrg(env.DB, 'ingest-org');
  other = await seedOrg(env.DB, 'ingest-other');
  await o.scope.dataSources.update(o.dataSource, { nextPollAt: Number.MAX_SAFE_INTEGER });
  await other.scope.dataSources.update(other.dataSource, { nextPollAt: Number.MAX_SAFE_INTEGER });
  const { credential: c, secretHash } = await mintCredential(o.screen);
  await o.scope.screens.credentials.insert({ screenId: o.screen, secretHash });
  credential = c;
  await addPushSource(o, SRC, 'push-table');
  await addPushSource(o, 'free', 'push');
  // Another org's source with the same id, and its own token.
  await addPushSource(other, SRC, 'push-table', 'tok_'.padEnd(43, 'z'));

  const binding = { source: SRC, path: 'rows', table };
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
  spot = { id: 'menu', name: 'Menu', kind: 'template', template: key, durationMs: 12_000, data: fallback, assets: {}, bindings: { items: binding } };
  const m = {
    id: 'm-push',
    schema: MANIFEST_SCHEMA,
    files: {},
    templates: { [key]: { manifest, html: 'e'.repeat(64) } },
    dataSources: { [SRC]: { id: SRC, refreshS: 300 } },
    spots: { menu: spot },
    screen: { id: o.screen, name: 'Lobby', timezone: 'UTC', locale: 'en-US', orientation: 'landscape' },
  };
  await env.BLOBS.put(manifestKey(o.orgId, o.screen, m.id), JSON.stringify(m));
  await o.scope.screens.setDesiredManifest(o.screen, m.id);
});

const menu = (items: { Item: string; Price: string }[]) => JSON.stringify(items);

describe('a signed push', () => {
  it("stores the snapshot the screen's next sync carries, answering 202 with its version, and records it as good", async () => {
    const { push } = world();
    const res = await push(SRC, { body: menu([{ Item: 'Pho', Price: '12' }]) });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ version: NOW });
    expect(await o.scope.dataSources.get(SRC)).toMatchObject({ failures: 0, lastError: null });
    const { snapshots }: SyncResponse = await syncAs(credential, syncBody());
    expect(snapshots).toMatchObject([{ id: SRC, version: NOW, data: { columns: ['Item', 'Price'] } }]);
    const items = resolveSpotData(spot, manifest.fields, new Map(snapshots.map((s) => [s.id, s])), NOW, true, 'en-US').data.items;
    expect(items).toEqual([expect.objectContaining({ name: 'Pho', price: '12' })]);
  });

  it('keeps the version of the same data, and orders a change in the same millisecond after it', async () => {
    const { push } = world();
    expect(await (await push(SRC, { body: menu([{ Item: 'Pho', Price: '12' }]), at: NOW + 1000 })).json()).toEqual({ version: NOW });
    // Signed later, as every push must be, but saved by a server clock back at NOW.
    expect(await (await push(SRC, { body: menu([{ Item: 'Pho', Price: '13' }]), at: NOW, timestamp: String(NOW / 1000 + 2) })).json()).toEqual({
      version: NOW + 1,
    });
  });

  it('stays current until the next push: a sync or a data read a day later confirms the snapshot as of then, so the screen shows it', async () => {
    const { push } = world();
    expect((await push(SRC, { body: menu([{ Item: 'Bun', Price: '4' }]), at: NOW + 3000 })).status).toBe(202);
    const later = NOW + 25 * 3_600_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(later);
    const { snapshots }: SyncResponse = await syncAs(credential, syncBody());
    expect(snapshots).toMatchObject([{ id: SRC, version: NOW + 3000, checkedAt: new Date(later).toISOString() }]);
    const items = resolveSpotData(spot, manifest.fields, new Map(snapshots.map((s) => [s.id, s])), later, true, 'en-US').data.items;
    expect(items).toEqual([expect.objectContaining({ name: 'Bun', price: '4' })]);
    const held: SyncResponse = await syncAs(credential, syncBody({ seq: 1, snapshots: { [SRC]: NOW + 3000 } }));
    expect(held.checked).toMatchObject({ [SRC]: { version: NOW + 3000, checkedAt: new Date(later).toISOString() } });
    const read = await exports.default.fetch(`https://api.test/v1/device/data/${SRC}.json`, { headers: { authorization: `Bearer ${credential}` } });
    expect(await read.json()).toMatchObject({ id: SRC, version: NOW + 3000, checkedAt: new Date(later).toISOString() });
  });

  it('keeps any JSON as it is in a push source', async () => {
    const { push } = world();
    expect((await push('free', { body: '{"queue":{"now":42}}' })).status).toBe(202);
    expect(JSON.parse((await o.scope.dataSources.snapshot('free'))!.dataJson)).toEqual({ queue: { now: 42 } });
  });

  it('refuses data screens would not keep, recording why and keeping the last good copy', async () => {
    const { push, sent } = world();
    const before = await o.scope.dataSources.snapshot(SRC);
    const cases: [string, string, string][] = [
      [SRC, '{"rows": 1}', 'not-a-table'],
      [SRC, menu([{ Item: 'Pho' } as { Item: string; Price: string }]), 'missing-column'],
      ['free', '{"queue":', 'malformed'],
      // Nested past the stack's depth, from a caller who signs: refused, not a 500.
      ['free', `${'['.repeat(30_000)}${']'.repeat(30_000)}`, 'malformed'],
      [SRC, `${'['.repeat(30_000)}${']'.repeat(30_000)}`, 'not-a-table'],
    ];
    for (const [i, [id, body, reason]] of cases.entries()) {
      const res = await push(id, { body, at: NOW + 10_000 + i * 1000 });
      expect([res.status, await res.json()]).toEqual([422, { error: 'the data was refused; the last good copy stays', reason }]);
      expect(await o.scope.dataSources.get(id)).toMatchObject({ lastError: reason, failures: 1 });
      await o.scope.dataSources.update(id, { failures: 0, lastError: null });
    }
    expect(await o.scope.dataSources.snapshot(SRC)).toEqual(before);
    expect(sent).toEqual([]);
  });
});

describe('a push refused before its signature is trusted', () => {
  it("writes nothing for no token or a wrong one, and leaves another org's source with the id alone", async () => {
    const { push, sent } = world();
    const before = await stateOf(o, SRC);
    const theirs = await stateOf(other, SRC);
    const body = menu([{ Item: 'Stolen', Price: '1' }]);
    const unknown = await push('nope', { body });
    expect(unknown.status).toBe(404);
    const unknownBody = await unknown.text();
    const cases: [Push, number][] = [
      [{ token: null }, 404],
      [{ token: 'tok_'.padEnd(43, 'x') }, 404],
    ];
    for (const [p, status] of cases) {
      const res = await push(SRC, { body, ...p });
      expect(res.status, JSON.stringify(p).slice(0, 80)).toBe(status);
      if (status === 404) expect(await res.text()).toBe(unknownBody);
    }
    expect(await stateOf(o, SRC)).toEqual(before);
    expect(await stateOf(other, SRC)).toEqual(theirs);
    expect(sent).toEqual([]);
  });

  it('records a push refused once its token matched, why and when, for the Integrations page, keeping the last good copy', async () => {
    const { push, sent } = world();
    await addPushSource(o, 'refused', 'push');
    const at = NOW + 10_800_000;
    expect((await push('refused', { body: '{"price":1}', at })).status).toBe(202);
    const good = await o.scope.dataSources.snapshot('refused');
    const told = sent.length;
    // Each sent a second after the last, by the server's clock `when`.
    const cases: [(when: number) => Push, number, string][] = [
      [() => ({ contentType: 'text/plain' }), 415, 'content-type'],
      [() => ({ body: `[${' '.repeat(MAX_SNAPSHOT_BYTES)}]` }), 413, 'too-large'],
      [() => ({ signature: null }), 401, 'signature'],
      [() => ({ signature: `v1=${'0'.repeat(64)}` }), 401, 'signature'],
      [() => ({ secret: 'whsec_'.padEnd(43, 'c') }), 401, 'signature'],
      // Signed rightly, but five minutes and a second old, or as far ahead.
      [(when) => ({ timestamp: String(when / 1000 - 301) }), 401, 'clock'],
      [(when) => ({ timestamp: String(when / 1000 + 301) }), 401, 'clock'],
    ];
    for (const [i, [p, status, reason]] of cases.entries()) {
      const when = at + (i + 1) * 1000;
      const res = await push('refused', { body: '{"price":9}', at: when, ...p(when) });
      expect(res.status, reason).toBe(status);
      expect(await o.scope.dataSources.get('refused')).toMatchObject({ failures: i + 1, lastError: reason, pushRefusedAt: when });
    }
    expect(await o.scope.dataSources.snapshot('refused')).toEqual(good);
    expect(sent).toHaveLength(told);
    // The next good push clears it.
    expect((await push('refused', { body: '{"price":2}', at: at + 60_000 })).status).toBe(202);
    expect(await o.scope.dataSources.get('refused')).toMatchObject({ failures: 0, lastError: null });
  });

  it('refuses a push stamped more than 30 s ahead of the server, so a fast clock holds off on-time pushes for 30 s at most', async () => {
    const { push } = world();
    await addPushSource(o, 'fast', 'push');
    const at = NOW + 14_400_000;
    const ahead = await push('fast', { body: '{"price":1}', at, timestamp: String(at / 1000 + 31) });
    expect([ahead.status, await ahead.json()]).toEqual([
      401,
      { error: 'SignForge-Timestamp must be the Unix time in seconds, at most 300 s old and 30 s ahead' },
    ]);
    expect((await push('fast', { body: '{"price":2}', at, timestamp: String(at / 1000 + 30) })).status).toBe(202);
    expect((await push('fast', { body: '{"price":3}', at: at + 29_000 })).status).toBe(409);
    expect((await push('fast', { body: '{"price":4}', at: at + 30_000 })).status).toBe(202);
    expect(JSON.parse((await o.scope.dataSources.snapshot('fast'))!.dataJson)).toEqual({ price: 4 });
  });

  it('keeps the newer of two pushes in flight together, whichever saves last: the older is refused with 409', async () => {
    await addPushSource(o, 'raced', 'push');
    const at = NOW + 18_000_000;
    const { db, held, release } = holding('save');
    // The older push claims its second, then waits to save while the newer one is taken and saved.
    const older = world(() => true, db).push('raced', { body: '{"price":1}', at });
    await held;
    expect((await world().push('raced', { body: '{"price":2}', at: at + 1000 })).status).toBe(202);
    release();
    const res = await older;
    expect([res.status, await res.json()]).toEqual([409, { error: 'SignForge-Timestamp must not be older than the last push taken' }]);
    expect(JSON.parse((await o.scope.dataSources.snapshot('raced'))!.dataJson)).toEqual({ price: 2 });
    // A lost race is harmless while the newer data is on screens: the source is not shown as failing.
    expect(await o.scope.dataSources.get('raced')).toMatchObject({ failures: 0, lastError: null });
  });

  it('orders a push after one saved while it waited to claim: the newer data stays, even when it repeats what was held before', async () => {
    await addPushSource(o, 'claimed', 'push');
    const at = NOW + 25_200_000;
    expect((await world().push('claimed', { body: '{"price":1}', at })).status).toBe(202);
    const { db, held, release } = holding('claim');
    // The newer push, of the data the source holds, waits to claim while an older push of other data is taken whole.
    const newer = world(() => true, db).push('claimed', { body: '{"price":1}', at: at + 2000 });
    await held;
    expect((await world().push('claimed', { body: '{"price":2}', at: at + 1000 })).status).toBe(202);
    release();
    expect((await newer).status).toBe(202);
    expect(JSON.parse((await o.scope.dataSources.snapshot('claimed'))!.dataJson)).toEqual({ price: 1 });
  });

  it("is a 404 like an unknown id for this org's token on another org's source id, which keeps its own token", async () => {
    // Both orgs have `till`: this org's token opens only this org's, and the other's opens only theirs.
    const { push } = world();
    const theirs = await stateOf(other, SRC);
    const res = await push(SRC, { token: TOKEN, body: menu([{ Item: 'Mine', Price: '1' }]), at: NOW + 60_000 });
    expect(res.status).toBe(202);
    expect(await stateOf(other, SRC)).toEqual(theirs);
    expect((await push(SRC, { token: 'tok_'.padEnd(43, 'z'), body: menu([{ Item: 'Theirs', Price: '1' }]) })).status).toBe(202);
    expect(JSON.parse((await other.scope.dataSources.snapshot(SRC))!.dataJson)).toMatchObject({ rows: [['Theirs', '1']] });
  });

  it('refuses with 409 a push signed earlier than the last one taken, keeping its snapshot and nudging no one: a replay cannot roll it back', async () => {
    const { push, sent } = world();
    await addPushSource(o, 'replayed', 'push');
    const a = { body: '{"price":1}', at: NOW + 7_200_000 };
    expect((await push('replayed', a)).status).toBe(202);
    const latest = { body: '{"price":2}', at: a.at + 60_000 };
    const taken = await push('replayed', latest);
    expect(taken.status).toBe(202);
    const before = await stateOf(o, 'replayed');
    const told = sent.length;
    // The first request again, its signature still good and inside the window.
    const res = await push('replayed', { ...a, at: a.at + 120_000, timestamp: String(a.at / 1000) });
    expect([res.status, await res.json()]).toEqual([409, { error: 'SignForge-Timestamp must not be older than the last push taken' }]);
    // Not recorded either: a late retry is as harmless as a replay while the newer data is on screens.
    expect(await stateOf(o, 'replayed')).toEqual(before);
    // The latest again, as a sender retries it after a timeout: taken, the same version, and only its check time moves.
    const again = await push('replayed', { ...latest, at: a.at + 120_000, timestamp: String(latest.at / 1000) });
    expect([again.status, await again.json()]).toEqual([202, await taken.json()]);
    expect(await o.scope.dataSources.snapshot('replayed')).toEqual({ ...before.snapshot, checkedAt: a.at + 120_000 });
    expect(JSON.parse(before.snapshot!.dataJson)).toEqual({ price: 2 });
    expect(sent).toHaveLength(told);
  });

  it('takes each of a burst of pushes signed in one second, keeping the last', async () => {
    const { push } = world();
    await addPushSource(o, 'burst', 'push');
    const at = NOW + 9_000_000;
    for (const [i, price] of [1, 2, 3].entries()) expect((await push('burst', { body: `{"price":${price}}`, at: at + i * 100 })).status).toBe(202);
    expect(JSON.parse((await o.scope.dataSources.snapshot('burst'))!.dataJson)).toEqual({ price: 3 });
  });

  it('counts pushes per source once the token is known, and refuses one over the limit with Retry-After, recording it once a minute', async () => {
    const { push, limited } = world(() => false);
    await push('nope');
    expect(limited).toEqual([]);
    await addPushSource(o, 'limited', 'push');
    const before = await o.scope.dataSources.snapshot('limited');
    const at = NOW + 21_600_000;
    const res = await push('limited', { at });
    expect([res.status, res.headers.get('retry-after')]).toEqual([429, '60']);
    expect(limited).toEqual([`${o.orgId}/limited`]);
    expect(await o.scope.dataSources.get('limited')).toMatchObject({ failures: 1, lastError: 'rate-limited', pushRefusedAt: at });
    // A sender over the limit makes no write a request: the next refusal is recorded a minute on.
    expect((await push('limited', { at: at + 59_000 })).status).toBe(429);
    expect(await o.scope.dataSources.get('limited')).toMatchObject({ failures: 1, pushRefusedAt: at });
    expect((await push('limited', { at: at + 60_000 })).status).toBe(429);
    expect(await o.scope.dataSources.get('limited')).toMatchObject({ failures: 2, pushRefusedAt: at + 60_000 });
    expect(await o.scope.dataSources.snapshot('limited')).toEqual(before);
  });

  it('records a refusal over the limit only a minute after the last refusal, whatever got through between them', async () => {
    let allow = false;
    const { push } = world(() => allow);
    await addPushSource(o, 'interleaved', 'push');
    const at = NOW + 28_800_000;
    const state = async () => o.scope.dataSources.get('interleaved');
    expect((await push('interleaved', { at })).status).toBe(429);
    expect(await state()).toMatchObject({ failures: 1, lastError: 'rate-limited', pushRefusedAt: at });
    // A good push gets through, then the sender is over the limit again within the minute: not recorded.
    allow = true;
    expect((await push('interleaved', { body: '{"price":1}', at: at + 10_000 })).status).toBe(202);
    allow = false;
    expect((await push('interleaved', { at: at + 20_000 })).status).toBe(429);
    expect(await state()).toMatchObject({ failures: 0, lastError: null, pushRefusedAt: at });
    // Another refusal gets through and is recorded; a 429 within a minute of it is not.
    allow = true;
    expect((await push('interleaved', { at: at + 30_000, signature: null })).status).toBe(401);
    allow = false;
    expect((await push('interleaved', { at: at + 40_000 })).status).toBe(429);
    expect(await state()).toMatchObject({ failures: 1, lastError: 'signature', pushRefusedAt: at + 30_000 });
    expect((await push('interleaved', { at: at + 90_000 })).status).toBe(429);
    expect(await state()).toMatchObject({ failures: 2, lastError: 'rate-limited', pushRefusedAt: at + 90_000 });
  });

  it('is routed at POST /v1/ingest/<id>', async () => {
    const res = await exports.default.fetch('https://api.test/v1/ingest/nope', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect([res.status, await res.json()]).toEqual([404, { error: 'no such push source' }]);
  });
});

describe('the nudge', () => {
  it("tells the org's screens of a changed snapshot at once, then at most once every 10 s, and not of the same data", async () => {
    const { push, sent } = world();
    // A source of its own, so no earlier push's nudge counts.
    await addPushSource(o, 'nudged', 'push');
    const at = NOW + 3_600_000;
    const delays = async (body: string, t: number, savedAt = t) => {
      sent.length = 0;
      expect((await push('nudged', { body, at: t, savedAt })).status).toBe(202);
      return sent.map((m) => m.delaySeconds ?? 0);
    };
    expect(await delays('1', at)).toEqual([0]);
    expect(sent[0]?.body).toEqual({ screens: [{ screenId: o.screen, manifestId: 'm-push' }], source: { orgId: o.orgId, id: 'nudged' } });
    // 3 s on: one nudge when the gap ends, 7 s later.
    expect(await delays('2', at + 3_000)).toEqual([7]);
    // Another before it: that nudge comes after this push was saved.
    expect(await delays('3', at + 5_000)).toEqual([]);
    expect(await delays('3', at + 30_000)).toEqual([]);
    expect(await delays('4', at + 31_000)).toEqual([0]);
    // One that arrives before a nudge falls due and is saved after it is sent gets a nudge of its own.
    expect(await delays('5', at + 34_000)).toEqual([7]);
    expect(await delays('6', at + 40_900, at + 41_100)).toEqual([10]);
  });

  it("tells only the screens whose desired manifest reads the source, and those in another org's message never", async () => {
    const none = { id: 'm-none', schema: MANIFEST_SCHEMA, files: {}, templates: {}, dataSources: {}, spots: {} };
    await env.BLOBS.put(
      manifestKey(o.orgId, 'scr_unbound', 'm-none'),
      JSON.stringify({ ...none, screen: { id: 'scr_unbound', name: 'Back', timezone: 'UTC', orientation: 'landscape' } }),
    );
    const told: string[] = [];
    const SCREENS = {
      idFromName: (name: string) => name,
      get: (name: string) => ({ manifest: async (id: string) => void told.push(`${name}:${id}`) }),
    } as unknown as Env['SCREENS'];
    const acked: string[] = [];
    const message = (orgId: string) => ({
      id: orgId,
      body: {
        screens: [
          { screenId: o.screen, manifestId: 'm-push' },
          { screenId: 'scr_unbound', manifestId: 'm-none' },
        ],
        source: { orgId, id: SRC },
      },
      ack: () => void acked.push(orgId),
      retry: () => {},
    });
    await deliverNotices({ messages: [message(o.orgId), message(other.orgId)] } as unknown as MessageBatch<PublishNotice>, { SCREENS, BLOBS: env.BLOBS });
    expect(told).toEqual([`${o.screen}:m-push`]);
    expect(acked.sort()).toEqual([o.orgId, other.orgId].sort());
  });
});
