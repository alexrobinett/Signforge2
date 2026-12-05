/**
 * Better Auth options that do not depend on the request or the environment. The Worker builds
 * its instance per request from these (`./index.ts`); the CLI's static config
 * (`auth.config.ts`) uses them too, so `auth generate` sees the same tables.
 */
import { newId, type OrgScope } from '@signforge/db';
import type { BetterAuthOptions, BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { oauthProvider } from '@better-auth/oauth-provider';
import { emailOTP, organization } from 'better-auth/plugins';
import type { EmailSender } from '../email';
import { agentGrants, type ConsentLink, type GrantDeps, OAUTH_SCOPES } from './agent-grants';
import { clientNameRefusal } from './client-names';
import { type Counts, codeLimits, SEND_PATHS } from './code-limits';
import { inviteLimits } from './invite-limits';
import { orgNameRefusal } from './org-names';
import { ac, ROLES, roles } from './roles';

/** Session cookies are `sf.*` (`__Secure-sf.*` over https). */
export const COOKIE_PREFIX = 'sf';

/** Id prefixes for Better Auth's rows, so their ids look like ours (`newId`). */
const ID_PREFIX: Record<string, string> = {
  user: 'usr',
  session: 'ses',
  account: 'acc',
  verification: 'ver',
  organization: 'org',
  member: 'mem',
  invitation: 'inv',
  rateLimit: 'rl',
};

/**
 * Creating an org and accepting an invitation make that org active in the database but, in
 * 1.7.25, do not reissue the session cache cookie, so for up to its max age the server would
 * still see the old active org. Reissue it, as `organization/set-active` does.
 */
const ORG_SWITCHING_PATHS = new Set(['/organization/create', '/organization/accept-invitation']);
const refreshCacheAfterOrgChange = createAuthMiddleware(async (ctx) => {
  if (!ORG_SWITCHING_PATHS.has(ctx.path) || ctx.context.returned instanceof Error) return;
  const token = (await getSessionFromCtx(ctx))?.session.token;
  const fresh = token ? await ctx.context.internalAdapter.findSession(token) : null;
  if (fresh) await setSessionCookie(ctx, fresh);
});

type Row = Record<string, unknown>;
const isRecord = (v: unknown): v is Row => typeof v === 'object' && v !== null;

/**
 * Membership changes go through Better Auth's organization endpoints, not the tool registry, so
 * this writes their audit rows (F9): the endpoint's name as the action, as a tool's would be, the
 * session user as the actor, and the changed row as the target, from what the endpoint returned.
 * The detail holds only the fields named here, never the request or the whole row: an org's
 * `metadata` is any JSON its owners set and comes back on every rename, so it may hold a secret.
 * The row is written after the change, not with it: Better Auth runs on D1 without transactions.
 */
const MEMBERSHIP_CHANGES: Record<
  string,
  {
    action: string;
    targetKind: 'invitation' | 'member' | 'organization';
    /** The changed row in the response, when it is not the response itself. */
    row?: (returned: Row) => unknown;
    detail: (row: Row, returned: Row, body: unknown) => Row;
  }
> = {
  // The creator's owner membership, made with the org: its only member grant that goes through no invitation.
  '/organization/create': {
    action: 'create_organization',
    targetKind: 'member',
    row: (r) => (Array.isArray(r.members) ? r.members[0] : undefined),
    detail: (m, org) => ({ userId: m.userId, role: m.role, name: org.name, slug: org.slug }),
  },
  '/organization/invite-member': { action: 'invite_member', targetKind: 'invitation', detail: (r) => ({ email: r.email, role: r.role }) },
  '/organization/cancel-invitation': { action: 'cancel_invitation', targetKind: 'invitation', detail: (r) => ({ email: r.email }) },
  '/organization/reject-invitation': { action: 'reject_invitation', targetKind: 'invitation', row: (r) => r.invitation, detail: (r) => ({ email: r.email }) },
  '/organization/accept-invitation': {
    action: 'accept_invitation',
    targetKind: 'member',
    row: (r) => r.member,
    detail: (r) => ({ userId: r.userId, role: r.role }),
  },
  '/organization/update-member-role': { action: 'update_member_role', targetKind: 'member', detail: (r) => ({ userId: r.userId, role: r.role }) },
  '/organization/remove-member': { action: 'remove_member', targetKind: 'member', row: (r) => r.member, detail: (r) => ({ userId: r.userId, role: r.role }) },
  '/organization/leave': { action: 'leave_organization', targetKind: 'member', detail: (r) => ({ userId: r.userId, role: r.role }) },
  // Which fields changed, and the new name and slug; never the values of the others.
  '/organization/update': {
    action: 'update_organization',
    targetKind: 'organization',
    detail: (r, _, body) => ({ name: r.name, slug: r.slug, changed: isRecord(body) && isRecord(body.data) ? Object.keys(body.data) : [] }),
  },
};

/** The CMS is the only client with a session; agents come through `/mcp` (Milestone 4). */
const CMS_CLIENT_ID = 'cms';

/** A plugin only for its after-hook: a plugin's hooks run beside the options' own (`refreshCacheAfterOrgChange`). */
function membershipAudit(audit: AuthDeps['audit']) {
  return {
    id: 'membership-audit',
    hooks: {
      after: [
        {
          matcher: (ctx: { path?: string }) => Boolean(ctx.path && MEMBERSHIP_CHANGES[ctx.path]),
          handler: createAuthMiddleware(async (ctx) => {
            const change = MEMBERSHIP_CHANGES[ctx.path];
            const returned = ctx.context.returned;
            if (!change || returned instanceof Error) return;
            // Better Auth's response, read once here: a changed shape after an upgrade fails loudly.
            const row = isRecord(returned) && change.row ? change.row(returned) : returned;
            const orgId = isRecord(row) && (change.targetKind === 'organization' ? row.id : row.organizationId);
            const actor = (await getSessionFromCtx(ctx))?.user.id;
            if (!isRecord(returned) || !isRecord(row) || typeof row.id !== 'string' || typeof orgId !== 'string' || !actor) {
              throw new Error(`${ctx.path} returned no ${change.targetKind} to audit`);
            }
            await audit(orgId, {
              actorKind: 'user',
              actorId: actor,
              clientId: CMS_CLIENT_ID,
              action: change.action,
              targetKind: change.targetKind,
              targetId: row.id,
              detailJson: JSON.stringify(change.detail(row, returned, ctx.body)),
            });
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

/**
 * Open client registration is for public clients only (owner default on #109): one that asks to
 * hold a secret is refused, as is one that names no method (RFC 7591's default is a secret). And
 * under a name the consent page can show as it is (./client-names.ts).
 */
const refusePublicOnly = {
  id: 'oauth-public-clients',
  hooks: {
    before: [
      {
        matcher: (ctx: { path?: string }) => ctx.path === '/oauth2/register',
        handler: createAuthMiddleware(async (ctx) => {
          const body = isRecord(ctx.body) ? ctx.body : {};
          if (body.token_endpoint_auth_method !== 'none') {
            throw new APIError('BAD_REQUEST', {
              error: 'invalid_client_metadata',
              error_description: 'only public clients may register: token_endpoint_auth_method must be none',
            });
          }
          // Only what no page can show; whether the consent page shows the name is decided there (`plainName`).
          const refused = typeof body.client_name === 'string' ? clientNameRefusal(body.client_name) : undefined;
          if (refused) throw new APIError('BAD_REQUEST', { error: 'invalid_client_metadata', error_description: refused });
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

/**
 * Better Auth awaits a sign-in code's or an invitation's email but only logs a send that throws, and answers 200
 * (`runInBackgroundOrAwait`, 1.7.25). So a failed send is noted here, on this request's instance (`createAuth` builds
 * one per request), and the after hook answers 503: the person is told no email went. A code's stored copy is deleted,
 * so no code outlives an email that was never sent. An invitation stays, and can be resent.
 */
function sendFailures() {
  let unsent: { code: string } | { invitation: true } | undefined;
  return {
    /** Note that the code stored under `identifier` was not emailed. */
    codeFailed: (identifier: string) => {
      unsent = { code: identifier };
    },
    invitationFailed: () => {
      unsent = { invitation: true };
    },
    plugin: {
      id: 'send-failures',
      hooks: {
        after: [
          {
            matcher: (ctx: { path?: string }) => Boolean(ctx.path && (SEND_PATHS.has(ctx.path) || ctx.path === '/organization/invite-member')),
            handler: createAuthMiddleware(async (ctx) => {
              const failed = unsent;
              unsent = undefined;
              if (failed === undefined) return;
              if ('invitation' in failed) {
                throw new APIError('SERVICE_UNAVAILABLE', {
                  code: 'INVITATION_NOT_SENT',
                  message: 'The invitation is saved, but its email could not be sent just now. Resend it in a few minutes.',
                });
              }
              await ctx.context.internalAdapter.deleteVerificationByIdentifier(failed.code);
              throw new APIError('SERVICE_UNAVAILABLE', { code: 'CODE_NOT_SENT', message: 'We could not email a code just now. Try again in a few minutes.' });
            }),
          },
        ],
      },
    } satisfies BetterAuthPlugin,
  };
}

/** Longest an org's name is shown in an invitation email. */
const INVITE_ORG_NAME_MAX = 60;

/** An org's name as an invitation shows it: cut short, and left out if it breaks today's rule (./org-names.ts), as a name stored before the rule may. */
function invitedOrgLine(name: string): string {
  if (orgNameRefusal(name)) return '';
  const short = name.length > INVITE_ORG_NAME_MAX ? `${name.slice(0, INVITE_ORG_NAME_MAX - 1)}…` : name;
  return `Organization: ${short}\n\n`;
}

/** Refuse an org name an invitation email could not show safely. */
async function plainOrgName({ organization }: { organization: { name?: string } }) {
  const refused = organization.name === undefined ? undefined : orgNameRefusal(organization.name);
  if (refused) throw new APIError('BAD_REQUEST', { code: 'ORGANIZATION_NAME_REFUSED', message: refused });
}

/**
 * Better Auth always accepts its built-in `admin` and `member` names and comma-joined roles.
 * SignForge has exactly one of owner, editor or viewer per member.
 */
async function oneOfOurRoles(role: string) {
  if (!(ROLES as string[]).includes(role)) throw new APIError('BAD_REQUEST', { message: `role must be one of ${ROLES.join(', ')}` });
}

export interface AuthDeps {
  email: EmailSender;
  /** Where invitation links point: the CMS. */
  appUrl: string;
  /** Appends a row to an org's audit log (`scoped(db, orgId).auditLog.append`). */
  audit: (orgId: string, entry: Parameters<OrgScope['auditLog']['append']>[0]) => Promise<unknown>;
  /** The org a new session starts in, or null to let the member choose (`startingOrg`). */
  startingOrg: (userId: string) => Promise<string | null>;
  /** The `/mcp` resource agents' tokens are for (RFC 8707), on the CMS's host: `<appUrl>/mcp`. */
  mcpResource: string;
  /** Agent grants, written at consent and ended with a membership (./agent-grants.ts). */
  grants: GrantDeps;
  /** This instance's consent link (./agent-grants.ts); `createAuth` completes it. */
  consent: ConsentLink;
  /** Sign-in codes sent and tried (./code-limits.ts), and invitations sent (./invite-limits.ts). */
  counts: Counts;
}

const HOUR_S = 60 * 60;
const DAY_S = 24 * HOUR_S;

export function authOptions({ email, appUrl, audit, startingOrg, mcpResource, grants, consent, counts }: AuthDeps) {
  const failures = sendFailures();
  return {
    basePath: '/api/auth',
    // The provider's routes that would go around the grant, none of which the CMS uses. Its own consent
    // would issue a code with no grant behind it: consent is ours (./agent-grants.ts), which calls it
    // through `auth.api`, which these paths do not stop. Updating a consent would let a person widen
    // the provider's record past the grant. The session's client management would make a
    // confidential client, which open registration refuses (refusePublicOnly).
    disabledPaths: [
      '/oauth2/consent',
      '/oauth2/update-consent',
      '/oauth2/create-client',
      '/oauth2/update-client',
      '/oauth2/client/rotate-secret',
      '/oauth2/delete-client',
    ],
    // Password hashing does not fit the free plan's CPU limit; sign-in is passwordless.
    emailAndPassword: { enabled: false },
    // `freshAge: 0` disables Better Auth's 24-hour createdAt gate on /api/auth/list-sessions:
    // /account calls it for the full sliding session lifetime, and there is no password or re-auth flow.
    session: { freshAge: 0, cookieCache: { enabled: true, maxAge: 5 * 60 } },
    user: { additionalFields: { lastActiveOrganizationId: { type: 'string', required: false, input: false, returned: false } } },
    // A session starts in the member's only org, or the one they last made active (#182), so only a
    // member of several orgs who never chose one is asked. Set at creation, so the cookie cache the
    // sign-in sets carries it, and the tab check (#129) sees it from the first request. The read is
    // not atomic with Better Auth's insert: the insert's trigger clears an org left in between
    // (migration 0029), and every request checks membership again. Triggers remember each switch.
    databaseHooks: {
      session: {
        create: {
          before: async ({ userId }) => ({ data: { activeOrganizationId: await startingOrg(userId) } }),
        },
      },
    },
    // Stored in D1, so limits hold across isolates and restarts. Per IP and path; Better Auth's
    // defaults are 100 per 10 s, 3 per 10 s for sign-in, and 3 per minute for sending a code.
    // Codes are limited per email too (./code-limits.ts).
    rateLimit: { enabled: true, storage: 'database' as const },
    advanced: {
      cookiePrefix: COOKIE_PREFIX,
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
      database: {
        generateId: ({ model }: { model: string }) => newId(ID_PREFIX[model] ?? model.slice(0, 3).toLowerCase()),
        // On by default since 1.7: about 19 statements of table introspection once per instance, and the
        // instance is built per request (M4-01's RESULTS, section 1). The migrations own the schema, and
        // test/auth-platform.test.ts checks it against Better Auth's.
        validateSchema: false,
      },
    },
    telemetry: { enabled: false },
    hooks: { after: refreshCacheAfterOrgChange },
    plugins: [
      codeLimits(counts),
      // Eight digits: with the per-email tries (./code-limits.ts), a guesser's chance an hour is 10 in 10^8.
      emailOTP({
        otpLength: 8,
        expiresIn: 10 * 60,
        storeOTP: 'hashed',
        // Better Auth passes `ctx` from every route that sends a code.
        async sendVerificationOTP({ email: to, otp, type }, ctx) {
          try {
            const member = await ctx?.context.internalAdapter.findUserByEmail(to);
            await email.send({
              to,
              subject: `Your SignForge code: ${otp}`,
              text: `Your SignForge sign-in code is ${otp}. It expires in 10 minutes.\n\nIf you did not ask for it, ignore this email.`,
              signInCode: member ? 'member' : 'new-address',
            });
          } catch (err) {
            // Better Auth's identifier for the stored code (`toOTPIdentifier`, 1.7.25).
            failures.codeFailed(`${type}-otp-${to.toLowerCase()}`);
            throw err;
          }
        },
      }),
      organization({
        ac,
        roles,
        creatorRole: 'owner',
        // Tenant rows reference the org and are not cascaded; deleting an org needs its content
        // removed first, which nothing does yet. Without transactions a refused delete could
        // leave the org with its members gone, so deletion is off until a ticket handles it.
        disableOrganizationDeletion: true,
        organizationHooks: {
          beforeCreateInvitation: ({ invitation }) => oneOfOurRoles(invitation.role),
          beforeAddMember: ({ member }) => oneOfOurRoles(member.role),
          beforeUpdateMemberRole: ({ newRole }) => oneOfOurRoles(newRole),
          beforeCreateOrganization: plainOrgName,
          beforeUpdateOrganization: plainOrgName,
        },
        // The subject holds nothing a member typed; the org's name comes after who sent it (./org-names.ts).
        async sendInvitationEmail({ id, email: to, role, organization: org, inviter }) {
          const link = `${appUrl}/accept-invitation/${id}`;
          try {
            await email.send({
              to,
              subject: 'You were invited to an organization on SignForge',
              text: `${inviter.user.email} invited you to join an organization on SignForge as ${role}.\n\n${invitedOrgLine(org.name)}Accept: ${link}\n\nIf you did not expect this, ignore this email.\n\nInvitation id: ${id}`,
            });
          } catch (err) {
            failures.invitationFailed();
            throw err;
          }
        },
      }),
      inviteLimits(counts.take),
      membershipAudit(audit),
      // After the audit hook, which writes nothing once a hook has answered with an error.
      failures.plugin,
      // Agents' OAuth (M4-04; spike/m4-oauth/RESULTS.md). The issuer is `<appUrl>/api/auth`, the one resource `/mcp`.
      oauthProvider({
        // One CMS page for both: signed out, it sends the person through sign-in and back to itself.
        loginPage: '/connect',
        consentPage: '/connect',
        scopes: [...OAUTH_SCOPES],
        // Opaque tokens, stored as SHA-256 hashes and looked up with their grant on every call, so a
        // revocation applies at once and no signing key exists.
        disableJwtPlugin: true,
        storeTokens: 'hashed',
        grantTypes: ['authorization_code', 'refresh_token'],
        // Open registration, for public clients (MCP clients register so): refusePublicOnly below.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Native clients (Claude Code, Cursor) register loopback callbacks without an application_type.
        clientRegistrationDefaultApplicationType: 'infer',
        resources: [mcpResource],
        // One resource, which every client may ask for (first-party clients are seeded without links).
        enforcePerClientResources: false,
        accessTokenExpiresIn: HOUR_S,
        refreshTokenExpiresIn: 30 * DAY_S,
        // The org rides on the consent's reference id, the grant's id, set only while ./agent-grants.ts
        // completes a consent: no stored consent is ever found, so every authorization asks again.
        postLogin: { page: '/connect', shouldRedirect: () => false, consentReferenceId: () => consent.grantId },
      }),
      refusePublicOnly,
      agentGrants(grants, consent),
    ],
  } satisfies BetterAuthOptions;
}
