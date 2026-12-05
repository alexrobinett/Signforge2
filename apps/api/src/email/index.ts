/**
 * Outgoing email behind one small interface, so the provider can change without touching auth.
 *
 * A send is two steps: `reserve` counts the message against the day's budget and says whether it may go, and the
 * reservation's `send` hands it to the provider. A caller that must answer before the provider does (a sign-in code,
 * ../auth/code-limits.ts) reserves, answers, and sends in `waitUntil`; the rest call `sendNow`.
 *
 * - `RecordingEmailSender`: keeps every message, so tests can read a sign-in code, and logs it, so a developer
 *   running `wrangler dev` sees the code in the terminal. Counts nothing. Used in dev.
 * - `BudgetedEmailSender`: Cloudflare Email Sending through the Worker's `send_email` binding (`CloudflareProvider`),
 *   within the day's budget in pools by kind, so a flood of one kind can spend neither the account's sending quota nor
 *   another kind's share of it. The default outside dev (owner decision Q3 is open; see docs/tickets/M3-09).
 */
import { countReached, giveBackCount, takeCount } from '@signforge/db';

/** Sign-in codes to members, codes to emails with no account (or a new one), invitations, and alerts and other operational mail. */
export type MailPool = 'member-code' | 'new-code' | 'invitation' | 'alert';

export interface EmailText {
  to: string;
  subject: string;
  text: string;
  html?: string;
}
/** Which of the day's pools a message is counted in, and for an alert, the org it is for, which gets only a share. */
export type MailSlot = { pool: 'member-code' | 'new-code' | 'invitation' } | { pool: 'alert'; orgId: string };
/** A message as sent, with the pool it was counted in. */
export type EmailMessage = EmailText & MailSlot;

/** A message counted against the budget, to hand to the provider; a send that fails gives its counts back. */
export interface Reservation {
  send(text: EmailText): Promise<void>;
  /** Give the counts back unsent, for a message that turned out to have nothing to send. */
  release(): Promise<void>;
}

export interface EmailSender {
  /** Count one message against `slot` for the day, or undefined if its pool (or its org's share) is spent: none may go. */
  reserve(slot: MailSlot): Promise<Reservation | undefined>;
  /** Which code pools are spent for the day, the same for every caller. */
  spentCodePools(): Promise<{ member: boolean; new: boolean }>;
}

/** Reserve and send, for a caller that waits for the provider; a spent pool throws `MailBudgetSpent`. */
export async function sendNow(sender: EmailSender, message: EmailMessage): Promise<void> {
  const reservation = await sender.reserve(message);
  if (!reservation) throw new MailBudgetSpent(message.pool);
  await reservation.send(message);
}

/** A message refused because its pool, or its org's share of it, is spent for the UTC day; nothing was sent. */
export class MailBudgetSpent extends Error {
  constructor(readonly pool: MailPool) {
    super(`the day's ${pool} email budget is spent`);
  }
}

/** Something that sends one message, with no budget of its own. */
interface Provider {
  send(message: EmailMessage): Promise<void>;
}

export class RecordingEmailSender implements EmailSender, Provider {
  readonly messages: EmailMessage[] = [];
  constructor(private readonly log = false) {}

  async send(message: EmailMessage): Promise<void> {
    this.messages.push(message);
    if (this.log) console.log(`[email] to ${message.to}: ${message.subject}\n${message.text}`);
  }

  async reserve(slot: MailSlot): Promise<Reservation | undefined> {
    return { send: (text) => this.send({ ...text, ...slot }), release: async () => {} };
  }

  async spentCodePools() {
    return { member: false, new: false };
  }

  /** The newest message to `to`, if any. */
  last(to: string): EmailMessage | undefined {
    return this.messages.findLast((m) => m.to === to);
  }
}

export class CloudflareProvider implements Provider {
  /** `from` must be an address on a domain onboarded to Email Sending. */
  constructor(
    private readonly binding: SendEmail,
    private readonly from: string,
  ) {}

  async send({ to, subject, text, html }: EmailMessage): Promise<void> {
    // Throws on a rejected send (unverified sender, suppressed recipient, quota).
    await this.binding.send({ from: this.from, to, subject, text, ...(html ? { html } : {}) });
  }
}

const DAY_MS = 24 * 60 * 60_000;
/** Messages a UTC day when `EMAIL_DAILY_LIMIT` is unset or unreadable: under what Cloudflare gives a new account. */
const DEFAULT_DAILY_LIMIT = 100;

/**
 * Each pool's share of the day's messages, each counted apart, so one running out never touches another. Anyone may
 * ask for a code to an email with no account, or one made in the last day (../auth/code-limits.ts), so those come from
 * their own pool and never from the members'. Members' codes are most members' only way in, and take what rounding
 * leaves (`dailyPools`).
 */
const SHARES: Record<MailPool, number> = { 'member-code': 0.4, 'new-code': 0.2, invitation: 0.25, alert: 0.15 };
const POOLS: MailPool[] = ['member-code', 'new-code', 'invitation', 'alert'];
/** The smallest `EMAIL_DAILY_LIMIT` that gives every pool at least one message. */
const LEAST_DAILY_LIMIT = POOLS.length;

