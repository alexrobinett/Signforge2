/**
 * Outgoing email behind one small interface, so the provider can change without touching auth.
 *
 * - `CloudflareEmailSender`: Cloudflare Email Sending through the Worker's `send_email` binding.
 *   The default outside dev (owner decision Q3 is open; see docs/tickets/M3-09).
 * - `RecordingEmailSender`: keeps every message, so tests can read a sign-in code, and logs it,
 *   so a developer running `wrangler dev` sees the code in the terminal. Used in dev.
 * - `BudgetedEmailSender`: the day's budget for all mail, outside dev, in pools by kind, so a flood of one kind can
 *   spend neither the account's sending quota nor another kind's share of it.
 */
import { countReached, giveBackCount, takeCount } from '@signforge/db';

/** Sign-in codes to members, codes to emails with no account (or a new one), invitations, and alerts and other operational mail. */
export type MailPool = 'member-code' | 'new-code' | 'invitation' | 'alert';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Which of the day's pools it is counted in (`BudgetedEmailSender`). */
  pool: MailPool;
}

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
    // its send callbacks; ../auth/code-limits.ts and ../auth/invite-limits.ts answer it.
    await this.binding.send({ from: this.from, to, subject, text, ...(html ? { html } : {}) });
  }
}

const DAY_MS = 24 * 60 * 60_000;
/** Messages a UTC day when `EMAIL_DAILY_LIMIT` is unset or unreadable: under what Cloudflare gives a new account. */
const DEFAULT_DAILY_LIMIT = 100;

/**
 * Each pool's share of the day's messages, each counted apart, so one running out never touches another. Anyone may
 * ask for a code to an email with no account, or one made in the last day (../auth/options.ts), so those come from
 * their own pool and never from the members'. Members' codes are most members' only way in, and take what rounding
 * leaves (`dailyPools`).
 */
const SHARES: Record<MailPool, number> = { 'member-code': 0.4, 'new-code': 0.2, invitation: 0.25, alert: 0.15 };
const POOLS: MailPool[] = ['member-code', 'new-code', 'invitation', 'alert'];

/** Each pool's messages a day out of `daily`, summing to it: each share rounded down, the rest to members' codes. */
export function dailyPools(daily: number): Record<MailPool, number> {
  const pools: Record<MailPool, number> = { 'member-code': 0, 'new-code': 0, invitation: 0, alert: 0 };
  for (const pool of POOLS) pools[pool] = Math.floor(daily * SHARES[pool]);
  pools['member-code'] += daily - POOLS.reduce((sum, pool) => sum + pools[pool], 0);
  return pools;
}

/** A message refused because its pool is spent for the UTC day; nothing was sent. */
export class MailBudgetSpent extends Error {
  constructor(
    readonly pool: MailPool,
    /** Both code pools are spent: no sign-in code goes to anyone until 00:00 UTC. */
    readonly codesPaused: boolean,
  ) {
    super(`the day's ${pool} email budget is spent`);
  }
}

const CODE_POOLS: MailPool[] = ['member-code', 'new-code'];

/**
 * Counts every message against its pool for the UTC day in D1, which every isolate shares, before it is sent. Past the
 * pool's amount it sends nothing, logs it for the operator, and throws `MailBudgetSpent`. A send that fails gives its
 * count back.
 */
export class BudgetedEmailSender implements EmailSender {
  private readonly pools: Record<MailPool, number>;
  constructor(
    private readonly inner: EmailSender,
    private readonly db: D1Database,
    daily: number,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.pools = dailyPools(daily);
  }

  async send(message: EmailMessage): Promise<void> {
    const now = this.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const key = (pool: MailPool) => `mail:${pool}:${day}`;
    const window = (pool: MailPool) => ({ limit: this.pools[pool], ms: DAY_MS });
    const resetsAt = await takeCount(this.db, key(message.pool), window(message.pool), now);
    if (resetsAt === undefined) {
      const other = CODE_POOLS.includes(message.pool) ? CODE_POOLS.find((p) => p !== message.pool) : undefined;
      const codesPaused = other !== undefined && (await countReached(this.db, key(other), window(other), now));
      const log = codesPaused || message.pool === 'member-code' ? console.error : console.warn;
      log(`email budget: all ${this.pools[message.pool]} of ${day}'s ${message.pool} messages are spent; none is sent until 00:00 UTC (EMAIL_DAILY_LIMIT)`);
      throw new MailBudgetSpent(message.pool, codesPaused);
    }
    try {
      await this.inner.send(message);
    } catch (err) {
      await giveBackCount(this.db, key(message.pool), resetsAt);
      throw err;
    }
  }
}

/**
 * `EMAIL_DAILY_LIMIT`, a whole number of at least 1. Unset or empty (`${EMAIL_DAILY_LIMIT?}` in wrangler.jsonc) it is
 * the default; anything else is logged as an error and the default used, so a typo stops neither requests nor mail.
 */
export function dailyLimit(value: string | undefined): number {
  if (value === undefined || value === '') return DEFAULT_DAILY_LIMIT;
  if (/^[1-9]\d*$/.test(value)) return Number(value);
  console.error(`EMAIL_DAILY_LIMIT must be a whole number of at least 1, not ${JSON.stringify(value)}; using ${DEFAULT_DAILY_LIMIT}`);
  return DEFAULT_DAILY_LIMIT;
}

/** One per isolate, so `wrangler dev` keeps a history; nothing depends on it surviving. */
const devOutbox = new RecordingEmailSender(true);

/** The sender for an environment: the recorder in dev, Cloudflare Email Sending within the day's budget elsewhere. */
export function emailSenderFor(env: Env): EmailSender {
  if (env.ENVIRONMENT === 'dev') return devOutbox;
  if (!env.EMAIL_FROM) throw new Error('EMAIL_FROM is not set');
  return new BudgetedEmailSender(new CloudflareEmailSender(env.EMAIL, env.EMAIL_FROM), env.DB, dailyLimit(env.EMAIL_DAILY_LIMIT));
}
