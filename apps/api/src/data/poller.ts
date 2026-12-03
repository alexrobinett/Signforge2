/**
 * The data-source poller (docs/backend-plan.md, Data sources). A one-minute Cron Trigger claims
 * the sources that are due, in every org, and polls each: a guarded, conditional fetch
 * (./fetch.ts), converted by its format (`@signforge/feeds`), checked against the fields that
 * published spots bind to it by the rule a screen keeps a snapshot by (player-core's
 * `snapshotFit`), and written only when the data changed. Screens get the snapshots on their next
 * sync. A table (`csv`, `json-table`) that lacks a column a published spot maps fails
 * as `missing-column`, whatever else it fills: the person renamed or dropped a column. Whether a
 * news source's photos are shown counts what screens play as well (their desired manifests, an
 * `sf push`'s too, #481); its fit counts published spots alone, each screen checking its own.
 *
 * A place source (#241), which a publish makes for the screens at one place, is polled as any JSON source, from the
 * forecast URL it keeps in plain. No published spot binds it by its id, so only each screen checks its fit.
 *
 * A provider source (one with a connection) is read through its connection's adapter instead
 * (../connectors), in the adapter's format, which must be the source's: the provider's fixed hosts only, with the connection's grant, refreshed
 * first when it runs out within REFRESH_MARGIN_MS, or once when the provider refuses the access
 * token (../connectors/grants.ts). A refresh the provider refuses marks the connection `needs_reconnect`, and its sources
 * then fail as `needs-reconnect` without asking the provider again, until a person reconnects it.
 * Sources sharing a connection refresh it once per run.
 *
 * A provider's webhook (#89, ../connectors/square-webhook.ts) polls the sources it names at once (`pollNow`), and nudges
 * the screens of each whose snapshot changed, as a push does (./ingest.ts). A source is never polled by two at once:
 * each poll holds it (`leased_until`) for its backoff, and once saved for POLL_GAP_MS from its start, so a burst of webhooks
 * reads it once. A webhook for a source that is leased or within its gap makes it due instead: the cron polls it once
 * that ends, and the poll in progress, when it saves, leaves it due.
 *
 * A news (`rss`) source whose photos are active gives its first stories the org's copies of their
 * photos, and once its snapshot is saved (so a refused one costs no fetches), queues the ones it
 * has none of yet (./feed-photos.ts).
 *
 * Writes per poll: one row (the source's next poll) and, when the feed still says the same, the
 * snapshot's `checked_at`, or when it changed, the snapshot; for a provider source, also the
 * connection's grant when it was refreshed. A failure backs off, doubling the refresh interval
 * up to 6 hours, and keeps the last good snapshot.
 */
import { type Binding, canonicalJson, MAX_SNAPSHOT_BYTES, snapshotBytes } from '@signforge/contract';
import { claimDueDataSources, type DataSourceRow, type OrgScope, type PhotoBudget, scoped } from '@signforge/db';
import { FeedError, normaliseFeed, parseNews, sheetNotPublished } from '@signforge/feeds';
import {
  BACKOFF_MAX_MS,
  type BindingSpot,
  type BoundField,
  boundFields,
  hasBoundListImage,
  PLAYER_LOCALE,
  pollBackoffMs,
  snapshotFit,
} from '@signforge/player-core';
import { manifestSummary } from '../device/manifests';
import { queueNotices } from '../device/screens';
import { type ConnectorDeps, connectorDeps, workerFetch } from '../connectors';
import { ProviderError } from '../connectors/adapter';
import { GrantError, type Held, reader } from '../connectors/grants';
import { openFeedUrl } from './cipher';
import { FetchError, type FetchGuards, feedGuards, guardedFetch } from './fetch';
import {
  attachFeedPhotos,
  cfPhotoQueue,
  enqueueFeedPhotos,
  type PhotoPlan,
  type PhotoPoll,
  type PhotoQueue,
  photoBudget,
  planPhotoRecheck,
  sha256Hex,
  startPhotoPoll,
} from './feed-photos';

