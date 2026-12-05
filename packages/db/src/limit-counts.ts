/**
 * Counts by key in D1, for limits that must hold across Worker isolates and Cloudflare locations, which a rate limit
 * binding's per-location count does not. Each key's window starts at its first count and lasts `ms`; once it ends the
 * next count starts a new one. Keyed by what is limited, such as a claiming server's failed handoffs or one org's
 * forwarded misses, and owned by no org: a named exception to org isolation, as ./images-usage.ts is.
 */
import { lt, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as s from './schema';

const lc = s.limitCounts;

/** At most `limit` counts in a window of `ms`. */
export interface CountWindow {
  limit: number;
  ms: number;
}

/**
 * Counts one against `key` at `now` if its window has room, in one statement, so callers racing in any isolate cannot
 * take more than `limit` between them. When the window it was counted in ends, for `giveBackCount`; undefined when
 * refused, which counts nothing.
 */
export async function takeCount(d1: D1Database, key: string, { limit, ms }: CountWindow, now: number): Promise<number | undefined> {
  // A key's first count is an insert, which the statement's limit does not guard.
  if (limit <= 0) return undefined;
  // SQLite's SET reads the row as it was, so `count`'s CASE sees the old `resets_at`.
  const rows = await drizzle(d1).all<{ resetsAt: number }>(sql`INSERT INTO ${lc} (key, count, resets_at) VALUES (${key}, 1, ${now + ms})
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN resets_at <= ${now} THEN 1 ELSE count + 1 END,
      resets_at = CASE WHEN resets_at <= ${now} THEN ${now + ms} ELSE resets_at END
    WHERE resets_at <= ${now} OR count < ${limit}
    RETURNING resets_at AS resetsAt`);
  return rows[0]?.resetsAt;
}

/**
 * Gives back one count taken against `key` in the window ending `resetsAt`, so a caller can take before an outcome is
 * known and return the count once it is one that should not count. Only to that window: a count taken just before a
 * window ended never frees room in the next.
 */
export async function giveBackCount(d1: D1Database, key: string, resetsAt: number): Promise<void> {
  await drizzle(d1)
    .update(lc)
    .set({ count: sql`${lc.count} - 1` })
    .where(sql`${lc.key} = ${key} AND ${lc.resetsAt} = ${resetsAt} AND ${lc.count} > 0`);
}

/** Whether `key`'s window at `now` already holds `limit` counts. */
export async function countReached(d1: D1Database, key: string, { limit }: CountWindow, now: number): Promise<boolean> {
  const row = await drizzle(d1).select({ count: lc.count }).from(lc).where(sql`${lc.key} = ${key} AND ${lc.resetsAt} > ${now}`).get();
  return (row?.count ?? 0) >= limit;
}

/** Delete the counts whose windows ended before `now`, in one statement: a later take would start them again anyway. */
export async function expireLimitCounts(d1: D1Database, now: number): Promise<void> {
  await drizzle(d1).delete(lc).where(lt(lc.resetsAt, now));
}
