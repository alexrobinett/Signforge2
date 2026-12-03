/**
 * Template submissions across orgs (M4-14): one queued after its commit is built by the API's queue, which settles it.
 * A send that failed after the commit, or a queue that lost the message, would leave it building for good; its sender
 * reads it until it ends, so the sweep refuses it once no delivery can still be running. It reads no row and names no org.
 */
import { and, eq, lt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { templateSubmissions as ts } from './schema';

/**
 * Past this, no delivery of a submission is running: the queue's four, each a build and a check of up to two minutes
 * (apps/api/src/template-builds.ts and template-check.ts), a minute apart, end within 20.
 */
export const SUBMISSION_BUILD_MS = 30 * 60_000;

/** Refuse every submission still building `SUBMISSION_BUILD_MS` after it was sent, its sources dropped. How many. */
export async function refuseStuckSubmissions(d1: D1Database, now: number): Promise<number> {
  const result = await drizzle(d1)
    .update(ts)
    .set({ status: 'refused', problemsJson: JSON.stringify(['its build did not finish; submit it again']), sourcesJson: null, updatedAt: now })
    .where(and(eq(ts.status, 'building'), lt(ts.createdAt, now - SUBMISSION_BUILD_MS)))
    .run();
  return result.meta.changes;
}