/**
 * Sources polled a run, sized for the Workers Paid plan (which Queues and Containers already need): 1,000 D1 queries and
 * 1,000 calls to Cloudflare services an invocation. Per source, at most seven D1 queries: an org load, a connection read,
 * a grant save, two calls for a refused second refresh, a poll save and its error-path lookup (an RSS source with photos
 * needs at most five); plus the one claim. 1 + 60 * 7 = 421 queries. Fetches, at most 12 a source: four hops of a
 * redirect chain, each its request and two DNS lookups; a provider source's refresh and two reads are fewer. 60 * 12 = 720,
 * and one queue send each makes 780, under 1,000 with room for the manifests an org's load reads. The one-minute cron
 * then polls 3,600 an hour, which 1,000 screens in 100 orgs need (an RSS source hourly, any other every 5 minutes).
 */
export const POLLS_PER_RUN = 60;
/**
 * How long a claimed source is held for its run at least: PER_HOST at a time, a host's sources go in turns of one fetch's
 * 5 seconds, so even a run whose every source is on one host (POLLS_PER_RUN / PER_HOST * 5 s = 150 s) ends within it. The
 * claim, the cron's or a webhook's, holds it for its next backoff when that is longer (`claimHeldUntil`, #733).
 */
const LEASE_MS = 3 * 60_000;
/** The least time between the starts of two polls of a source, however many webhooks ask (#89). */
const POLL_GAP_MS = 30_000;
/** Fetches in flight to one host at once (docs/backend-plan.md, Limits), or through one connection. */
const PER_HOST = 2;

/**
 * Why a poll failed, as `data_sources.last_error` records it: a guard's or a feed's category, or
 * `unfit`; for a provider source a provider's (../connectors/adapter.ts), or the connection's state.
 */
type PollError =
  | FetchError['code']
  | FeedError['code']
  | ProviderError['code']
  | GrantError['code']
  | 'unfit'
  | 'sheet-not-published'
  | 'missing-column'
  | 'sealed-url'
  | 'wrong-format';

