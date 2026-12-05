/**
 * Sign-in codes are limited per email as well as per address. Better Auth counts only per address and path, and
 * every new code starts its three tries again, so guesses from many addresses at one email were never refused.
 * Here each email gets `SENDS` codes and `TRIES` tries in a window, counted in D1 (`takeCount` in @signforge/db) so
 * the count holds across isolates and locations: a rate limit binding counts per location, and approximately.
 *
 * A try is taken before Better Auth checks the code, right or wrong, so tries made at once cannot run past the limit.
 * Once an email's tries are spent, it is sent no more codes either, until the window ends.
 *
 * A code to an email with no account is how anyone, signed in or not, makes the API send mail, so one IP address may
 * ask for `NEW_FROM` of those an hour, whatever addresses it names. The day's budget (../email) caps them all.
 */
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import type { CountWindow } from '@signforge/db';

const HOUR_MS = 60 * 60_000;
const SENDS: CountWindow = { limit: 5, ms: HOUR_MS };
const TRIES: CountWindow = { limit: 10, ms: HOUR_MS };
const NEW_FROM: CountWindow = { limit: 10, ms: HOUR_MS };

/** Better Auth's paths that email a code to the `email` in their body. */
export const SEND_PATHS = new Set(['/email-otp/send-verification-otp', '/email-otp/request-password-reset', '/forget-password/email-otp']);
/** Better Auth's paths that check a code for the `email` in their body. */
const TRY_PATHS = new Set(['/sign-in/email-otp', '/email-otp/check-verification-otp', '/email-otp/verify-email', '/email-otp/reset-password']);

/** Counts in D1 windows (`takeCount` and `countReached` in @signforge/db), for these limits and ./invite-limits.ts. */
export interface Counts {
  take: (key: string, window: CountWindow) => Promise<boolean>;
  reached: (key: string, window: CountWindow) => Promise<boolean>;
}

// The CMS shows a refusal that carries a code as the API words it (apps/cms/src/lib/auth-client.ts).
const refused = () =>
  new APIError('TOO_MANY_REQUESTS', {
    code: 'CODE_LIMIT_FOR_EMAIL',
    message: 'Too many sign-in codes were sent or tried for this email. Try again in an hour.',
  });
const refusedNetwork = () =>
  new APIError('TOO_MANY_REQUESTS', {
    code: 'CODE_LIMIT_FOR_NETWORK',
    message: 'Too many sign-in codes were sent from your network to addresses with no account. Try again in an hour.',
  });

export function codeLimits(counts: Counts) {
  return {
    id: 'code-limits',
    hooks: {
      before: [
        {
          matcher: (ctx: { path?: string }) => Boolean(ctx.path && (SEND_PATHS.has(ctx.path) || TRY_PATHS.has(ctx.path))),
          handler: createAuthMiddleware(async (ctx) => {
            const body: unknown = ctx.body;
            const raw = typeof body === 'object' && body !== null && 'email' in body ? body.email : undefined;
            // Better Auth refuses a body with no email itself.
            if (typeof raw !== 'string') return;
            // Lower-cased as Better Auth keys the stored code.
            const email = raw.toLowerCase();
            const tries = `code-tries:${email}`;
            if (TRY_PATHS.has(ctx.path)) {
              if (!(await counts.take(tries, TRIES))) throw refused();
              return;
            }
            if ((await counts.reached(tries, TRIES)) || !(await counts.take(`code-sends:${email}`, SENDS))) throw refused();
            if (await ctx.context.internalAdapter.findUserByEmail(email)) return;
            // Cloudflare sets it on every request; Better Auth reads the client address from it too (./options.ts).
            const from = ctx.request?.headers.get('cf-connecting-ip');
            if (!(await counts.take(`code-new-from:${from}`, NEW_FROM))) throw refusedNetwork();
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
