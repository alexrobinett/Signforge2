/**
 * Connectors (docs/backend-plan.md, Connectors): the provider adapters this deployment has, and
 * `Connectors`, which the connection tools (`@signforge/tools`) call to start and finish an
 * OAuth authorization and to revoke a grant. Tokens stay here: the tools get sealed values only.
 */
import { othersHoldGrant } from '@signforge/db';
import { type Connectors, ToolError } from '@signforge/tools';
import { b64url } from '../data/cipher';
import { type ProviderAdapter, ProviderError, providerFetch } from './adapter';
import { googleCalendar } from './google-calendar';
import { GrantError, type Reader, reader } from './grants';
import { square } from './square';
import { openGrant, openVerifier, sealGrant, sealVerifier } from './vault';

/**
 * Each provider's adapter, built from the environment, or undefined where its OAuth client is
 * not configured. Each connector ticket (Google Calendar, Sheets, Square, Slack) adds its own;
 * tests use a fake provider (test/fake-provider.ts).
 */
const ADAPTERS: readonly ((env: Env) => ProviderAdapter | undefined)[] = [googleCalendar, square];

/** The path the providers send the browser back to (api/connections.ts), registered with each provider's OAuth client. */
export const CALLBACK_PATH = '/api/connections/callback';

/** What the connector code reaches providers with. The Worker's by default; tests pass a fake provider's. */
export interface ConnectorDeps {
  adapters: readonly ProviderAdapter[];
  fetch: typeof fetch;
}

/** workerd's `fetch` throws "Illegal invocation" when called as a method of another object, so it is wrapped. */
export const workerFetch: typeof fetch = (input, init) => fetch(input, init);

export const connectorDeps = (env: Env): ConnectorDeps => ({ adapters: ADAPTERS.flatMap((make) => make(env) ?? []), fetch: workerFetch });

/** A PKCE code verifier, 32 random bytes as 43 characters, and its S256 challenge (RFC 7636 4.1, 4.2). */
async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

/** Why a connection cannot be read through now, in words for the person setting a source up. */
const GRANT_WORDS: Record<GrantError['code'], string> = {
  disconnected: 'this account was disconnected; connect it again',
  'needs-reconnect': 'the provider no longer accepts this connection; connect the account again',
  'sealed-credentials': "SignForge can no longer open this connection's credentials; connect the account again",
  'provider-unavailable': 'this provider cannot be reached from here',
};

/** `use` through the connection now, its refusals and failures as the tools' errors: never a token, never the provider's body. */
async function through<T>(open: () => Reader, use: (r: Reader) => Promise<T>): Promise<T> {
  try {
    const r = open();
    return await use(r);
  } catch (e) {
    // biome-ignore lint/style/useErrorCause: the cause is passed, in the options argument.
    if (e instanceof GrantError) throw new ToolError('conflict', GRANT_WORDS[e.code], { reason: e.code }, false, { cause: e });
    if (e instanceof ProviderError)
      // biome-ignore lint/style/useErrorCause: the cause is passed, in the options argument.
      throw new ToolError('unavailable', `the provider did not answer as expected (${e.code})`, { reason: e.code }, false, { cause: e });
    throw e;
  }
}

/** The connection tools' `Connectors`, with the provider sending the browser back to `redirectUri` (the callback route). */
export function connectorsFor(env: Env, deps: ConnectorDeps, redirectUri: string): Connectors {
  const adapterOf = (provider: string) => {
    const adapter = deps.adapters.find((a) => a.provider === provider);
    if (!adapter) throw new ToolError('invalid_input', `${provider} cannot be connected here`);
    return adapter;
  };
  return {
    providers: deps.adapters.map((a) => a.provider),
    formats: Object.fromEntries(deps.adapters.map((a) => [a.provider, a.format])),

    begin: async (provider, authorization, state) => {
      const adapter = adapterOf(provider);
      const { verifier, challenge } = await pkce();
      return {
        authorizeUrl: adapter.authorizeUrl({ state, codeChallenge: challenge, redirectUri }),
        verifierSealed: await sealVerifier(env, authorization, verifier),
      };
    },

    finish: async (provider, authorization, code, connection) => {
      const adapter = adapterOf(provider);
      const codeVerifier = await openVerifier(env, authorization, authorization.verifierSealed);
      if (codeVerifier === undefined) throw new ToolError('invalid_input', 'this authorization can no longer be finished (its key changed); start again');
      try {
        const { grant, account, externalId, scopes } = await adapter.exchange(
          { code, codeVerifier, redirectUri },
          providerFetch(adapter, deps.fetch),
          Date.now(),
        );
        return { credentialsSealed: await sealGrant(env, connection, grant), account, externalId, scopes, expiresAt: grant.expiresAt };
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        // biome-ignore lint/style/useErrorCause: the cause is passed, in the options argument.
        throw new ToolError('invalid_input', `${provider} did not grant the connection (${e.code}); start again`, { reason: e.code }, false, { cause: e });
      }
    },

    revoke: async (provider, connection, credentialsSealed, reach) => {
      const adapter = deps.adapters.find((a) => a.provider === provider);
      const grant = await openGrant(env, connection, credentialsSealed);
      if (!adapter?.revoke || !grant) return;
      const shared = reach === 'token' || (connection.externalId !== null && (await othersHoldGrant(env.DB, provider, connection.externalId, connection)));
      try {
        await adapter.revoke(grant, providerFetch(adapter, deps.fetch), shared ? 'token' : 'account');
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        console.warn(`[connectors] ${provider} did not revoke connection ${connection.id} (${e.code}); its credentials are deleted anyway`);
      }
    },

    resources: (org, connection) =>
      through(
        () => reader(env, deps, org, connection, Date.now()),
        (r) => r.read((grant) => r.adapter.resources(grant, r.http)),
      ),

    read: (org, connection, resource, horizonDays) =>
      through(
        () => reader(env, deps, org, connection, Date.now()),
        async (r) => {
          const at = { now: Date.now(), horizonDays };
          return { format: r.adapter.format, ...(await r.read((grant) => r.adapter.fetch(resource, grant, r.http, at))) };
        },
      ),
  };
}
