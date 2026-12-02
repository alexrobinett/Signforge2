/**
 * Pushes into a data source (#86, docs/backend-plan.md, Data sources): `POST /v1/ingest/<source id>`. A system
 * updates a `push` or `push-table` source at once, instead of a poll reading it. The request carries
 *
 * - `Authorization: Bearer <ingest token>`,
 * - `SignForge-Timestamp: <Unix seconds>`, at most `REPLAY_WINDOW_S` behind the server's clock and `MAX_AHEAD_S` ahead,
 *   and not older than the last push's (409 if older: a captured push sent again cannot roll back a newer one; one
 *   signed in the same second is taken, so a burst keeps its last push),
 * - `SignForge-Signature: v1=<hex HMAC-SHA256 of "<timestamp>.<body>" under the signing secret>`
 *   (the outgoing webhook's recipe, ../deliveries.ts),
 * - `Content-Type: application/json` and a body of at most `MAX_SNAPSHOT_BYTES`.
 *
 * The token and secret are the caller's (save_data_source), sealed together as the source's locator. A source
 * id is unique only within an org, so every push source with the id is tried, and the token picks one: a wrong
 * token, an unknown id and another org's id are the same 404. Each source then gets `INGEST_LIMIT`'s pushes a
 * minute. A push that fails any of these is refused with its snapshot kept.
 *
 * A signed push is then checked as a poll is: `push` kept as its JSON, `push-table` read as a `json-table`, and
 * refused when screens would not keep it (player-core's `snapshotFit` on what published spots bind). A kept one is
 * saved as a poll's is, unless a later push has claimed its timestamp meanwhile (409), and answered 202 with its
 * version, the `fetchedAt` screens order snapshots by.
 *
 * Every refusal after the token matched is recorded on the source (`failures`, `lastError`, `pushRefusedAt`) for the
 * Integrations page (#724); one before it writes nothing, so the page tells only the token's holder of it. A sender
 * over the limit is recorded at most once a minute, so its refusals stay as cheap as the limit meant them to be. An
 * older push's 409 is not recorded: a lost race or a late retry is harmless while the newer data is on screens.
 *
 * A changed snapshot nudges the screens whose desired manifest reads the source (the publish queue, ../publish.ts),
 * at most once every `NUDGE_GAP_MS` a source (../org-object.ts): a push within the gap waits for the next nudge.
 */
import { canonicalJson, MAX_SNAPSHOT_BYTES, snapshotBytes } from '@signforge/contract';
import { findPushSources, type OrgScope, scoped } from '@signforge/db';
import { FeedError, normaliseFeed } from '@signforge/feeds';
import { snapshotFit } from '@signforge/player-core';
import { boundedBytes } from '../body';
import { queueNotices } from '../device/screens';
import { openFeedUrl } from './cipher';
import { sha256Hex } from './feed-photos';
import { computeBoundFields } from './poller';

/** How far a push's timestamp may be behind the server's clock: an older one is a replay. */
const REPLAY_WINDOW_S = 300;
/**
 * How far a push's timestamp may be ahead of the server's clock. A push taken holds off every one signed earlier, so a
 * sender's clock running this fast delays its next on-time pushes by this much at most (#724). A clock kept by NTP is
 * within a second; 30 s also takes one left to drift for weeks, and is three of the nudge's 10 s gaps.
 */
const MAX_AHEAD_S = 30;

type IngestEnv = Pick<Env, 'DB' | 'DATA_SOURCE_KEY' | 'ENVIRONMENT' | 'INGEST_LIMIT' | 'ORGS' | 'PUBLISH_NOTICES'>;

/** A push source's locator, as save_data_source sealed it. */
interface PushCredentials {
  token: string;
  secret: string;
}

const encoder = new TextEncoder();

const refuse = (status: number, error: string, headers: Record<string, string> = {}) =>
  Response.json({ error }, { status, headers: { 'cache-control': 'no-store', ...headers } });

/** Whether two strings are equal, in time that tells nothing of where they differ or how long either is. */
async function same(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((v) => crypto.subtle.digest('SHA-256', encoder.encode(v))));
  return crypto.subtle.timingSafeEqual(x!, y!);
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The source the token opens, among the push sources with this id; undefined for none. */
async function sourceFor(env: IngestEnv, id: string, token: string): Promise<{ orgId: string; secret: string } | undefined> {
  for (const row of await findPushSources(env.DB, id)) {
    const sealed = await openFeedUrl(env, row, row.credentialsSealed);
    if (!sealed) continue;
    // Written by save_data_source.
    const credentials: PushCredentials = JSON.parse(sealed);
    if (await same(credentials.token, token)) return { orgId: row.orgId, secret: credentials.secret };
  }
  return undefined;
}

