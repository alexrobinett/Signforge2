/**
 * Reading through a connection with its grant (docs/backend-plan.md, Connectors, Refresh and
 * failure), for the poller and for the setup's reads (list a connection's resources, read one
 * now): its state checked, its grant refreshed first when it runs out within REFRESH_MARGIN_MS,
 * and refreshed once more when the provider refuses an access token early. A refresh the
 * provider refuses marks the connection `needs_reconnect`, unless another reader refreshed it
 * meanwhile (a provider that rotates refresh tokens refuses the old one): then that grant is used.
 */
import type { OrgScope } from '@signforge/db';
import { type Grant, type ProviderAdapter, ProviderError, type ProviderFetch, providerFetch } from './adapter';
import type { ConnectorDeps } from './index';
import { openGrant, sealGrant } from './vault';

/** A grant running out sooner than this is refreshed before it is used: past a poll's own lease. */
export const REFRESH_MARGIN_MS = 5 * 60_000;

/** Why a connection cannot be read through now, as a source's `last_error` records it. */
export type GrantErrorCode = 'disconnected' | 'needs-reconnect' | 'provider-unavailable' | 'sealed-credentials';

export class GrantError extends Error {
  constructor(
    readonly code: GrantErrorCode,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = 'GrantError';
  }
}

/** A grant, and as it is stored: what a refresh of it is saved over. */
export interface Held {
  grant: Grant;
  sealed: string;
}

type ConnectionRow = NonNullable<Awaited<ReturnType<OrgScope['connections']['get']>>>;
type Connection = { orgId: string; id: string };

export interface Reader {
  adapter: ProviderAdapter;
  http: ProviderFetch;
  /** `use` with the connection's grant, and once more with a refreshed one if the provider refuses its access token. */
  read<T>(use: (grant: Grant) => Promise<T>): Promise<T>;
}

/**
 * A reader through `conn`, or a `GrantError` saying why there is none. `shared` holds, per
 * connection id (and per id again, `!` after it, for the refresh after a refusal), the grant
 * readers that share it use: the poller shares one per run, so sources sharing a connection
 * refresh it once.
 */
export function reader(
  env: Env,
  deps: ConnectorDeps,
  org: OrgScope,
  conn: ConnectionRow | undefined,
  now: number,
  shared = new Map<string, Promise<Held>>(),
): Reader {
  if (!conn?.credentialsSealed || conn.status === 'disconnected') throw new GrantError('disconnected');
  // Refused once already: asking again would only be refused again.
  if (conn.status === 'needs_reconnect') throw new GrantError('needs-reconnect');
  const adapter = deps.adapters.find((a) => a.provider === conn.provider);
  if (!adapter) throw new GrantError('provider-unavailable');
  const http = providerFetch(adapter, deps.fetch);
  const sealed = conn.credentialsSealed;
  const share = (key: string, make: () => Promise<Held>) => {
    let held = shared.get(key);
    if (!held) {
      held = make();
      shared.set(key, held);
    }
    return held;
  };
  const refreshed = async (from: Held, after?: ProviderError): Promise<Held> => {
    try {
      const grant = await adapter.refresh(from.grant, http, now, after);
      const resealed = await sealGrant(env, conn, grant);
      await org.connections.saveGrant(conn.id, from.sealed, { credentialsSealed: resealed, expiresAt: grant.expiresAt });
      return { grant, sealed: resealed };
    } catch (e) {
      if (!(e instanceof ProviderError && e.code === 'invalid_grant')) throw e;
      const current = await org.connections.get(conn.id);
      if (current?.status === 'active' && current.credentialsSealed && current.credentialsSealed !== from.sealed) {
        const other = await openGrant(env, current, current.credentialsSealed);
        if (other) return { grant: other, sealed: current.credentialsSealed };
      }
      await org.connections.markNeedsReconnect(conn.id, from.sealed, e.code);
      throw new GrantError('needs-reconnect', { cause: e });
    }
  };
  const usable = async (c: Connection): Promise<Held> => {
    const grant = await openGrant(env, c, sealed);
    // Sealed under another key (CONNECTION_KEY changed): only reconnecting gives it a grant again.
    if (!grant) throw new GrantError('sealed-credentials');
    const held = { grant, sealed };
    return grant.expiresAt !== null && grant.expiresAt - REFRESH_MARGIN_MS <= now ? refreshed(held) : held;
  };
  return {
    adapter,
    http,
    async read(use) {
      const held = await share(conn.id, () => usable(conn));
      try {
        return await use(held.grant);
      } catch (e) {
        if (!(e instanceof ProviderError && e.code === 'unauthorized')) throw e;
        // Refused before its time (revoked, or expired early): refresh once, over what was stored, and try once more.
        const fresh = await share(`${conn.id}!`, () => refreshed(held, e));
        return use(fresh.grant);
      }
    },
  };
}
