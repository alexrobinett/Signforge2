/**
 * Sign-in codes are limited per email as well as per address. Better Auth counts only per address and path, and
 * every new code starts its three tries again, so guesses from many addresses at one email were never refused.
 * Here each email gets `SENDS` codes an hour and `SENDS_A_DAY` a day, and `TRIES` tries an hour, counted in D1
 * (`takeCount` in @signforge/db) so the count holds across isolates and locations: a rate limit binding counts per
 * location, and approximately.
 *
 * A try is taken before Better Auth checks the code, right or wrong, so tries made at once cannot run past the limit.
 * Once an email's tries are spent, it is sent no more codes either, until the window ends.
 *
 * Asking for a code is how anyone, signed in or not, makes the API send mail, so one network (an IPv4 address, or an
 * IPv6 /64) may ask for `FROM_NETWORK` an hour, whatever emails it names.
 *
 * No answer here or in the after hook depends on whether the email has an account, which would tell anyone who has one.
 * The day's mail budget (../email) keeps codes to members and to everyone else in separate pools, so when one pool is
 * spent and the other is not, a code request that drew on the spent one answers 200 as if it were sent, and the
 * operator's log says why. Only when both are spent, or the send itself failed, does it answer 503, the same for all.
 */
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getIP } from 'better-auth/api';
import type { CountWindow } from '@signforge/db';
import { MailBudgetSpent } from '../email';

const HOUR_MS = 60 * 60_000;
const SENDS: CountWindow = { limit: 5, ms: HOUR_MS };
const SENDS_A_DAY: CountWindow = { limit: 10, ms: 24 * HOUR_MS };
const TRIES: CountWindow = { limit: 10, ms: HOUR_MS };
const FROM_NETWORK: CountWindow = { limit: 20, ms: HOUR_MS };

/** Better Auth's paths that email a code to the `email` in their body. */
const SEND_PATHS = new Set(['/email-otp/send-verification-otp', '/email-otp/request-password-reset', '/forget-password/email-otp']);
/** Better Auth's paths that check a code for the `email` in their body. */
const TRY_PATHS = new Set(['/sign-in/email-otp', '/email-otp/check-verification-otp', '/email-otp/verify-email', '/email-otp/reset-password']);

/** Counts in D1 windows (`takeCount`, `countReached` and `giveBackCount` in @signforge/db), for these limits and ./invite-limits.ts. */
export interface Counts {
  /** When the window it was counted in ends, or undefined when refused, which counts nothing. */
  take: (key: string, window: CountWindow) => Promise<number | undefined>;
  reached: (key: string, window: CountWindow) => Promise<boolean>;
  giveBack: (key: string, resetsAt: number) => Promise<void>;
}

/** A count this request took, to give back if what it was taken for did not happen. */
export interface Taken {
  key: string;
  resetsAt: number;
}

/** Take each count in turn; at the first refused, give back those taken and answer its refusal. */
export async function takeAll(counts: Counts, wanted: { key: string; window: CountWindow; refusal: () => APIError }[]): Promise<Taken[]> {
  const taken: Taken[] = [];
  for (const { key, window, refusal } of wanted) {
    const resetsAt = await counts.take(key, window);
    if (resetsAt === undefined) {
      await giveBackAll(counts, taken);
      throw refusal();
    }
    taken.push({ key, resetsAt });
  }
  return taken;
}

export async function giveBackAll(counts: Counts, taken: Taken[]): Promise<void> {
  for (const { key, resetsAt } of taken) await counts.giveBack(key, resetsAt);
}

// The CMS shows a refusal that carries a code as the API words it (apps/cms/src/lib/auth-client.ts).
const refused = () =>
  new APIError('TOO_MANY_REQUESTS', {
    code: 'CODE_LIMIT_FOR_EMAIL',
    message: 'Too many sign-in codes were sent or tried for this email. Try again later.',
  });
const refusedNetwork = () =>
  new APIError('TOO_MANY_REQUESTS', {
    code: 'CODE_LIMIT_FOR_NETWORK',
    message: 'Too many sign-in codes were asked for from your network. Try again in an hour.',
  });

/** Why a code's email was not sent: its pool spent while the other code pool is not (answered as sent), or anything else. */
type Unsent = { identifier: string; answer: 'as-sent' | 'paused' | 'failed' };

/**
 * The limits, and what a code request answers when its email was not sent: `unsent` is called from the send callback
 * (./options.ts), on this request's instance (`createAuth` builds one per request).
 */
export function codeLimits(counts: Counts, { githubSignIn }: { githubSignIn: boolean }) {
  let emailCounts: Taken[] = [];
  let unsent: Unsent | undefined;
  return {
    /** Note that the code stored under `identifier` was not emailed, and why. */
    unsent(identifier: string, err: unknown) {
      const answer = !(err instanceof MailBudgetSpent) ? 'failed' : err.codesPaused ? 'paused' : 'as-sent';
      unsent = { identifier, answer };
    },
    plugin: {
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
                if ((await counts.take(tries, TRIES)) === undefined) throw refused();
                return;
              }
              // As Better Auth's own limits read it (`cf-connecting-ip`, ./options.ts), an IPv6 address by its /64.
              // Cloudflare sets that header on every request from the Internet, and the CMS passes it on; a request
              // without one did not come through Cloudflare, and is refused rather than share one count with others.
              const from = ctx.request ?? ctx.headers;
              const network = from && getIP(from, ctx.context.options);
              if (!network) throw new APIError('BAD_REQUEST', { code: 'NO_CLIENT_ADDRESS', message: 'This request did not say where it came from.' });
              if (await counts.reached(tries, TRIES)) throw refused();
              const taken = await takeAll(counts, [
                { key: `code-from:${network}`, window: FROM_NETWORK, refusal: refusedNetwork },
                { key: `code-sends:${email}`, window: SENDS, refusal: refused },
                { key: `code-sends-day:${email}`, window: SENDS_A_DAY, refusal: refused },
              ]);
              emailCounts = taken.slice(1);
            }),
          },
        ],
        after: [
          {
            matcher: (ctx: { path?: string }) => Boolean(ctx.path && SEND_PATHS.has(ctx.path)),
            handler: createAuthMiddleware(async (ctx) => {
              const failed = unsent;
              const given = emailCounts;
              unsent = undefined;
              emailCounts = [];
              if (failed === undefined) return;
              // No code outlives an email that was never sent.
              await ctx.context.internalAdapter.deleteVerificationByIdentifier(failed.identifier);
              if (failed.answer === 'as-sent') return;
              // Nothing went, to any email: the email's codes are not spent on it.
              await giveBackAll(counts, given);
              const message =
                failed.answer === 'paused'
                  ? `We can send no more sign-in codes today. Email sign-in works again at 00:00 UTC${githubSignIn ? '; until then, sign in with GitHub' : ''}.`
                  : 'We could not email a code just now. Try again in a few minutes.';
              throw new APIError('SERVICE_UNAVAILABLE', { code: 'CODE_NOT_SENT', message });
            }),
          },
        ],
      },
    } satisfies BetterAuthPlugin,
  };
}