/**
 * Each pool's messages a day out of `daily` (at least `LEAST_DAILY_LIMIT`), summing to it: each share rounded down but
 * never to 0, the rest to members' codes.
 */
export function dailyPools(daily: number): Record<MailPool, number> {
  const pools: Record<MailPool, number> = { 'member-code': 0, 'new-code': 0, invitation: 0, alert: 0 };
  for (const pool of POOLS) pools[pool] = Math.max(1, Math.floor(daily * SHARES[pool]));
  pools['member-code'] += daily - POOLS.reduce((sum, pool) => sum + pools[pool], 0);
  return pools;
}

/** The most one org may have of a pool shared by every org (invitations, alerts) a day: a fifth, and never under 2. */
export function orgShare(pool: number): number {
  return Math.min(pool, Math.max(2, Math.floor(pool / 5)));
}

/**
 * Counts every message against its pool for the UTC day in D1, which every isolate shares, before it is sent, and an
 * alert against its org's share of the alert pool too. Past either, nothing is sent and the operator's log says so.
 */
export class BudgetedEmailSender implements EmailSender {
  private readonly pools: Record<MailPool, number>;
  constructor(
    private readonly provider: Provider,
    private readonly db: D1Database,
    daily: number,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.pools = dailyPools(daily);
  }

  private day(now: number) {
    return new Date(now).toISOString().slice(0, 10);
  }

  async reserve(slot: MailSlot): Promise<Reservation | undefined> {
    const now = this.now();
    const day = this.day(now);
    const counts: { key: string; limit: number }[] = [{ key: `mail:${slot.pool}:${day}`, limit: this.pools[slot.pool] }];
    if (slot.pool === 'alert') counts.unshift({ key: `mail:alert:${slot.orgId}:${day}`, limit: orgShare(this.pools.alert) });
    const taken: { key: string; resetsAt: number }[] = [];
    for (const { key, limit } of counts) {
      const resetsAt = await takeCount(this.db, key, { limit, ms: DAY_MS }, now);
      if (resetsAt === undefined) {
        for (const t of taken) await giveBackCount(this.db, t.key, t.resetsAt);
        const log = slot.pool === 'member-code' ? console.error : console.warn;
        log(
          `email budget: all ${limit} of ${day}'s ${key.split(':').slice(1, -1).join(' ')} messages are spent; none is sent until 00:00 UTC (EMAIL_DAILY_LIMIT)`,
        );
        return undefined;
      }
      taken.push({ key, resetsAt });
    }
    const release = async () => {
      for (const t of taken) await giveBackCount(this.db, t.key, t.resetsAt);
    };
    return {
      send: async (text) => {
        try {
          await this.provider.send({ ...text, ...slot });
        } catch (err) {
          await release();
          throw err;
        }
      },
      release,
    };
  }

  async spentCodePools() {
    const now = this.now();
    const day = this.day(now);
    const spent = (pool: MailPool) => countReached(this.db, `mail:${pool}:${day}`, { limit: this.pools[pool], ms: DAY_MS }, now);
    return { member: await spent('member-code'), new: await spent('new-code') };
  }
}

/** Each malformed value is logged once per isolate, not on every request. */
const reported = new Set<string>();

/**
 * `EMAIL_DAILY_LIMIT`, a whole number of at least `LEAST_DAILY_LIMIT`. Unset or empty (`${EMAIL_DAILY_LIMIT?}` in
 * wrangler.jsonc) it is the default. A whole number under the least is raised to it, as the nearest the operator
 * meant; anything else is the default. Either is logged once as an error, so a typo stops neither requests nor mail.
 */
export function dailyLimit(value: string | undefined): number {
  if (value === undefined || value === '') return DEFAULT_DAILY_LIMIT;
  const whole = /^[1-9]\d*$/.test(value);
  if (whole && Number(value) >= LEAST_DAILY_LIMIT) return Number(value);
  const used = whole ? LEAST_DAILY_LIMIT : DEFAULT_DAILY_LIMIT;
  if (!reported.has(value)) {
    reported.add(value);
    console.error(`EMAIL_DAILY_LIMIT must be a whole number of at least ${LEAST_DAILY_LIMIT}, not ${JSON.stringify(value)}; using ${used}`);
  }
  return used;
}

/** One per isolate, so `wrangler dev` keeps a history; nothing depends on it surviving. */
const devOutbox = new RecordingEmailSender(true);

/** The sender for an environment: the recorder in dev, Cloudflare Email Sending within the day's budget elsewhere. */
export function emailSenderFor(env: Env): EmailSender {
  if (env.ENVIRONMENT === 'dev') return devOutbox;
  if (!env.EMAIL_FROM) throw new Error('EMAIL_FROM is not set');
  return new BudgetedEmailSender(new CloudflareProvider(env.EMAIL, env.EMAIL_FROM), env.DB, dailyLimit(env.EMAIL_DAILY_LIMIT));
}
