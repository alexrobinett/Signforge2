import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { claimDueDataSources, findPushSources } from '../src/index';
import { seedOrg, type SeededOrg } from '../src/testing';

let a: SeededOrg;
let b: SeededOrg;
beforeAll(async () => {
  a = await seedOrg(env.DB, 'org-poll-a');
  b = await seedOrg(env.DB, 'org-poll-b');
});

const NOW = 1_800_000_000_000;

describe('claimDueDataSources', () => {
  it('claims the sources due in every org and holds them for the lease', async () => {
    await a.scope.dataSources.update(a.dataSource, { nextPollAt: NOW - 10 });
    await b.scope.dataSources.update(b.dataSource, { nextPollAt: NOW - 20 });
    const late = await a.scope.dataSources.insert({ id: 'later', name: 'Later', format: 'rss', urlEncrypted: 'enc:l', refreshS: 300, nextPollAt: NOW + 1 });

    const claimed = await claimDueDataSources(env.DB, NOW, { limit: 10, leaseMs: 60_000, backoffMaxMs: 6 * 3_600_000 });
    const mine = claimed.filter((c) => c.orgId.startsWith('org-poll-')).sort((x, y) => x.orgId.localeCompare(y.orgId));
    expect(mine).toEqual([
      { orgId: 'org-poll-a', id: a.dataSource },
      { orgId: 'org-poll-b', id: b.dataSource },
    ]);
    // Held for the backoff a failure would get, 300 s doubled once, so a run that dies cannot retry it every lease.
    expect(await a.scope.dataSources.get(a.dataSource)).toMatchObject({ nextPollAt: NOW + 600_000 });
    expect(await a.scope.dataSources.get(late.id)).toMatchObject({ nextPollAt: NOW + 1 });
    // Claimed: a second run in the same minute does not fetch them again.
    expect(
      (await claimDueDataSources(env.DB, NOW, { limit: 10, leaseMs: 60_000, backoffMaxMs: 6 * 3_600_000 })).filter((c) => c.orgId.startsWith('org-poll-')),
    ).toEqual([]);
  });

  it('holds a failing source for its next backoff, at most the cap, and at least the lease', async () => {
    const claim = async (failures: number, refreshS: number, leaseMs = 60_000) => {
      await a.scope.dataSources.update(a.dataSource, { nextPollAt: NOW - 1, leasedUntil: null, failures, refreshS });
      await b.scope.dataSources.update(b.dataSource, { nextPollAt: NOW + 1 });
      await claimDueDataSources(env.DB, NOW, { limit: 10, leaseMs, backoffMaxMs: 6 * 3_600_000 });
      return ((await a.scope.dataSources.get(a.dataSource))?.nextPollAt ?? 0) - NOW;
    };
    expect(await claim(2, 300)).toBe(300_000 * 8);
    expect(await claim(9, 300)).toBe(6 * 3_600_000);
    expect(await claim(60, 86_400)).toBe(6 * 3_600_000);
    expect(await claim(0, 300, 20 * 60_000)).toBe(20 * 60_000);
  });

  it('claims at most the limit, the longest due first', async () => {
    await a.scope.dataSources.update(a.dataSource, { nextPollAt: 2, leasedUntil: null });
    await b.scope.dataSources.update(b.dataSource, { nextPollAt: 1, leasedUntil: null });
    expect(await claimDueDataSources(env.DB, NOW, { limit: 1, leaseMs: 60_000, backoffMaxMs: 6 * 3_600_000 })).toEqual([
      { orgId: 'org-poll-b', id: b.dataSource },
    ]);
  });
});

