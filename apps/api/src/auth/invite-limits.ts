/**
 * Invitations are mail sent to any address a signed-in person names, so each one is counted before Better Auth runs,
 * new or resent, in D1 (`takeCount` in @signforge/db) so every isolate and location shares the count. The narrowest
 * limit is taken first, so a refused resend spends nothing of the org's or the inviter's day.
 */
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import type { CountWindow } from '@signforge/db';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Each limit: its key, its window, and what the person is told past it. */
const LIMITS: { key: (org: string, by: string, to: string) => string; window: CountWindow; message: string }[] = [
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
  { key: (_, by) => `invite-by:${by}`, window: { limit: 50, ms: DAY_MS }, message: 'You sent too many invitations today. Try again tomorrow.' },
  { key: (org) => `invite-org:${org}`, window: { limit: 100, ms: DAY_MS }, message: 'This organization sent too many invitations today. Try again tomorrow.' },
];

export type TakeCount = (key: string, window: CountWindow) => Promise<boolean>;

export function inviteLimits(take: TakeCount) {
  return {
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
            const member = await ctx.context.adapter.findOne({
              model: 'member',
              where: [
                { field: 'organizationId', value: org },
                { field: 'userId', value: session.user.id },
              ],
            });
            if (!member) return;
            // Lower-cased as Better Auth stores the invitation.
            const to = raw.toLowerCase();
            for (const { key, window, message } of LIMITS) {
              if (!(await take(key(org, session.user.id, to), window))) throw new APIError('TOO_MANY_REQUESTS', { code: 'INVITATION_LIMIT', message });
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
