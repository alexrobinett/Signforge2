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
 * No answer depends on whether the email has an account, which would tell anyone who has one. A code to an account
 * older than `SETTLED_MS` comes from the members' pool of the day's mail (../email), any other from the pool for new
 * emails. Both are reserved before Better Auth makes a code, and the email goes to the provider after the answer
 * (`waitUntil`), so the answer waits on neither the provider nor whether it took the message.
 * - Both code pools spent: 503 for everyone, saying when email sign-in works again.
 * - The pool this email draws on spent, the other not: 200, no code made (the email's last one still works) and
 *   nothing sent, as for an email whose code went.
 * - Either pool spent: every answer carries the same `notice`, which the CMS's code step shows.
 * - The provider refuses the send after the answer: the counts are given back and the log says so.
 */
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getIP } from 'better-auth/api';
import type { CountWindow } from '@signforge/db';
import type { EmailSender, Reservation } from '../email';

const HOUR_MS = 60 * 60_000;
const SENDS: CountWindow = { limit: 5, ms: HOUR_MS };
const SENDS_A_DAY: CountWindow = { limit: 10, ms: 24 * HOUR_MS };
const TRIES: CountWindow = { limit: 10, ms: HOUR_MS };
const FROM_NETWORK: CountWindow = { limit: 20, ms: HOUR_MS };
/** An account younger than this gets its codes from the pool for new emails. */
const SETTLED_MS = 24 * HOUR_MS;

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

export interface CodeMailDeps {
  counts: Counts;
  email: EmailSender;
  githubSignIn: boolean;
  /** Keeps the Worker running for the provider's send after the answer (`ExecutionContext.waitUntil`). */
  waitUntil: (work: Promise<unknown>) => void;
}

/**
 * The limits, the pools, and the code's email: `send` is the emailOTP plugin's send callback (./options.ts), on this
 * request's instance (`createAuth` builds one per request).
 */
export function codeLimits({ counts, email, githubSignIn, waitUntil }: CodeMailDeps) {
  const github = githubSignIn ? '; until then, sign in with GitHub' : '';
  let reserved: { reservation: Reservation; emailCounts: Taken[] } | undefined;
  let notice: string | undefined;
  return {
    /** Hand the code's email to the provider after the answer; a refused send gives the email's counts back. */
    send(to: string, text: { subject: string; text: string }) {
      const sending = reserved;
      reserved = undefined;
      // The before hook reserved for every path that sends a code.
      if (!sending) throw new Error(`no mail reserved for a code to ${to}`);
      waitUntil(
        sending.reservation.send({ to, ...text }).catch(async (err: unknown) => {
          await giveBackAll(counts, sending.emailCounts);
          console.error('sign-in code email failed', err);
        }),
      );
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
              if (typeof raw !== 'string') return undefined;
              // Lower-cased as Better Auth keys the stored code.
              const address = raw.toLowerCase();
              const tries = `code-tries:${address}`;
              if (TRY_PATHS.has(ctx.path)) {
                if ((await counts.take(tries, TRIES)) === undefined) throw refused();
                return undefined;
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
                { key: `code-sends:${address}`, window: SENDS, refusal: refused },
                { key: `code-sends-day:${address}`, window: SENDS_A_DAY, refusal: refused },
              ]);
              const emailCounts = taken.slice(1);

              const spent = await email.spentCodePools();
              if (spent.member && spent.new) {
                await giveBackAll(counts, emailCounts);
                throw new APIError('SERVICE_UNAVAILABLE', {
                  code: 'CODE_NOT_SENT',
                  message: `We can send no more sign-in codes today. Email sign-in works again at 00:00 UTC${github}.`,
                });
              }
              notice = spent.member || spent.new ? `If no code arrives within two minutes, email sign-in may be paused until 00:00 UTC${github}.` : undefined;
              const found = await ctx.context.internalAdapter.findUserByEmail(address);
              const settled = found !== null && Date.now() - found.user.createdAt.getTime() >= SETTLED_MS;
              const reservation = await email.reserve({ pool: settled ? 'member-code' : 'new-code' });
              // Answered as a code that went, and no code made, so the email's last one still works.
              if (!reservation) return ctx.json({ success: true, notice });
              reserved = { reservation, emailCounts };
              return undefined;
            }),
          },
        ],
        after: [
          {
            matcher: (ctx: { path?: string }) => Boolean(ctx.path && SEND_PATHS.has(ctx.path)),
            handler: createAuthMiddleware(async (ctx) => {
              const told = notice;
              const returned = ctx.context.returned;
              // Better Auth sends no code on some paths, such as a password reset for an email with no account.
              const unused = reserved;
              notice = undefined;
              reserved = undefined;
              await unused?.reservation.release();
              if (told === undefined || returned instanceof Error || typeof returned !== 'object' || returned === null) return undefined;
              return ctx.json({ ...returned, notice: told });
            }),
          },
        ],
      },
      // Better Auth runs no after hook when the endpoint fails with an internal error, so whatever is still reserved
      // when the response goes out was not sent: its pool count and the email's counts go back.
      onResponse: async () => {
        const left = reserved;
        reserved = undefined;
        notice = undefined;
        if (!left) return undefined;
        await left.reservation.release();
        await giveBackAll(counts, left.emailCounts);
        return undefined;
      },
    } satisfies BetterAuthPlugin,
  };
}
