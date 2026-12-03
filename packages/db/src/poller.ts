/**
 * The lookups made before the org is known: which sources the data-source poller should read,
 * which push sources (#86) an ingest names, and which connections a provider's webhook names (#89). Each returns a source's org and id (and a push source's
 * sealed credentials, which only its own org's key and id open), and nothing else; the rest goes
 * through `scoped(db, orgId)` with the org this returns.
 */
import { and, eq, isNotNull, ne, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as s from './schema';

/**
 * Until when a claim at `now` holds a source, both its next poll and its lease: as long as its next failure would back it
 * off (its refresh doubled once more than it has failed, at most `backoffMaxMs`), and at least `leaseMs`. A poll that is
 * saved sets its own next time and gap; a run that dies before saving (an isolate out of memory) leaves the source held
 * for that backoff, so a source that kills the run is not retried every lease, nor sooner by a webhook's event (#733).
 */
export function claimHeldUntil(now: number, { leaseMs, backoffMaxMs }: { leaseMs: number; backoffMaxMs: number }) {
  const t = s.dataSources;
  // The doubling stops at 2^20, past any refresh's 6-hour cap, so the shift never overflows.
  const backoff = sql`MIN(${sql.identifier(t.refreshS.name)} * 1000 * (1 << MIN(${sql.identifier(t.failures.name)} + 1, 20)), ${backoffMaxMs})`;
  return sql`${now} + MAX(${leaseMs}, ${backoff})`;
}

/**
 * Claim up to `limit` sources whose `next_poll_at` has come, the longest due first (returned in no
 * order), by holding them (`claimHeldUntil`): a run that overlaps this one does not fetch them too. A source whose
 * `leased_until` has not come (a poll is running, or a saved one's gap lasts, #89) waits for it. One statement, so two
 * runs cannot claim the same source.
 *
 * It reads every org's sources (no index leads with `next_poll_at`, as tenant indexes lead with
 * the org): 10 per org that people make, so about 10,000 rows a minute at 1,000 orgs, well inside
 * D1's reads. Place sources (#241) are not capped: one per city and forecast setting (units,
 * variables, refresh) that a screen's desired or previous manifest reads, so at most two per
 * screen and forecast setting its weather spots use, and in practice about one per city.
 */
export async function claimDueDataSources(
  d1: D1Database,
  now: number,
  { limit, leaseMs, backoffMaxMs }: { limit: number; leaseMs: number; backoffMaxMs: number },
) {
  const t = s.dataSources;
  // Pushed to (#86), never read.
  const pushFormats = sql`(${sql.join(
    s.PUSH_FORMATS.map((f) => sql`${f}`),
    sql`, `,
  )})`;
  const held = claimHeldUntil(now, { leaseMs, backoffMaxMs });
  const rows = await drizzle(d1).all<{ orgId: string; id: string }>(sql`
    UPDATE ${t} SET ${sql.identifier(t.nextPollAt.name)} = ${held}, ${sql.identifier(t.leasedUntil.name)} = ${held}
    WHERE (${sql.identifier(t.orgId.name)}, ${sql.identifier(t.id.name)}) IN (
      SELECT ${sql.identifier(t.orgId.name)}, ${sql.identifier(t.id.name)} FROM ${t}
      WHERE ${sql.identifier(t.nextPollAt.name)} <= ${now} AND ${sql.identifier(t.format.name)} NOT IN ${pushFormats}
        AND (${sql.identifier(t.leasedUntil.name)} IS NULL OR ${sql.identifier(t.leasedUntil.name)} <= ${now})
      ORDER BY ${sql.identifier(t.nextPollAt.name)} LIMIT ${limit})
    RETURNING ${sql.identifier(t.orgId.name)} AS orgId, ${sql.identifier(t.id.name)} AS id`);
  return rows;
}

/**
 * The push sources (#86) with this id, in any org: ids are unique only within an org, so the
 * caller tells them apart by the token each one's sealed credentials hold. Reads the partial index
 * `data_sources_push_id`, never another format's row.
 */
export async function findPushSources(d1: D1Database, id: string) {
  const t = s.dataSources;
  // Literals, as the index's WHERE has them: SQLite cannot match bound values to a partial index.
  return drizzle(d1)
    .select({ orgId: t.orgId, id: t.id, credentialsSealed: t.urlEncrypted })
    .from(t)
    .where(and(eq(t.id, id), sql`${t.format} IN ('push', 'push-table')`))
    .all();
}

/**
 * The active connections at `provider` to the account it calls `externalId` (Square's merchant id), in any org: one
 * account may be connected by several. Reads the index `connections_external_id`.
 */
export async function findConnections(d1: D1Database, provider: string, externalId: string) {
  const t = s.connections;
  return drizzle(d1)
    .select({ orgId: t.orgId, id: t.id })
    .from(t)
    .where(and(eq(t.provider, provider), eq(t.externalId, externalId), eq(t.status, 'active')))
    .all();
}

/**
 * Whether an active connection, in any org, holds a grant (sealed credentials) at `provider` for the account it calls
 * `externalId` (#89). Disconnecting asks once its own credentials are deleted (#733), so of two disconnecting at once
 * the later sees none and revokes the account's whole authorization; while one holds, it revokes its own token only. A
 * `needs_reconnect` connection's grant was refused, so it holds none. Says nothing of which connection or org.
 */
export async function othersHoldGrant(d1: D1Database, provider: string, externalId: string) {
  const t = s.connections;
  const other = await drizzle(d1)
    .select({ one: sql`1` })
    .from(t)
    .where(and(eq(t.provider, provider), eq(t.externalId, externalId), eq(t.status, 'active'), isNotNull(t.credentialsSealed)))
    .limit(1)
    .get();
  return other !== undefined;
}
