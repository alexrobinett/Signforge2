/**
 * Invitations are mail sent to any address a signed-in person names, so each one is counted before Better Auth runs,
 * new or resent, in D1 (`takeCount` in @signforge/db) so every isolate and location shares the count. The narrowest
 * limit is taken first. An invitation that does not go out spends nothing: one Better Auth refuses (no permission, a
 * role it does not take) or one whose email failed gives its counts back in the after hook, so it can be sent again.
 */
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import type { CountWindow } from '@signforge/db';
import { type Counts, giveBackAll, type Taken, takeAll } from './code-limits';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Each limit: its key, its window, and what the person is told past it. An org and an inviter each get `perDay` a day,
 * their share of the day's invitation pool (`orgShare` in ../email), so a few accounts cannot spend it for every org.
 */
const limits = (perDay: number): { key: (org: string, by: string, to: string) => string; window: CountWindow; message: string }[] => [
  {
    key: (org, _, to) => `invite-again:${org}:${to}`,
    window: { limit: 1, ms: 5 * MINUTE_MS },
    message: 'This address was sent an invitation to this organization in the last 5 minutes. Wait a few minutes before sending it again.',
  },
  {
    key: (_, __, to) => `invite-to:${to}`,
    window: { limit: 3, ms: HOUR_MS },
    message: 'This address was sent too many invitations in the last hour. Try again later.',
  },
  { key: (_, by) => `invite-by:${by}`, window: { limit: perDay, ms: DAY_MS }, message: 'You sent too many invitations today. Try again tomorrow.' },
  {
    key: (org) => `invite-org:${org}`,
    window: { limit: perDay, ms: DAY_MS },
    message: 'This organization sent too many invitations today. Try again tomorrow.',
  },
];

/**
 * The limits, and what an invitation answers when its email was not sent: `unsent` is called from the send callback
 * (./options.ts), on this request's instance (`createAuth` builds one per request).
 */
export function inviteLimits(counts: Counts, isMember: (orgId: string, userId: string) => Promise<boolean>, perDay: number) {
  const wanted = limits(perDay);
  let taken: Taken[] = [];
  let mailFailed = false;
  return {
    unsent() {
      mailFailed = true;
    },
    /** Whether this request's invitation was saved but its email not sent, for its audit row. */
    notSent: () => mailFailed,
    plugin: {
      id: 'invite-limits',
      hooks: {
        before: [
          {
            matcher: (ctx: { path?: string }) => ctx.path === '/organization/invite-member',
            handler: createAuthMiddleware(async (ctx) => {
              const body: unknown = ctx.body;
              const raw = typeof body === 'object' && body !== null && 'email' in body ? body.email : undefined;
              const named = typeof body === 'object' && body !== null && 'organizationId' in body ? body.organizationId : undefined;
              const session = await getSessionFromCtx(ctx);
              const org = typeof named === 'string' ? named : session?.session.activeOrganizationId;
              // Signed out, with no org or no email, Better Auth refuses the call itself.
              if (!session || !org || typeof raw !== 'string') return;
              // Nor is anything counted for an org the inviter is not in, so naming another org's id spends none of its day.
              if (!(await isMember(org, session.user.id))) return;
              // Lower-cased as Better Auth stores the invitation.
              const to = raw.toLowerCase();
              taken = await takeAll(
                counts,
                wanted.map(({ key, window, message }) => ({
                  key: key(org, session.user.id, to),
                  window,
                  refusal: () => new APIError('TOO_MANY_REQUESTS', { code: 'INVITATION_LIMIT', message }),
                })),
              );
            }),
          },
        ],
        after: [
          {
            matcher: (ctx: { path?: string }) => ctx.path === '/organization/invite-member',
            handler: createAuthMiddleware(async (ctx) => {
              const given = taken;
              const failed = mailFailed;
              taken = [];
              mailFailed = false;
              if (!(ctx.context.returned instanceof Error) && !failed) return;
              await giveBackAll(counts, given);
              if (failed) {
                throw new APIError('SERVICE_UNAVAILABLE', {
                  code: 'INVITATION_NOT_SENT',
                  message: 'The invitation is saved, but its email could not be sent just now. Resend it later.',
                });
              }
            }),
          },
        ],
      },
    } satisfies BetterAuthPlugin,
  };
}
