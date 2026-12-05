/**
 * Agent grants (M4-04, #109): what an OAuth client may do in one org, as one member, until revoked.
 * spike/m4-oauth/RESULTS.md has the why of each piece.
 *
 * - **Consent** is `POST /api/auth/agent-grants/consent`, under Better Auth's tree, so `/api` keeps
 *   one writer besides the tool route (test/routes.test.ts). The body is the provider's signed
 *   query (the plugin's before hook refuses a forged or stale one before this runs), Allow or
 *   Cancel, the org and the scopes the person chose. Allow writes the grant row and its audit row
 *   first, in one batch: the org, the member, the client, and the chosen scopes narrowed to those
 *   the client asked for and capped by the member's role as the org has it now. Then it completes
 *   the provider's consent with the grant's id as the consent's reference id, which the provider
 *   copies onto the code and every token. A token whose grant row is missing is not live
 *   (`agentGrantForToken` in packages/db), so a failure between the two leaves nothing usable.
 * - **Removal.** A member removed from an org, or leaving it, loses their grants there: revoked,
 *   with the provider's tokens and consents for them, after Better Auth's change.
 * - **The client's own end.** A client revoking its refresh token (RFC 7009, `sf logout`) ends the
 *   grant it stands for, so nothing it left stays connected in Settings.
 * - **A reused refresh token** (#779). The provider deletes the tokens of the grant a rotated-out
 *   refresh token stands for (RFC 9700 §4.14.2; patched to that one grant, pnpm-workspace.yaml), and
 *   the grant ends with them, audited as `refresh_token_reused`, so Settings lists only what can connect.
 * - **The org in the token response.** A token response names the grant's org (`organization`, an
 *   extra parameter RFC 6749 §5.1 allows), so a client that keeps tokens per org (`sf login`) knows
 *   which the person chose.
 */
import { type Role, SCOPES, type Scope, shownClient } from '@signforge/tools';
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import type { BetterAuthPlugin } from 'better-auth';
import { stripAccessTokenAuthorizationScheme } from 'better-auth/oauth2';
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, sessionMiddleware } from 'better-auth/api';
import { z } from 'zod';