/** Thrown for a poll that found something it may not store. */
class PollFailure extends Error {
  constructor(
    readonly code: PollError,
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

/** What one poll run reads with: the clock, the feed guards, the providers, and the grants this run refreshed. */
interface Run {
  env: Env;
  now: number;
  guards: FetchGuards;
  connectors: ConnectorDeps;
  photoQueue: PhotoQueue;
  /** The day's photo caps, from the environment, read once a run. */
  photoBudget: PhotoBudget;
  /** Per connection, the grant this run uses (and per connection again, `!` after its id, the one it refreshed after a refusal): shared by its sources. */
  grants: Map<string, Promise<Held>>;
  /** Per org, the fields published spots bind to each source (`snapshotFit` and photos), loaded in `pollInit` once per org per run. */
  boundByOrg: Map<string, Map<string, BoundField[]>>;
  /** Per org, the sources its screens' desired manifests show photos for (#481, #486): for whether photos are shown, never for fit. */
  playedByOrg: Map<string, Set<string>>;
  /** Per org, its screens' desired manifests, when a changed snapshot nudges them (`pollNow`); absent for the cron's run. */
  nudgeByOrg?: Map<string, { screenId: string; manifestId: string }[]>;
}

type Deps = { now?: number; guards?: FetchGuards; connectors?: ConnectorDeps; photoQueue?: PhotoQueue };

/** Run one poll pass at `now`. */
export async function pollDataSources(env: Env, deps: Deps = {}): Promise<void> {
  const now = deps.now ?? Date.now();
  // Read before any source is claimed: a bad setting fails the run with every source left due, none leased past its poll.
  const budget = photoBudget(env);
  const claimed = await claimDueDataSources(env.DB, now, { limit: POLLS_PER_RUN, leaseMs: LEASE_MS, backoffMaxMs: BACKOFF_MAX_MS });
  await pollClaimed(env, claimed, { ...deps, now }, budget, false);
}

/**
 * Poll `orgId`'s sources reading through `connectionId` now, for a webhook that says its account changed (#89), and nudge
 * the screens of each whose snapshot changed. They are leased first, as the cron's claim leases them; one leased or
 * within its gap is made due instead (`claimForConnection`). Claimed before it returns: how many were, and their polls.
 */
export async function pollNow(env: Env, orgId: string, connectionId: string, deps: Deps = {}): Promise<{ claimed: number; done: Promise<void> }> {
  const now = deps.now ?? Date.now();
  const budget = photoBudget(env);
  const ids = await scoped(env.DB, orgId).dataSources.claimForConnection(connectionId, now, { leaseMs: LEASE_MS, backoffMaxMs: BACKOFF_MAX_MS });
  const done = pollClaimed(
    env,
    ids.map((id) => ({ orgId, id })),
    { ...deps, now },
    budget,
    true,
  );
  return { claimed: ids.length, done };
}

async function pollClaimed(
  env: Env,
  claimed: readonly { orgId: string; id: string }[],
  { now = Date.now(), guards = feedGuards(env, workerFetch), connectors = connectorDeps(env), photoQueue = cfPhotoQueue(env.FEED_IMAGES) }: Deps,
  budget: PhotoBudget,
  nudge: boolean,
): Promise<void> {
  const pass: Run = {
    env,
    now,
    guards,
    connectors,
    photoQueue,
    photoBudget: budget,
    grants: new Map(),
    boundByOrg: new Map(),
    playedByOrg: new Map(),
    ...(nudge && { nudgeByOrg: new Map() }),
  };
  // Load each org's claimed sources, snapshot versions, and published bound spots in one D1 batch per org.
  const idsByOrg = new Map<string, string[]>();
  for (const { orgId, id } of claimed) {
    const list = idsByOrg.get(orgId) ?? [];
    list.push(id);
    idsByOrg.set(orgId, list);
  }
  const rowsByKey = new Map<string, { org: OrgScope; source: DataSourceRow; snapshotVersion: string | null }>();
  // One org's load failing (D1, or R2 for its manifests) skips that org's sources this run, never another org's: they stay
  // leased, and are polled again once the lease runs out. Never as "photos not shown", which would save a snapshot without
  // the photos a screen holds.
  const loads = await Promise.allSettled(
    [...idsByOrg].map(async ([orgId, ids]) => {
      const org = scoped(env.DB, orgId);
      const init = await org.dataSources.pollInit(ids);
      const bound = computeBoundFields(init.spots, init.locales);
      // What screens play counts too (#481): a manifest `sf push` uploaded has no published spot behind it. Each desired
      // manifest's photo sources were recorded when it became desired (#486). Only a screen whose are not known (made
      // desired before migration 0050, or by a path that records none) has its manifest read from R2, and only when a
      // claimed source's photos are on and nothing known shows them, by the rule sync and the blob route serve them by.
      const played = new Set(init.manifests.flatMap((m) => m.photoSources ?? []));
      const unknown = init.manifests.filter((m) => m.photoSources === null);
      const unshown = init.rows.some(
        ({ source }) => source.format === 'rss' && source.photos && !played.has(source.id) && !hasBoundListImage(bound.get(source.id) ?? []),
      );
      if (unshown && unknown.length) {
        const summaries = await Promise.all(unknown.map((m) => manifestSummary(env.BLOBS, orgId, m.screenId, m.manifestId)));
        for (const summary of summaries) for (const [sourceId, fields] of summary?.bound ?? []) if (hasBoundListImage(fields)) played.add(sourceId);
      }
      pass.boundByOrg.set(orgId, bound);
      pass.playedByOrg.set(orgId, played);
      pass.nudgeByOrg?.set(orgId, init.manifests);
      for (const item of init.rows) rowsByKey.set(`${orgId}:${item.source.id}`, { org, ...item });
    }),
  );
  for (const l of loads) if (l.status === 'rejected') console.error("[poller] an org's sources could not be loaded", l.reason);
  const hosts = new Map<string, Promise<void>[]>();
  const one = async ({ orgId, id }: { orgId: string; id: string }) => {
    const loaded = rowsByKey.get(`${orgId}:${id}`);
    // Deleted since it was claimed.
    if (!loaded) return;
    const { org, source: row, snapshotVersion } = loaded;
    // The feed URL, or a provider source's resource; a place source's forecast is stored in plain (#241).
    const url = row.placeUrl ?? (await openFeedUrl(env, { orgId, id }, row.urlEncrypted));
    const host = row.connectionId ? `connection:${row.connectionId}` : url ? new URL(url).hostname : '';
    // At most PER_HOST at a time per host: each waits for the one PER_HOST places ahead of it.
    const queue = hosts.get(host) ?? [];
    const ahead = queue[queue.length - PER_HOST];
    const run = (async () => {
      await ahead;
      await pollOne(pass, org, row, snapshotVersion, url);
    })();
    queue.push(run.catch(() => undefined));
    hosts.set(host, queue);
    await run;
  };
  const results = await Promise.allSettled(claimed.map(one));
  for (const r of results) if (r.status === 'rejected') console.error('[poller] a poll failed', r.reason);
}

async function pollOne(run: Run, org: OrgScope, row: DataSourceRow, snapshotVersion: string | null, locator: string | undefined): Promise<void> {
  const { now } = run;
  const nextPollAt = now + row.refreshS * 1000;
  const bound = run.boundByOrg.get(org.orgId)?.get(row.id) ?? [];
  const photo = startPhotoPoll(row, hasBoundListImage(bound) || !!run.playedByOrg.get(org.orgId)?.has(row.id), now);
  try {
    if (!locator) throw new PollFailure('sealed-url');
    const ok = { nextPollAt, leasedUntil: now + POLL_GAP_MS, failures: 0, lastError: null };
    const res = await read(run, org, row, locator, photo);
    if (res.status === 'not-modified') {
      const { held } = await org.dataSources.savePoll(row.id, {
        source: ok,
        claimedNextPollAt: row.nextPollAt,
        checkedAt: now,
        ...(photo ? { photos: { read: photo.read, hold: res.photos && { ...res.photos, budget: run.photoBudget } } } : {}),
      });
      await enqueueFeedPhotos(run.photoQueue, org.orgId, row.id, held);
      return;
    }
    const { data, photos } = res;
    if (snapshotBytes(data) > MAX_SNAPSHOT_BYTES) throw new PollFailure('too-large');
    const dataJson = canonicalJson(data);
    const version = await sha256Hex(new TextEncoder().encode(dataJson));
    const source = { ...ok, etag: res.etag, lastModified: res.lastModified };
    const snapshotChanged = snapshotVersion !== version;
    if (snapshotChanged) {
      const { refused } = snapshotFit(bound, data);
      if (refused) throw new PollFailure(refused);
    }
    const { held } = await org.dataSources.savePoll(row.id, {
      source,
      claimedNextPollAt: row.nextPollAt,
      ...(snapshotChanged ? { snapshot: { version, fetchedAt: now, checkedAt: now, dataJson } } : { checkedAt: now }),
      ...(photo
        ? { photos: { read: photo.read, stories: res.stories ? { version, urls: res.stories } : null, hold: photos && { ...photos, budget: run.photoBudget } } }
        : {}),
    });
    await enqueueFeedPhotos(run.photoQueue, org.orgId, row.id, held);
    const screens = run.nudgeByOrg?.get(org.orgId);
    if (snapshotChanged && screens) await nudgeScreens(run.env, org, row.id, screens, now);
  } catch (e) {
    if (!(e instanceof PollFailure || e instanceof FetchError || e instanceof FeedError || e instanceof ProviderError || e instanceof GrantError)) throw e;
    const failures = row.failures + 1;
    const backoff = pollBackoffMs(row.refreshS, failures);
    await org.dataSources.savePoll(row.id, {
      source: { nextPollAt: now + backoff, leasedUntil: now + POLL_GAP_MS, failures, lastError: e.code },
      claimedNextPollAt: row.nextPollAt,
      ...(photo ? { photos: { read: photo.read } } : {}),
    });
  }
}

/** `photos`: a news source's photo URLs to queue once its snapshot is saved (or confirmed on 304). */
type Read =
  | { status: 'not-modified'; photos?: PhotoPlan }
  | {
      status: 'ok';
      data: unknown;
      etag: string | null;
      lastModified: string | null;
      stories?: (string | null)[];
      photos?: PhotoPlan;
    };

/** What the source says now: a feed fetched through the guards and converted, or a provider's resource through its adapter. */
async function read(run: Run, org: OrgScope, row: DataSourceRow, locator: string, photo: PhotoPoll | undefined): Promise<Read> {
  const { format } = row;
  if (row.connectionId) return { status: 'ok', data: await providerData(run, org, row, row.connectionId, locator), etag: null, lastModified: null };
  // `claimDueDataSources` never claims one: they are pushed (./ingest.ts).
  if (format === 'push' || format === 'push-table') throw new Error(`a ${format} source is not polled`);
  // A calendar's events depend on the time as well as the feed (past events drop out), so it is fetched whole every time.
  // An RSS source reads whole whenever Feed photos says its next poll cannot take a 304.
  const skipValidators = format === 'ical' || Boolean(photo?.read.readWhole);
  const validators = skipValidators ? {} : { etag: row.etag, lastModified: row.lastModified };
  const res = await guardedFetch(locator, validators, run.guards).catch((e: unknown) => {
    // Google refusing a sheet's CSV is the sheet not published, which its owner can change (#85).
    if (format === 'csv' && e instanceof FetchError && sheetNotPublished(locator, e)) throw new PollFailure('sheet-not-published', { cause: e });
    throw e;
  });
  if (res.status === 'not-modified') {
    const photos = photo ? await planPhotoRecheck(org, photo, run.now) : undefined;
    return photos ? { status: 'not-modified', photos } : res;
  }
  const validated = { etag: res.etag, lastModified: res.lastModified };
  if (photo?.shown) {
    // The feed's URL, which a photo's relative link resolves against last.
    const { data, stories, toQueue } = await attachFeedPhotos(org, parseNews(res.body, { url: locator }), run.now);
    return { status: 'ok', data, ...validated, stories, photos: toQueue };
  }
  return { status: 'ok', data: convert(format, row, res.body, run.now), ...validated };
}

/** A provider resource's data, read with the connection's grant (../connectors/grants.ts), shared by the run's sources. */
async function providerData(run: Run, org: OrgScope, row: DataSourceRow, connectionId: string, resource: string): Promise<unknown> {
  const r = reader(run.env, run.connectors, org, await org.connections.get(connectionId), run.now, run.grants);
  // Made with another format (an agent's mistake): its spots would read one shape and get another.
  if (r.adapter.format !== row.format) throw new PollFailure('wrong-format');
  const at = { now: run.now, horizonDays: row.horizonDays };
  return (await r.read((grant) => r.adapter.fetch(resource, grant, r.http, at))).data;
}

/** The feed body as a snapshot's data, by the source's format. */
function convert(
  format: Exclude<DataSourceRow['format'], 'push' | 'push-table'>,
  { horizonDays, rowsPath }: DataSourceRow,
  body: string,
  now: number,
): unknown {
  switch (format) {
    case 'json':
      try {
        return JSON.parse(body);
      } catch (e) {
        throw new PollFailure('malformed', { cause: e });
      }
    case 'ical':
      return normaliseFeed('ical', body, { now: new Date(now), ...(horizonDays ? { horizonDays } : {}) });
    case 'rss':
      // Photos off: no image is looked for, and none named.
      return normaliseFeed('rss', body);
    case 'csv':
    case 'json-table':
      return normaliseFeed(format, body, rowsPath ? { rowsPath } : {});
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * The fields published spots bind to each source in an org (drafts do not count: screens play what
 * was published), in each locale the org's screens play in, so the poller refuses only what no
 * screen would keep; each screen checks again in its own (`snapshotFit`).
 */
export function computeBoundFields(
  rows: readonly { id: string; publishedJson: string; manifestJson: string | null }[],
  locales: readonly (string | null)[],
): Map<string, BoundField[]> {
  const spots: BindingSpot[] = [];
  for (const row of rows) {
    const spot: unknown = JSON.parse(row.publishedJson);
    if (!isObject(spot) || spot.kind !== 'template' || typeof spot.bindingsJson !== 'string' || typeof spot.templateVersionId !== 'string') continue;
    // Written by the spot tools, which checked them.
    const bindings: Record<string, Binding> = JSON.parse(spot.bindingsJson);
    const manifest: unknown = row.manifestJson ? JSON.parse(row.manifestJson) : undefined;
    spots.push({ id: row.id, fields: isObject(manifest) ? manifest.fields : undefined, bindings });
  }
  if (!spots.length) return new Map<string, BoundField[]>();
  return boundFields(spots, [...new Set(locales.map((l) => l ?? PLAYER_LOCALE))]);
}

/**
 * Tell the screens whose desired manifest reads source `id` to sync: now, or when the last nudge's gap ends (a push, #86,
 * ./ingest.ts; a webhook's poll, #89).
 */
export async function nudgeScreens(
  env: Pick<Env, 'ORGS' | 'PUBLISH_NOTICES'>,
  org: OrgScope,
  id: string,
  screens: readonly { screenId: string; manifestId: string }[],
  now: number,
) {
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
