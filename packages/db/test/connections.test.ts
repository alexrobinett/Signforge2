// Connections (#83): an org's connected accounts, the OAuth authorizations its members started,
// and provider data sources naming a connection.
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { claimDueDataSources, findConnections, NotInOrgError, othersHoldGrant } from '../src/index';
import { seedTwoOrgs, type Seeded } from '../src/testing';

const NOW = Date.UTC(2026, 10, 18, 12);
let s: Seeded;

const pending = (stateHash: string, expiresAt = NOW + 600_000) => ({
  provider: 'fake',
  stateHash,
  verifierSealed: 'sealed-verifier',
  actorKind: 'user' as const,
  actorId: 'user-a',
  expiresAt,
});

beforeAll(async () => {
  s = await seedTwoOrgs(env.DB);
});

describe('an authorization', () => {
  it('is found by its state in its own org only, while it lasts', async () => {
    const a = s.a.scope.connections.authorizations;
    const row = await a.insert(pending('h-live'));
    await a.insert(pending('h-old', NOW - 1));
    expect(await a.byState('h-live', NOW)).toMatchObject({ id: row.id, orgId: s.a.orgId });
    expect(await a.byState('h-old', NOW)).toBeUndefined();
    expect(await s.b.scope.connections.authorizations.byState('h-live', NOW)).toBeUndefined();
  });

  it('is consumed once: a second finish of the same state fails its batch and writes nothing', async () => {
    const o = s.a.scope;
    const row = await o.connections.authorizations.insert(pending('h-once'));
    const first = o.connections.authorizations.stage.consume(row.id);
    const second = o.connections.authorizations.stage.consume(row.id);
    await o.commit(first.writes);
    const conn = o.connections.stage.insert({ provider: 'fake', nickname: 'X', account: 'x', scopesJson: '[]', status: 'active', createdBy: 'user-a' });
    await expect(o.commit([...second.writes, ...conn.writes])).rejects.toThrow();
    expect(await o.connections.get(conn.row.id)).toBeUndefined();
  });

  it('can only reconnect a connection of its own org', async () => {
    await expect(s.b.scope.connections.authorizations.insert({ ...pending('h-x'), connectionId: s.a.connection })).rejects.toThrow(NotInOrgError);
  });

  it('drops the expired ones', async () => {
    const a = s.b.scope.connections.authorizations;
    await a.insert(pending('h-b-old', NOW - 1));
    const live = await a.insert(pending('h-b-live'));
    await s.b.scope.commit(a.stage.deleteExpired(NOW).writes);
    expect(await a.byState('h-b-live', NOW)).toMatchObject({ id: live.id });
    expect((await a.list()).map((r) => r.stateHash)).toEqual(['h-b-live']);
  });
});