/** SHA-256 in base64url, as the provider stores a token (`storeTokens: 'hashed'`). */
export async function tokenHash(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return btoa(String.fromCharCode(...digest))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** What a client may ask for: the tool scopes, and `offline_access` for a refresh token. */
export const OAUTH_SCOPES = [...SCOPES, 'offline_access'] as const;

export interface GrantDeps {
  /**
   * Writes a grant and its audit row, as the member, with `scopes` capped by their role in the
   * org now, and returns the scopes it holds. Writes nothing for a user who is not a member of the
   * org, or when no scope is left once capped.
   */
  create(grant: {
    orgId: string;
    userId: string;
    clientId: string;
    clientName: string | null;
    /** The redirect it asked to send the code to: the audit row names a withheld client by its host. */
    redirectUri: string;
    scopes: Scope[];
  }): Promise<{ ok: true; grantId: string; scopes: Scope[] } | { ok: false; refused: 'not_a_member' | 'no_scopes' }>;
  /** Revokes the user's grants in the org, and their tokens, audited as `by`. */
  revokeMember(orgId: string, userId: string, by: string): Promise<void>;
  /** Revokes one grant the provider issued no code for, audited as `by`. */
  revokeUnissued(orgId: string, grantId: string, by: string): Promise<void>;
  /** The org of the grant an access token `clientId` was just issued stands for, by the token's hash. */
  orgOfToken(accessTokenHash: string, clientId: string): Promise<{ id: string; name: string } | undefined>;
  /** The grant a refresh token `clientId` holds stands for, by the token's hash. */
  grantOfRefreshToken(refreshTokenHash: string, clientId: string): Promise<HeldGrant | undefined>;
  /** Revokes `grant`, whose client revoked its refresh token, audited as the agent. */
  revokeByClient(grant: HeldGrant, clientId: string): Promise<void>;
  /**
   * Revokes `grant`, with any token issued for it since, once the provider no longer stores the refresh token presented
   * (by its hash), audited as the agent: after a refused refresh or revocation, the provider deleted its grant's tokens
   * for a reused one. An expired token refused is kept, so its grant stays.
   */
  endIfReused(grant: HeldGrant, clientId: string, refreshTokenHash: string): Promise<void>;
  /** The user's orgs, each with their role and which of `requested` a grant there may hold now (for the consent page). */
  offers(userId: string, requested: Scope[]): Promise<{ orgId: string; name: string; role: Role; scopes: Scope[] }[]>;
}

export type HeldGrant = { grantId: string; orgId: string };

type ConsentBody = { accept: boolean; oauth_query: string; scope?: string };

/**
 * The consent endpoint's link to the provider in the same instance: the grant id the provider's
 * `consentReferenceId` returns while this request completes its consent, and the provider's own
 * consent (`auth.api.oauth2Consent`, which `createAuth` passes; its route is disabled).
 */
export interface ConsentLink {
  grantId?: string;
  complete: (call: { headers: Headers; body: ConsentBody }) => Promise<{ redirect: boolean; url: string }>;
}

const consentBody = z.object({
  oauth_query: z.string().min(1),
  accept: z.boolean(),
  organizationId: z.string().min(1).optional(),
  scopes: z.array(z.enum(SCOPES)).max(SCOPES.length).optional(),
});

/** Membership changes after which the member's grants in the org end. */
const ENDS_MEMBERSHIP: Record<string, (returned: Record<string, unknown>) => unknown> = {
  '/organization/remove-member': (r) => r.member,
  '/organization/leave': (r) => r,
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * The token a token or revocation request presents, with its client, read from the field the provider acts on and as
 * loosely: any string, whatever the grant type or hint, its scheme stripped as the provider strips it. A hash no refresh
 * token has finds no grant.
 */
function presentedToken(path: string | undefined, body: unknown) {
  if (!isRecord(body) || typeof body.client_id !== 'string') return undefined;
  const token = path === '/oauth2/token' ? body.refresh_token : body.token;
  return typeof token === 'string' ? { token: stripAccessTokenAuthorizationScheme(token), clientId: body.client_id } : undefined;
}

export function agentGrants(grants: GrantDeps, link: ConsentLink) {
  // The grant of the refresh token this request presents, found before the provider runs: on a reused token it
  // deletes the token, and the grant's link with it. The instance is per request (`createAuth`), as `link` is.
  let presented: { grant: HeldGrant; clientId: string; tokenHash: string } | undefined;
  return {
    id: 'agent-grants',
    endpoints: {
      /**
       * What the consent page shows (`/connect` in the CMS): the client, where its code goes, the
       * person, and each of their orgs with the scopes a grant there may hold (asked for, and capped by
       * the role as the org has it now). A read: it writes nothing. The signed query is checked here,
       * as the provider's hook checks it on the consent POST.
       */
      agentGrantRequest: createAuthEndpoint(
        '/agent-grants/request',
        { method: 'GET', query: z.object({ oauth_query: z.string().min(1) }), requireHeaders: true, use: [sessionMiddleware] },
        async (ctx) => {
          if (!(await verifyOAuthQueryParams(ctx.query.oauth_query, ctx.context.secret))) {
            throw new APIError('BAD_REQUEST', { message: 'this request has expired or is not valid: connect again from the app' });
          }
          const query = new URLSearchParams(ctx.query.oauth_query);
          const clientId = query.get('client_id') ?? '';
          const client = await ctx.context.adapter.findOne<{ name: string | null }>({ model: 'oauthClient', where: [{ field: 'clientId', value: clientId }] });
          if (!client) throw new APIError('BAD_REQUEST', { message: 'no such client' });
          const asked = (query.get('scope') ?? '').split(' ');
          const requested = SCOPES.filter((s) => asked.includes(s));
          const { user } = ctx.context.session;
          return ctx.json({
            // An unverified client's name only when it is plain (`shownClient`); otherwise none reaches the page.
            client: shownClient(clientId, client.name, query.get('redirect_uri') ?? ''),
            user: { name: user.name, email: user.email },
            orgs: await grants.offers(user.id, requested),
          });
        },
      ),
      agentGrantConsent: createAuthEndpoint(
        '/agent-grants/consent',
        { method: 'POST', body: consentBody, requireHeaders: true, use: [sessionMiddleware] },
        async (ctx) => {
          const { session } = ctx.context;
          const query = new URLSearchParams(ctx.body.oauth_query);
          const clientId = query.get('client_id');
          if (!clientId) throw new APIError('BAD_REQUEST', { message: 'the query names no client' });
          if (!ctx.body.accept) {
            return ctx.json(await link.complete({ headers: ctx.headers, body: { accept: false, oauth_query: ctx.body.oauth_query } }));
          }
          if (!ctx.body.organizationId) throw new APIError('BAD_REQUEST', { message: 'choose the organization the connection works in' });
          const requested = (query.get('scope') ?? '').split(' ');
          const chosen = (ctx.body.scopes ?? []).filter((s) => requested.includes(s));
          const client = await ctx.context.adapter.findOne<{ name: string | null }>({ model: 'oauthClient', where: [{ field: 'clientId', value: clientId }] });
          if (!client) throw new APIError('BAD_REQUEST', { message: 'no such client' });
          const made = await grants.create({
            orgId: ctx.body.organizationId,
            userId: session.user.id,
            clientId,
            clientName: client.name,
            redirectUri: query.get('redirect_uri') ?? '',
            scopes: chosen,
          });
          if (!made.ok && made.refused === 'not_a_member') throw new APIError('FORBIDDEN', { message: 'you are not a member of that organization' });
          if (!made.ok) throw new APIError('BAD_REQUEST', { message: 'choose at least one scope this client asked for and your role allows' });
          link.grantId = made.grantId;
          // Always the grant's own scopes: the provider would otherwise keep every scope the client asked
          // for. offline_access, for a refresh token, when it asked.
          const scope = [...made.scopes, ...(requested.includes('offline_access') ? ['offline_access'] : [])].join(' ');
          const answer = await link.complete({ headers: ctx.headers, body: { accept: true, oauth_query: ctx.body.oauth_query, scope } });
          // The provider can answer with no code (prompt=login with a session older than the query sends the
          // person to sign in first): the grant would hold nothing, so it ends now, and the next consent makes one.
          if (!new URL(answer.url, ctx.context.baseURL).searchParams.has('code')) {
            await grants.revokeUnissued(ctx.body.organizationId, made.grantId, session.user.id);
          }
          return ctx.json(answer);
        },
      ),
    },
    hooks: {
      before: [
        {
          matcher: (ctx: { path?: string }) => ctx.path === '/oauth2/token' || ctx.path === '/oauth2/revoke',
          handler: createAuthMiddleware(async (ctx) => {
            const token = presentedToken(ctx.path, ctx.body);
            if (!token) return;
            const hash = await tokenHash(token.token);
            const grant = await grants.grantOfRefreshToken(hash, token.clientId);
            presented = grant && { grant, clientId: token.clientId, tokenHash: hash };
          }),
        },
      ],
      after: [
        {
          matcher: (ctx: { path?: string }) => ctx.path === '/oauth2/token',
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned;
            if (returned instanceof Error) {
              if (presented) await grants.endIfReused(presented.grant, presented.clientId, presented.tokenHash);
              return;
            }
            const clientId = isRecord(ctx.body) ? ctx.body.client_id : undefined;
            if (!isRecord(returned) || typeof returned.access_token !== 'string' || typeof clientId !== 'string') return;
            const organization = await grants.orgOfToken(await tokenHash(returned.access_token), clientId);
            if (!organization) throw new Error(`a token issued to ${clientId} stands for no grant`);
            return ctx.json({ ...returned, organization });
          }),
        },
        {
          matcher: (ctx: { path?: string }) => ctx.path === '/oauth2/revoke',
          handler: createAuthMiddleware(async (ctx) => {
            if (!presented) return;
            if (ctx.context.returned instanceof Error) await grants.endIfReused(presented.grant, presented.clientId, presented.tokenHash);
            else await grants.revokeByClient(presented.grant, presented.clientId);
          }),
        },
        {
          matcher: (ctx: { path?: string }) => Boolean(ctx.path && ENDS_MEMBERSHIP[ctx.path]),
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned;
            const rowOf = ENDS_MEMBERSHIP[ctx.path];
            if (!rowOf || returned instanceof Error || !isRecord(returned)) return;
            const row = rowOf(returned);
            const by = (await getSessionFromCtx(ctx))?.user.id;
            if (!isRecord(row) || typeof row.organizationId !== 'string' || typeof row.userId !== 'string' || !by) {
              throw new Error(`${ctx.path} returned no membership to end grants for`);
            }
            await grants.revokeMember(row.organizationId, row.userId, by);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
