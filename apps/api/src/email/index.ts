/**
 * Outgoing email behind one small interface, so the provider can change without touching auth.
 *
 * - `CloudflareEmailSender`: Cloudflare Email Sending through the Worker's `send_email` binding.
 *   The default outside dev (owner decision Q3 is open; see docs/tickets/M3-09).
 * - `RecordingEmailSender`: keeps every message, so tests can read a sign-in code, and logs it,
 *   so a developer running `wrangler dev` sees the code in the terminal. Used in dev.
 * - `BudgetedEmailSender`: the day's budget for all mail, outside dev, so a flood of mail cannot spend the
 *   account's sending quota unseen and leave members unable to get a sign-in code.
 */
import { takeCount } from '@signforge/db';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /**
   * A sign-in code, to a `member` (an address with an account) or a `new-address`, which may use more or less of the
   * day's budget than other mail (`BudgetedEmailSender`).
   */
  signInCode?: SignInCodeTo;
}

export type SignInCodeTo = 'member' | 'new-address';

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

export class RecordingEmailSender implements EmailSender {
  readonly messages: EmailMessage[] = [];
  constructor(private readonly log = false) {}

  async send(message: EmailMessage): Promise<void> {
    this.messages.push(message);
    if (this.log) console.log(`[email] to ${message.to}: ${message.subject}\n${message.text}`);
  }

  /** The newest message to `to`, if any. */
  last(to: string): EmailMessage | undefined {
    return this.messages.findLast((m) => m.to === to);
  }
}

export class CloudflareEmailSender implements EmailSender {
  /** `from` must be an address on a domain onboarded to Email Sending. */
  constructor(
    private readonly binding: SendEmail,
    private readonly from: string,
  ) {}

  async send({ to, subject, text, html }: EmailMessage): Promise<void> {
    // Throws on a rejected send (unverified sender, suppressed recipient, quota). Better Auth only logs a throw from
    // its send callbacks; for a sign-in code ../auth/options.ts answers 503 and deletes the code.
    await this.binding.send({ from: this.from, to, subject, text, ...(html ? { html } : {}) });
  }
}

const DAY_MS = 24 * 60 * 60_000;
/** Messages a UTC day when `EMAIL_DAILY_LIMIT` is unset: under what Cloudflare gives a new account. */
const DEFAULT_DAILY_LIMIT = 100;
/**
 * How much of the day's budget each kind of mail may reach. Anyone may ask for a code to an address with no account,
 * so those stop at half and can never spend what members need to sign in; other mail (invitations, alerts) stops at
 * 80%; members' codes may use the last of it.
 */
const SHARE: Record<SignInCodeTo | 'other', number> = { 'new-address': 0.5, other: 0.8, member: 1 };

/**
 * Counts every message against the UTC day's budget in D1, which every isolate shares, before it is sent; past
 * its kind's share (`SHARE`) the send throws, nothing is sent, and the operator is told in the log.
 */
export class BudgetedEmailSender implements EmailSender {
  constructor(
    private readonly inner: EmailSender,
    private readonly db: D1Database,
    private readonly daily: number,
    private readonly now: () => number = Date.now,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    const now = this.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const kind = message.signInCode ?? 'other';
    const limit = Math.floor(this.daily * SHARE[kind]);
    if ((await takeCount(this.db, `mail:${day}`, { limit, ms: DAY_MS }, now)) === undefined) {
      if (kind === 'member')
        console.error(`email budget: all ${this.daily} of ${day}'s messages are spent; no mail is sent until 00:00 UTC (EMAIL_DAILY_LIMIT)`);
      else {
        const stopped = kind === 'other' ? 'only sign-in codes are sent' : 'no codes go to addresses with no account';
        console.warn(`email budget: ${limit} of ${day}'s ${this.daily} messages are spent; ${stopped} until 00:00 UTC (EMAIL_DAILY_LIMIT)`);
      }
      throw new Error(`the day's email budget is spent`);
    }
    await this.inner.send(message);
  }
}

/** `EMAIL_DAILY_LIMIT`, a whole number of at least 1, or the default; anything else fails loudly rather than send unbudgeted. */
function dailyLimit(value: string | undefined): number {
  if (value === undefined) return DEFAULT_DAILY_LIMIT;
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`EMAIL_DAILY_LIMIT must be a whole number of at least 1, not ${JSON.stringify(value)}`);
  return Number(value);
}

/** One per isolate, so `wrangler dev` keeps a history; nothing depends on it surviving. */
const devOutbox = new RecordingEmailSender(true);

/** The sender for an environment: the recorder in dev, Cloudflare Email Sending within the day's budget elsewhere. */
export function emailSenderFor(env: Env): EmailSender {
  if (env.ENVIRONMENT === 'dev') return devOutbox;
  if (!env.EMAIL_FROM) throw new Error('EMAIL_FROM is not set');
  return new BudgetedEmailSender(new CloudflareEmailSender(env.EMAIL, env.EMAIL_FROM), env.DB, dailyLimit(env.EMAIL_DAILY_LIMIT));
}