/** Why a signed push's content is refused, as `data_sources.last_error` records it. */
class Refused extends Error {
  constructor(
    readonly code: string,
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

/** Handle one push to source `id`, by the server's `clock`. */
export async function ingest(env: IngestEnv, request: Request, id: string, clock: () => number): Promise<Response> {
  const now = clock();
  const token = /^Bearer[ ]+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  const found = token === undefined ? undefined : await sourceFor(env, id, token);
  if (!found) return refuse(404, 'no such push source');
  const { orgId, secret } = found;
  const org = scoped(env.DB, orgId);
  const refused = async (code: string, status: number, error: string, headers: Record<string, string> = {}) => {
    await org.dataSources.refusePush(id, code, now, status === 429 ? now - 60_000 : undefined);
    return refuse(status, error, headers);
  };
  if (!(await env.INGEST_LIMIT.limit({ key: `${orgId}/${id}` })).success)
    return refused('rate-limited', 429, 'too many pushes; wait a minute', { 'retry-after': '60' });
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get('content-type') ?? '')) return refused('content-type', 415, 'the body must be application/json');
  const bytes = await boundedBytes(request, MAX_SNAPSHOT_BYTES);
  if (bytes === undefined) return refused('too-large', 413, `the body is over ${MAX_SNAPSHOT_BYTES} bytes`);
  const body = new TextDecoder().decode(bytes);

  const timestamp = request.headers.get('signforge-timestamp') ?? '';
  const ahead = Number(timestamp) - now / 1000;
  if (!/^\d{1,12}$/.test(timestamp) || ahead < -REPLAY_WINDOW_S || ahead > MAX_AHEAD_S)
    return refused('clock', 401, `SignForge-Timestamp must be the Unix time in seconds, at most ${REPLAY_WINDOW_S} s old and ${MAX_AHEAD_S} s ahead`);
  const signature = /^v1=([0-9a-f]{64})$/i.exec(request.headers.get('signforge-signature') ?? '')?.[1] ?? '';
  if (!(await same(signature.toLowerCase(), await hmacHex(secret, `${timestamp}.${body}`))))
    return refused('signature', 401, 'SignForge-Signature does not match the body and timestamp');

  const init = await org.dataSources.pollInit([id]);
  const row = init.rows[0]?.source;
  // Deleted since its credentials were read.
  if (!row) return refuse(404, 'no such push source');
  const older = () => refuse(409, 'SignForge-Timestamp must not be older than the last push taken');
  // The window alone would let a captured push be sent again within it, rolling back a newer one.
  const claimed = Number(timestamp);
  if (!(await org.dataSources.claimPush(id, claimed))) return older();
  // Read once claimed, so a push that claimed and saved before this one is what this one orders after.
  const previous = await org.dataSources.snapshot(id);
  try {
    const data = read(row.format, row.rowsPath, body);
    if (snapshotBytes(data) > MAX_SNAPSHOT_BYTES) throw new Refused('too-large');
    const dataJson = canonicalJson(data);
    const version = await sha256Hex(encoder.encode(dataJson));
    const ok = { nextPollAt: 0, failures: 0, lastError: null };
    if (previous?.version === version) {
      if (!(await org.dataSources.savePoll(id, { source: ok, checkedAt: now, claimed })).saved) return older();
      return Response.json({ version: previous.fetchedAt }, { status: 202 });
    }
    const fit = snapshotFit(computeBoundFields(init.spots, init.locales).get(id) ?? [], data);
    if (fit.refused) throw new Refused(fit.refused);
    // Screens take a snapshot newer than theirs: two pushes in one millisecond still order.
    const fetchedAt = Math.max(now, (previous?.fetchedAt ?? 0) + 1);
    if (!(await org.dataSources.savePoll(id, { source: ok, snapshot: { version, fetchedAt, checkedAt: now, dataJson }, claimed })).saved) return older();
    // Decided once saved, not on arrival: a nudge sent while this push was read and saved carried the old data.
    await nudge(env, org, id, init.manifests, clock());
    return Response.json({ version: fetchedAt }, { status: 202 });
  } catch (caught) {
    // A document nested past the stack's depth, which reading or measuring it recurses into, is malformed, not a 500.
    const e = caught instanceof RangeError ? new Refused('malformed', { cause: caught }) : caught;
    if (!(e instanceof Refused || e instanceof FeedError)) throw e;
    await org.dataSources.refusePush(id, e.code, now);
    return Response.json({ error: 'the data was refused; the last good copy stays', reason: e.code }, { status: 422 });
  }
}

/** A push's body as its snapshot's data, by the source's format. */
function read(format: string, rowsPath: string | null, body: string): unknown {
  if (format === 'push-table') return normaliseFeed('json-table', body, rowsPath ? { rowsPath } : {});
  try {
    return JSON.parse(body);
  } catch (e) {
    throw new Refused('malformed', { cause: e });
  }
}

/** Tell the screens whose desired manifest reads source `id` to sync: now, or when the last nudge's gap ends. */
async function nudge(env: IngestEnv, org: OrgScope, id: string, screens: readonly { screenId: string; manifestId: string }[], now: number) {
  if (!screens.length) return;
  const at = await env.ORGS.get(env.ORGS.idFromName(org.orgId)).nudgeAt(id, now);
  if (at === undefined) return;
  const delaySeconds = Math.ceil((at - now) / 1000);
  await queueNotices(
    env,
    screens.map(({ screenId, manifestId }) => ({ screenId, manifestId })),
    { source: { orgId: org.orgId, id }, ...(delaySeconds > 0 && { delaySeconds }) },
  );
}
