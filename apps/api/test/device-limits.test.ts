// Each screen's allowance on the credentialed device routes: DEVICE_SYNC_LIMIT for its syncs, DEVICE_LIMIT for every call.
import { MAX_HOUR_PLAYS, MAX_SYNC_PLAY_COUNTS, PLAY_COUNT_MAX_AGE_MS, type SyncRequest } from '@signforge/contract';
import { seedOrg, type SeededOrg } from '@signforge/db/testing';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mintCredential } from '../src/device/credential';
import { app } from '../src/index';
import { clockLimits, nextIp } from './client';
import { syncBody } from './sync-client';

const BASE = 'https://api.test/v1/device';
// The rate limits count on the tests' clock, so each test says which minute each call falls in.
const MINUTE = Date.parse('2026-11-20T12:00:00Z');
const HOUR_MS = 3_600_000;
const SYNCS = 60;
const FLOOD = SYNCS + 20;
const CALLS = 1200;

const bindings = clockLimits();

const call = async (path: string, credential: string, init: { body?: SyncRequest; ip?: string } = {}): Promise<Response> =>
  app.request(
    `${BASE}${path}`,
    {
      method: init.body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json', 'cf-connecting-ip': init.ip ?? nextIp() },
      ...(init.body && { body: JSON.stringify(init.body) }),
    },
    bindings,
    createExecutionContext(),
  );
const sync = (credential: string, body: SyncRequest = syncBody(), ip?: string) => call('/sync', credential, { body, ip });
const statuses = async (calls: Promise<Response>[]) => (await Promise.all(calls)).map((r) => r.status);
const tally = (codes: number[]) => Object.fromEntries([...new Set(codes)].map((c) => [c, codes.filter((x) => x === c).length]));

async function paired(seed: SeededOrg, screenId = seed.screen): Promise<string> {
  const { credential, secretHash } = await mintCredential(screenId);
  await seed.scope.screens.credentials.insert({ screenId, secretHash });
  return credential;
}

beforeEach(() => vi.setSystemTime(MINUTE));
afterEach(() => vi.useRealTimers());

describe('syncs', () => {
  it(`let one screen sync ${SYNCS} times a minute, all at once if it likes, then refuse it until the next minute`, async () => {
    const seed = await seedOrg(env.DB, 'limit-sync');
    const credential = await paired(seed);
    const other = await paired(seed, (await seed.scope.screens.insert({ name: 'Other', timezone: 'UTC', orientation: 'landscape' })).id);

    expect(tally(await statuses(Array.from({ length: SYNCS + 10 }, () => sync(credential))))).toEqual({ 200: SYNCS, 429: 10 });
    vi.setSystemTime(MINUTE + 59_999);
    const refused = await sync(credential);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(await refused.json()).toMatchObject({ error: 'rate_limited' });
    // Another screen of the org has its own allowance, and the screen's other calls their own.
    expect((await sync(other)).status).toBe(200);
    expect((await call('/player-release', credential)).status).toBe(200);
    vi.setSystemTime(MINUTE + 60_000);
    expect((await sync(credential)).status).toBe(200);
  });

  it('never refuse thirty screens behind one address syncing at the fastest pace the server sets, a nudge each besides', async () => {
    const seed = await seedOrg(env.DB, 'limit-shop');
    const ip = nextIp();
    const credentials = [await paired(seed)];
    for (let i = 1; i < 30; i++)
      credentials.push(await paired(seed, (await seed.scope.screens.insert({ name: `Till ${i}`, timezone: 'UTC', orientation: 'landscape' })).id));
    // Every 15 s (MORE_PHOTOS_SYNC_S) for a minute, and one sync a nudge brings.
    const codes: number[] = [];
    for (const at of [0, 15_000, 30_000, 45_000, 50_000]) {
      vi.setSystemTime(MINUTE + at);
      codes.push(...(await statuses(credentials.map((c) => sync(c, syncBody(), ip)))));
    }
    expect(tally(codes)).toEqual({ 200: 150 });
  });

  it('never refuse a screen whose four push sources each nudge it every 10 s, besides its own 15 s pace, minute after minute', async () => {
    const seed = await seedOrg(env.DB, 'limit-pushes');
    const credential = await paired(seed);
    // The org's object spaces each source's nudges NUDGE_GAP_MS (10 s) apart, per source, not per screen, and a
    // `manifest` message wakes the sync loop at once: four sources out of step, and the photo pace (MORE_PHOTOS_SYNC_S).
    const nudges = [0, 2_500, 5_000, 7_500].flatMap((offset) => Array.from({ length: 30 }, (_, i) => offset + i * 10_000));
    const paced = Array.from({ length: 20 }, (_, i) => i * 15_000 + 1_000);
    const codes: number[] = [];
    for (const at of [...nudges, ...paced].sort((x, y) => x - y)) {
      vi.setSystemTime(MINUTE + at);
      codes.push((await sync(credential)).status);
    }
    expect(tally(codes)).toEqual({ 200: 140 });
  });
});