describe('push sources (#86)', () => {
  it('are never claimed for a poll, and an ingest finds them by id in any org, and no other format', async () => {
    await a.scope.dataSources.update(a.dataSource, { nextPollAt: NOW + 1 });
    await b.scope.dataSources.update(b.dataSource, { nextPollAt: NOW + 1 });
    await a.scope.dataSources.insert({ id: 'till', name: 'Till', format: 'push', urlEncrypted: 'sealed:a', refreshS: 300, nextPollAt: 0 });
    await b.scope.dataSources.insert({ id: 'till', name: 'Till', format: 'push-table', urlEncrypted: 'sealed:b', refreshS: 300, nextPollAt: 0 });
    await b.scope.dataSources.insert({ id: 'menu', name: 'Menu', format: 'json-table', urlEncrypted: 'enc:m', refreshS: 300, nextPollAt: NOW + 1 });

    const claimed = await claimDueDataSources(env.DB, NOW, { limit: 100, leaseMs: 60_000, backoffMaxMs: 6 * 3_600_000 });
    expect(claimed.filter((c) => c.orgId.startsWith('org-poll-'))).toEqual([]);
    const found = (await findPushSources(env.DB, 'till')).filter((r) => r.orgId.startsWith('org-poll-'));
    expect(found.sort((x, y) => x.orgId.localeCompare(y.orgId))).toEqual([
      { orgId: 'org-poll-a', id: 'till', credentialsSealed: 'sealed:a' },
      { orgId: 'org-poll-b', id: 'till', credentialsSealed: 'sealed:b' },
    ]);
    expect(await findPushSources(env.DB, 'menu')).toEqual([]);
    await a.scope.dataSources.delete('till');
    await b.scope.dataSources.delete('till');
    await b.scope.dataSources.delete('menu');
  });

  it("are found through the partial index data_sources_push_id, not a scan of every org's sources", async () => {
    // Any caller with a bearer token runs this lookup before a check: the query as sent must match the index's WHERE.
    const sent: { sql: string; params: unknown[] }[] = [];
    const recording = new Proxy(env.DB, {
      get: (db, key) =>
        key === 'prepare'
          ? (sql: string) => {
              const statement = db.prepare(sql);
              return new Proxy(statement, {
                get: (st, k) => (k === 'bind' ? (...params: unknown[]) => (sent.push({ sql, params }), st.bind(...params)) : Reflect.get(st, k, st)),
              });
            }
          : Reflect.get(db, key, db),
    });
    await findPushSources(recording, 'till');
    expect(sent).toHaveLength(1);
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sent[0]!.sql}`)
      .bind(...sent[0]!.params)
      .all<{ detail: string }>();
    expect(plan.results.map((r) => r.detail)).toEqual([expect.stringContaining('USING INDEX data_sources_push_id')]);
  });
});

describe('a poll saved', () => {
  it('writes a changed snapshot with the source, and an unchanged one only moves checkedAt', async () => {
    const o = a.scope;
    await o.dataSources.savePoll(a.dataSource, {
      source: { nextPollAt: NOW + 300_000, failures: 0, lastError: null, etag: '"e1"' },
      snapshot: { version: 'h2', fetchedAt: NOW, checkedAt: NOW, dataJson: '{"t":13}' },
    });
    expect(await o.dataSources.get(a.dataSource)).toMatchObject({ nextPollAt: NOW + 300_000, etag: '"e1"' });
    expect(await o.dataSources.snapshots([a.dataSource])).toEqual([
      { orgId: a.orgId, dataSourceId: a.dataSource, version: 'h2', fetchedAt: NOW, checkedAt: NOW, dataJson: '{"t":13}', format: 'json', refreshS: 300 },
    ]);

    await o.dataSources.savePoll(a.dataSource, { source: { nextPollAt: NOW + 600_000 }, checkedAt: NOW + 300_000 });
    expect(await o.dataSources.snapshots([a.dataSource])).toEqual([
      {
        orgId: a.orgId,
        dataSourceId: a.dataSource,
        version: 'h2',
        fetchedAt: NOW,
        checkedAt: NOW + 300_000,
        dataJson: '{"t":13}',
        format: 'json',
        refreshS: 300,
      },
    ]);
    // Without the data: what a list of sources needs.
    expect(await o.dataSources.checkedTimes([a.dataSource])).toEqual([{ dataSourceId: a.dataSource, checkedAt: NOW + 300_000 }]);
  });

  it("leaves the source's version alone, so a person's edit made meanwhile is not stale", async () => {
    const o = a.scope;
    const before = (await o.dataSources.get(a.dataSource))!;
    await o.dataSources.savePoll(a.dataSource, { source: { nextPollAt: NOW + 900_000, failures: 1, lastError: 'timeout' } });
    expect(await o.dataSources.get(a.dataSource)).toMatchObject({ nextPollAt: NOW + 900_000, failures: 1, rowVersion: before.rowVersion });
  });
});

describe('reading many sources', () => {
  it('reads snapshots and checked times for more sources than D1 binds in one statement', async () => {
    const o = a.scope;
    const { id } = await o.dataSources.insert({ id: 'many-sources', name: 'Many', format: 'json', urlEncrypted: 'enc:m', refreshS: 300, nextPollAt: NOW });
    await o.dataSources.putSnapshot(id, { version: 'm1', fetchedAt: NOW, checkedAt: NOW, dataJson: '{}' });
    const ids = [...Array.from({ length: 150 }, (_, i) => `missing-${i}`), id];

    expect((await o.dataSources.snapshots(ids)).map((r) => [r.dataSourceId, r.version])).toEqual([[id, 'm1']]);
    expect(await o.dataSources.checkedTimes(ids)).toEqual([{ dataSourceId: id, checkedAt: NOW }]);
  });
});

describe('storing a feed photo', () => {
  it("drops the source's validators in its own org only, leaving its schedule, failures and version", async () => {
    const url = 'https://photo.example/test.jpg';
    const hash = 'a'.repeat(64);
    const photoUrlsJson = JSON.stringify([url]);
    await a.scope.dataSources.update(a.dataSource, { format: 'rss', etag: '"a"', lastModified: 'Mon', nextPollAt: NOW + 5, failures: 2 });
    await b.scope.dataSources.update(b.dataSource, { format: 'rss', etag: '"b"', lastModified: 'Tue', photoUrlsJson });
    const before = (await a.scope.dataSources.get(a.dataSource))!;
    await a.scope.feedPhotos.put({ url, sourceId: a.dataSource, nextCheckAt: NOW });
    const validators = { etag: null, lastModified: null, validatedFrom: 'https://cdn.example/a.jpg' };
    await a.scope.feedPhotos.delivered(url, {
      result: 'reused',
      now: NOW,
      sourceId: a.dataSource,
      sourceSha256: hash,
      copy: { file: hash, thumb: hash },
      validators,
    });
    expect(await a.scope.dataSources.get(a.dataSource)).toMatchObject({
      etag: null,
      lastModified: null,
      nextPollAt: NOW + 5,
      failures: 2,
      rowVersion: before.rowVersion,
      photoGeneration: before.photoGeneration + 1,
    });
    expect(await b.scope.dataSources.get(b.dataSource)).toMatchObject({ etag: '"b"', lastModified: 'Tue' });
  });
});

describe('dataSources.stage.deleteUnbound', () => {
  it('deletes, with its snapshot, each source made before a time that no spot binds in its draft or its published version, checked when the batch runs', async () => {
    const o = await seedOrg(env.DB, 'org-unbound');
    const org = o.scope;
    const source = (id: string) => org.dataSources.insert({ id, name: id, format: 'json', urlEncrypted: `enc:${id}`, refreshS: 300 });
    const bind = (id: string) => JSON.stringify({ title: { source: id, path: 'title' } });
    for (const id of ['ub-draft', 'ub-published', 'ub-free', 'ub-late']) {
      await source(id);
      await env.DB.prepare('UPDATE data_sources SET created_at = ? WHERE id = ?')
        .bind(Date.now() - 3_600_000, id)
        .run();
    }
    // Made just now: kept, bound or not, until it is older than `madeBefore`.
    await source('ub-new');
    await org.dataSources.putSnapshot('ub-free', { version: 'v1', fetchedAt: NOW, checkedAt: NOW, dataJson: '{}' });
    // Published bound to ub-published, then the draft moved to ub-draft.
    await org.spots.update(o.templateSpot, { bindingsJson: bind('ub-published') });
    await org.commit(org.spots.stage.publish((await org.spots.get(o.templateSpot))!).writes);
    await org.spots.update(o.templateSpot, { bindingsJson: bind('ub-draft') });

    const cleanup = org.dataSources.stage.deleteUnbound(['ub-draft', 'ub-published', 'ub-free', 'ub-late', 'ub-new', b.dataSource], Date.now() - 60_000);
    // Bound between the look and the commit: it stays.
    await org.spots.update(o.imageSpot, { bindingsJson: bind('ub-late') });
    await org.commit(cleanup.writes);

    const left = new Set((await org.dataSources.list()).map((d) => d.id));
    expect(['ub-draft', 'ub-published', 'ub-late', 'ub-new'].every((id) => left.has(id))).toBe(true);
    expect(left.has('ub-free')).toBe(false);
    expect(await org.dataSources.snapshot('ub-free')).toBeUndefined();
    // Another org's id deletes nothing of theirs.
    expect(await b.scope.dataSources.get(b.dataSource)).toBeDefined();
  });
});

describe('dataSources.places', () => {
  const austin = { id: 'wxp-austin', name: 'Weather, Austin', url: 'https://api.open-meteo.com/v1/forecast?latitude=30.3', refreshS: 300 };

  it('makes a place source once, gives it the sources it stands in for now, and is never listed, got or bound as a source', async () => {
    const o = await seedOrg(env.DB, 'org-places');
    const org = o.scope;
    await org.commit(org.dataSources.places.stage.put([{ ...austin, for: ['weather-b', 'weather-a'] }]).writes);
    await org.commit(org.dataSources.places.stage.put([{ ...austin, for: ['weather-a'] }]).writes);

    expect(await org.dataSources.places.list()).toMatchObject([
      { id: 'wxp-austin', format: 'json', placeUrl: austin.url, placeForJson: '["weather-a"]', nextPollAt: 0, urlEncrypted: '' },
    ]);
    expect((await org.dataSources.list()).map((d) => d.id)).toEqual([o.dataSource]);
    expect(await org.dataSources.get('wxp-austin')).toBeUndefined();
    await expect(org.spots.update(o.templateSpot, { bindingsJson: JSON.stringify({ title: { source: 'wxp-austin', path: 'current.x' } }) })).rejects.toThrow(
      /data source wxp-austin/,
    );
    // The poller saves its polls as any source's.
    await org.dataSources.savePoll('wxp-austin', { source: { nextPollAt: NOW }, snapshot: { version: 'v1', fetchedAt: NOW, checkedAt: NOW, dataJson: '{}' } });
    expect(await org.dataSources.snapshots(['wxp-austin'])).toHaveLength(1);
  });

  it('never turns a source someone made into a place source', async () => {
    const o = await seedOrg(env.DB, 'org-places-made');
    const org = o.scope;
    await org.commit(org.dataSources.places.stage.put([{ ...austin, id: o.dataSource, for: [] }]).writes);
    expect(await org.dataSources.get(o.dataSource)).toMatchObject({ placeUrl: null, placeForJson: null });
  });

  it("prunes the place sources no screen's desired or previous manifest reads, with their snapshots, in its own org only", async () => {
    const o = await seedOrg(env.DB, 'org-places-prune');
    const other = await seedOrg(env.DB, 'org-places-prune-b');
    const org = o.scope;
    const put = (id: string) => org.dataSources.places.stage.put([{ ...austin, id, for: [] }]).writes;
    const desire = (manifest: string, places: string[]) => org.screens.stage.setDesiredManifest(o.screen, manifest.repeat(64), null, places).writes;
    await org.commit([...put('wxp-old'), ...put('wxp-before'), ...put('wxp-now'), ...desire('a', ['wxp-old']), ...desire('b', ['wxp-before'])]);
    await org.commit(desire('c', ['wxp-now']));
    await other.scope.commit(other.scope.dataSources.places.stage.put([{ ...austin, id: 'wxp-old', for: [] }]).writes);
    await org.dataSources.savePoll('wxp-old', { source: { nextPollAt: NOW }, snapshot: { version: 'v1', fetchedAt: NOW, checkedAt: NOW, dataJson: '{}' } });

    await org.commit(org.dataSources.places.stage.prune().writes);
    expect((await org.dataSources.places.list()).map((d) => d.id)).toEqual(['wxp-before', 'wxp-now']);
    expect(await org.dataSources.snapshots(['wxp-old'])).toEqual([]);
    // The same manifest made desired again leaves the one before as it was.
    await org.commit([...desire('c', ['wxp-now']), ...org.dataSources.places.stage.prune().writes]);
    expect((await org.dataSources.places.list()).map((d) => d.id)).toEqual(['wxp-before', 'wxp-now']);
    expect((await other.scope.dataSources.places.list()).map((d) => d.id)).toEqual(['wxp-old']);
    // A source someone made is never pruned.
    expect(await org.dataSources.get(o.dataSource)).toBeDefined();
  });
});