describe('a connection', () => {
  it('keeps a refreshed grant only over the one it was refreshed from', async () => {
    const c = s.a.scope.connections;
    const row = await c.insert({
      provider: 'fake',
      nickname: 'X',
      account: 'x',
      scopesJson: '[]',
      status: 'active',
      credentialsSealed: 'g1',
      createdBy: 'user-a',
    });
    expect(await c.saveGrant(row.id, 'g1', { credentialsSealed: 'g2', expiresAt: NOW })).toBe(true);
    // A refresh from the old grant, finishing after another: it does not overwrite.
    expect(await c.saveGrant(row.id, 'g1', { credentialsSealed: 'g3', expiresAt: NOW })).toBe(false);
    expect(await c.markNeedsReconnect(row.id, 'g1', 'invalid_grant')).toBe(false);
    expect(await c.get(row.id)).toMatchObject({ credentialsSealed: 'g2', status: 'active' });
    expect(await c.markNeedsReconnect(row.id, 'g2', 'invalid_grant')).toBe(true);
    expect(await c.get(row.id)).toMatchObject({ status: 'needs_reconnect', lastError: 'invalid_grant' });
    // Another org cannot touch it.
    expect(await s.b.scope.connections.saveGrant(row.id, 'g2', { credentialsSealed: 'g9', expiresAt: NOW })).toBe(false);
  });

  it('is active again once a refreshed grant is saved over one a racing run marked refused', async () => {
    const c = s.a.scope.connections;
    const row = await c.insert({
      provider: 'fake',
      nickname: 'X',
      account: 'x',
      scopesJson: '[]',
      status: 'active',
      credentialsSealed: 'r1',
      createdBy: 'user-a',
    });
    // The loser of a refresh race (its rotated-out token refused) marks it first; the winner then saves its grant.
    expect(await c.markNeedsReconnect(row.id, 'r1', 'invalid_grant')).toBe(true);
    expect(await c.saveGrant(row.id, 'r1', { credentialsSealed: 'r2', expiresAt: NOW })).toBe(true);
    expect(await c.get(row.id)).toMatchObject({ status: 'active', lastError: null, credentialsSealed: 'r2' });
  });

  it('is named by a data source of its own org only', async () => {
    const base = { name: 'Cal', format: 'json' as const, urlEncrypted: 'sealed', refreshS: 300 };
    await expect(s.b.scope.dataSources.insert({ ...base, id: 'cal-b', connectionId: s.a.connection })).rejects.toThrow(NotInOrgError);
    await expect(s.b.scope.dataSources.stage.insert({ ...base, id: 'cal-b', connectionId: s.a.connection })).rejects.toThrow(NotInOrgError);
    const own = await s.b.scope.dataSources.insert({ ...base, id: 'cal-b', connectionId: s.b.connection });
    expect(own).toMatchObject({ connectionId: s.b.connection });
    expect((await s.b.scope.dataSources.usingConnection(s.b.connection)).map((d) => d.id)).toEqual(['cal-b']);
    expect(await s.a.scope.dataSources.usingConnection(s.b.connection)).toEqual([]);
  });

  it("is found by the provider's id for its account in every org that connected it, while active (#89)", async () => {
    const conn = {
      provider: 'square',
      nickname: 'Square 1',
      account: 'Café',
      scopesJson: '[]',
      status: 'active' as const,
      createdBy: 'user-a',
      externalId: 'MERCHANT1',
    };
    const a = await s.a.scope.connections.insert(conn);
    const b = await s.b.scope.connections.insert(conn);
    await s.b.scope.connections.insert({ ...conn, status: 'needs_reconnect' });
    await s.a.scope.connections.insert({ ...conn, externalId: 'MERCHANT2' });
    expect(new Set(await findConnections(env.DB, 'square', 'MERCHANT1'))).toEqual(
      new Set([
        { orgId: s.a.orgId, id: a.id },
        { orgId: s.b.orgId, id: b.id },
      ]),
    );
    expect(await findConnections(env.DB, 'fake', 'MERCHANT1')).toEqual([]);
  });

  it('takes a webhook newer than the newest it took, never an older or the same one, and none while not active (#89)', async () => {
    const c = s.a.scope.connections;
    const row = await c.insert({
      provider: 'square',
      nickname: 'Square 1',
      account: 'Café',
      scopesJson: '[]',
      status: 'active',
      createdBy: 'user-a',
      externalId: 'M3',
    });
    expect(await c.claimEvent(row.id, 1_000)).toBe(true);
    expect(await c.claimEvent(row.id, 1_000)).toBe(false);
    expect(await c.claimEvent(row.id, 999)).toBe(false);
    expect(await c.claimEvent(row.id, 1_001)).toBe(true);
    expect(await s.b.scope.connections.claimEvent(row.id, 2_000)).toBe(false);
    const gone = await c.insert({ provider: 'square', nickname: 'Square 1', account: 'Café', scopesJson: '[]', status: 'disconnected', createdBy: 'user-a' });
    expect(await c.claimEvent(gone.id, 1_000)).toBe(false);
  });

  it("claims its own org's sources reading through it for a poll now, leased (#89)", async () => {
    const base = { name: 'Menu', format: 'json-table' as const, urlEncrypted: 'sealed', refreshS: 300, nextPollAt: 0 };
    await s.a.scope.dataSources.insert({ ...base, id: 'menu-a', connectionId: s.a.connection });
    expect(await s.a.scope.dataSources.claimForConnection(s.a.connection, NOW, { leaseMs: 60_000, backoffMaxMs: 3_600_000 })).toEqual(['menu-a']);
    // Held as its next failure would back it off: 300 s doubled once, longer than the lease.
    expect(await s.a.scope.dataSources.get('menu-a')).toMatchObject({ nextPollAt: NOW + 600_000, leasedUntil: NOW + 600_000 });
    expect(await s.b.scope.dataSources.claimForConnection(s.a.connection, NOW, { leaseMs: 60_000, backoffMaxMs: 3_600_000 })).toEqual([]);
  });

  it('claims no source while its lease or gap lasts, making it due instead, which the poll in progress keeps (#89)', async () => {
    const ds = s.a.scope.dataSources;
    const conn = await s.a.scope.connections.insert({
      provider: 'square',
      nickname: 'Square 1',
      account: 'Café',
      scopesJson: '[]',
      status: 'active',
      createdBy: 'user-a',
    });
    await ds.insert({ id: 'menu-lease', name: 'Menu', format: 'json-table', urlEncrypted: 'sealed', refreshS: 300, nextPollAt: 0, connectionId: conn.id });
    // The cron claims it, leasing it for a minute.
    expect((await claimDueDataSources(env.DB, NOW, { limit: 100, leaseMs: 60_000, backoffMaxMs: 3_600_000 })).map((c) => c.id)).toContain('menu-lease');
    const claimed = (await ds.get('menu-lease'))!.nextPollAt;
    // A webhook within the lease polls nothing, and leaves the source due.
    expect(await ds.claimForConnection(conn.id, NOW + 5_000, { leaseMs: 60_000, backoffMaxMs: 3_600_000 })).toEqual([]);
    expect((await ds.get('menu-lease'))?.nextPollAt).toBe(NOW + 5_000);
    // Nor does the cron, while the lease lasts.
    expect((await claimDueDataSources(env.DB, NOW + 10_000, { limit: 100, leaseMs: 60_000, backoffMaxMs: 3_600_000 })).map((c) => c.id)).not.toContain(
      'menu-lease',
    );
    // The poll in progress saves: the source stays due, held for its gap.
    await ds.savePoll('menu-lease', { source: { nextPollAt: NOW + 300_000, leasedUntil: NOW + 30_000, failures: 0 }, claimedNextPollAt: claimed });
    expect(await ds.get('menu-lease')).toMatchObject({ nextPollAt: NOW + 5_000, leasedUntil: NOW + 30_000 });
    expect(await ds.claimForConnection(conn.id, NOW + 20_000, { leaseMs: 60_000, backoffMaxMs: 3_600_000 })).toEqual([]);
    // Once the gap ends, the cron takes it.
    expect((await claimDueDataSources(env.DB, NOW + 30_000, { limit: 100, leaseMs: 60_000, backoffMaxMs: 3_600_000 })).map((c) => c.id)).toContain(
      'menu-lease',
    );
    // A poll whose source nobody made due meanwhile sets its next poll as it says.
    const next = (await ds.get('menu-lease'))!.nextPollAt;
    await ds.savePoll('menu-lease', { source: { nextPollAt: NOW + 330_000, leasedUntil: NOW + 60_000 }, claimedNextPollAt: next });
    expect((await ds.get('menu-lease'))?.nextPollAt).toBe(NOW + 330_000);
  });

  it('holds a source whose run died for its backoff, whichever claim took it and whatever webhooks came (#733)', async () => {
    const ds = s.a.scope.dataSources;
    const conn = await s.a.scope.connections.insert({
      provider: 'square',
      nickname: 'Square 1',
      account: 'Café',
      scopesJson: '[]',
      status: 'active',
      createdBy: 'user-a',
    });
    const lease = { leaseMs: 180_000, backoffMaxMs: 3_600_000 };
    const due = (at: number) => claimDueDataSources(env.DB, at, { limit: 100, ...lease }).then((c) => c.map((r) => r.id));
    // Failed once: its next failure backs it off 300 s doubled twice, 20 minutes, past the 3-minute lease.
    await ds.insert({
      id: 'menu-dead',
      name: 'Menu',
      format: 'json-table',
      urlEncrypted: 'sealed',
      refreshS: 300,
      nextPollAt: 0,
      failures: 1,
      connectionId: conn.id,
    });
    // The cron claims it, and its run dies before saving. A webhook within the run's lease makes it due.
    expect(await due(NOW)).toContain('menu-dead');
    expect(await ds.claimForConnection(conn.id, NOW + 60_000, lease)).toEqual([]);
    // Neither claim takes it once the lease ends, only once the backoff does.
    expect(await due(NOW + 180_000)).not.toContain('menu-dead');
    expect(await ds.claimForConnection(conn.id, NOW + 180_000, lease)).toEqual([]);
    expect(await due(NOW + 1_200_000)).toContain('menu-dead');
    // A webhook's claim, whose run dies, holds it for the backoff as the cron's does.
    expect(await ds.claimForConnection(conn.id, NOW + 2_400_000, lease)).toEqual(['menu-dead']);
    expect(await ds.claimForConnection(conn.id, NOW + 2_400_000 + 180_000, lease)).toEqual([]);
    expect(await due(NOW + 2_400_000 + 180_000)).not.toContain('menu-dead');
    expect(await ds.claimForConnection(conn.id, NOW + 2_400_000 + 1_200_000, lease)).toEqual(['menu-dead']);
  });

  it('says whether a connection, in any org, holds a live grant from an account, and nothing else (#89, #733)', async () => {
    const conn = {
      provider: 'square',
      nickname: 'Square 1',
      account: 'Café',
      scopesJson: '[]',
      status: 'active' as const,
      createdBy: 'user-a',
      externalId: 'M-HOLD',
    };
    expect(await othersHoldGrant(env.DB, 'square', 'M-HOLD')).toBe(false);
    // Disconnected, its credentials gone: it holds none.
    await s.b.scope.connections.insert({ ...conn, status: 'disconnected' });
    expect(await othersHoldGrant(env.DB, 'square', 'M-HOLD')).toBe(false);
    // Refused by the provider, its credentials kept until a person reconnects: the grant is dead, so it holds none.
    await s.a.scope.connections.insert({ ...conn, status: 'needs_reconnect', credentialsSealed: 'sealed-refused' });
    expect(await othersHoldGrant(env.DB, 'square', 'M-HOLD')).toBe(false);
    await s.b.scope.connections.insert({ ...conn, credentialsSealed: 'sealed-b' });
    expect(await othersHoldGrant(env.DB, 'square', 'M-HOLD')).toBe(true);
    expect(await othersHoldGrant(env.DB, 'fake', 'M-HOLD')).toBe(false);
  });
});