describe('every credentialed call', () => {
  it(`counts toward ${CALLS} a minute per screen, and a refused credential toward nothing`, async () => {
    const seed = await seedOrg(env.DB, 'limit-calls');
    const credential = await paired(seed);
    const wrong = `${credential.slice(0, -4)}AAAA`;
    expect(tally(await statuses(Array.from({ length: 50 }, () => call('/manifest.json', wrong))))).toEqual({ 401: 50 });
    // Nothing is published to the screen: each is a 404, and counted.
    const codes: number[] = [];
    for (let i = 0; i < CALLS; i += 200) codes.push(...(await statuses(Array.from({ length: 200 }, () => call('/manifest.json', credential)))));
    expect(tally(codes)).toEqual({ 404: CALLS });
    vi.setSystemTime(MINUTE + 59_999);
    expect(await statuses([call('/manifest.json', credential), call('/player-release', credential), sync(credential)])).toEqual([429, 429, 429]);
    vi.setSystemTime(MINUTE + 60_000);
    expect(await statuses([call('/manifest.json', credential), sync(credential)])).toEqual([404, 200]);
  });
});

describe('one credential syncing as fast as it can', () => {
  const rows = async (orgId: string) =>
    (await env.DB.prepare('SELECT count(*) AS n, max(plays) AS most FROM play_counts WHERE org_id = ?').bind(orgId).first<{ n: number; most: number }>())!;
  const epochs = async (orgId: string) =>
    (await env.DB.prepare('SELECT count(*) AS n FROM sync_epochs WHERE org_id = ?').bind(orgId).first<{ n: number }>())!.n;
  const flood = async (credential: string, counts: (i: number) => SyncRequest['playCounts']) => {
    const codes: number[] = [];
    // A new epoch each time, so no batch is a repeat of another.
    for (let i = 0; i < FLOOD; i++) codes.push((await sync(credential, syncBody({ epoch: `epoch-${i}`, seq: 1, playCounts: counts(i) }))).status);
    return tally(codes);
  };

  it('writes nothing for spots that do not exist, hours long gone and impossible counts', async () => {
    const seed = await seedOrg(env.DB, 'limit-flood');
    const credential = await paired(seed);
    const start = Date.parse('2020-01-01T00:00Z');
    const junk = (i: number) =>
      Array.from({ length: MAX_SYNC_PLAY_COUNTS }, (_, j) => ({
        hour: `${new Date(start + (i * MAX_SYNC_PLAY_COUNTS + j) * HOUR_MS).toISOString().slice(0, 13)}:00Z`,
        spot: `nosuchspot${j % 7}`,
        plays: 1_000_000_000,
        ms: 1e15,
      }));
    // The seeded org has one count of its own.
    const before = await rows(seed.orgId);
    expect(await flood(credential, junk)).toEqual({ 200: SYNCS, 429: FLOOD - SYNCS });
    expect(await rows(seed.orgId)).toEqual(before);
    expect(await epochs(seed.orgId)).toBe(SYNCS);
  });

  it('writes at most one row per spot of the org and hour of the window, none past what an hour holds', async () => {
    const seed = await seedOrg(env.DB, 'limit-flood-spots');
    const credential = await paired(seed);
    const spots = [seed.templateSpot, seed.imageSpot];
    const hours = PLAY_COUNT_MAX_AGE_MS / HOUR_MS;
    const real = (i: number) =>
      Array.from({ length: MAX_SYNC_PLAY_COUNTS }, (_, j) => ({
        hour: `${new Date(MINUTE - (((i * MAX_SYNC_PLAY_COUNTS + j) >> 1) % hours) * HOUR_MS).toISOString().slice(0, 13)}:00Z`,
        spot: spots[j % 2]!,
        plays: MAX_HOUR_PLAYS,
        ms: 0,
      }));
    expect(await flood(credential, real)).toEqual({ 200: SYNCS, 429: FLOOD - SYNCS });
    const { n, most } = await rows(seed.orgId);
    expect(n).toBeLessThanOrEqual(spots.length * hours);
    expect(most).toBe(MAX_HOUR_PLAYS);
  });
});
