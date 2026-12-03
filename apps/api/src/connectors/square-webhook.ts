/**
 * Square's webhooks (#89): `POST /v1/webhooks/square`, the notification URL of the application's webhook subscription,
 * for `catalog.version.updated` (ITEMS_READ) and `inventory.count.updated` (INVENTORY_READ). Checked against Square's
 * documentation (developer.squareup.com/docs/webhooks, API version 2026-11-18) on 2026-12-02.
 *
 * - Signed: `x-square-hmacsha256-signature` is the base64 HMAC-SHA256, under the subscription's signature key
 *   (`SQUARE_WEBHOOK_SIGNATURE_KEY`), of the notification URL followed by the raw body. The URL is the one this request
 *   came to, which is the one Square posted to. A request without it, or whose signature does not match, is refused
 *   (401), compared in constant time, before anything is read from it.
 * - Not replayed: `created_at` must be within `REPLAY_WINDOW_MS` of the server's clock, and newer than the newest event
 *   taken for the connection (`claimEvent`). Square sends an event more than once at times and in no set order; each
 *   one only says "read again", so one that is older than the newest taken has nothing to add: its change was made
 *   before that one's, which read after it. Square retries what is not answered 2xx for 24 hours, so a refused event is
 *   still answered 200 (`ignored`) and acts on nothing: the poll is the safety net.
 * - Then every active connection to the seller it names (`merchant_id`), in any org, claims its sources before the
 *   answer, which says how many (`polled`), and polls them after it (Square wants one within 10 seconds); the screens of
 *   each whose snapshot changed are nudged (../data/poller.ts `pollNow`).
 */
import { findConnections, scoped } from '@signforge/db';
import { boundedBytes } from '../body';
import { same } from '../data/ingest';

/** How far an event's `created_at` may be from the server's clock, either way: Square delivers within a minute, mostly. */
const REPLAY_WINDOW_MS = 5 * 60_000;
/** Square's events are a few kilobytes; an inventory event lists the counts that changed. */
const MAX_BODY_BYTES = 256 * 1024;
const READ_AGAIN = new Set(['catalog.version.updated', 'inventory.count.updated']);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const answer = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** The signature of the URL's bytes followed by the body's, exactly as sent: decoding first could change them. */
async function signature(key: string, url: string, body: Uint8Array): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const head = new TextEncoder().encode(url);
  const message = new Uint8Array(head.length + body.length);
  message.set(head);
  message.set(body, head.length);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', k, message))));
}

interface Hooks {
  now: number;
  /** Runs after the answer: the Worker's `waitUntil`. */
  later: (work: Promise<unknown>) => void;
  /** Claim `orgId`'s sources reading through `connectionId` and poll them (`pollNow`): how many it claimed, and the polls. */
  poll: (orgId: string, connectionId: string) => Promise<{ claimed: number; done: Promise<void> }>;
}

export async function squareWebhook(env: Pick<Env, 'DB' | 'SQUARE_WEBHOOK_SIGNATURE_KEY'>, request: Request, { now, later, poll }: Hooks): Promise<Response> {
  const key = env.SQUARE_WEBHOOK_SIGNATURE_KEY;
  if (!key) return answer(404, { error: 'Square webhooks are not set up here' });
  const bytes = await boundedBytes(request, MAX_BODY_BYTES);
  if (bytes === undefined) return answer(413, { error: `the body is over ${MAX_BODY_BYTES} bytes` });
  const signed = request.headers.get('x-square-hmacsha256-signature') ?? '';
  if (!(await same(signed, await signature(key, request.url, bytes)))) return answer(401, { error: 'x-square-hmacsha256-signature does not match' });

  let event: unknown;
  try {
    event = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return answer(400, { error: 'the body is not JSON' });
  }
  const { type, merchant_id, created_at } = isObj(event) ? event : {};
  const sentAt = typeof created_at === 'string' ? Date.parse(created_at) : Number.NaN;
  if (typeof type !== 'string' || typeof merchant_id !== 'string' || Number.isNaN(sentAt)) return answer(400, { error: 'not a Square event' });
  if (!READ_AGAIN.has(type)) return answer(200, { ignored: 'type' });
  if (Math.abs(now - sentAt) > REPLAY_WINDOW_MS) return answer(200, { ignored: 'stale' });

  let taken = 0;
  let polled = 0;
  for (const c of await findConnections(env.DB, 'square', merchant_id)) {
    if (!(await scoped(env.DB, c.orgId).connections.claimEvent(c.id, sentAt))) continue;
    taken++;
    const { claimed, done } = await poll(c.orgId, c.id);
    polled += claimed;
    later(done.catch((e: unknown) => console.error("[square-webhook] a connection's sources could not be polled", e)));
  }
  // `polled` counts the sources claimed: one leased or within its gap is made due instead, and counts none.
  return answer(200, taken ? { polled } : { ignored: 'replayed or unknown' });
}
