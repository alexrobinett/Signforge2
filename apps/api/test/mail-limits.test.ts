// Outgoing mail's limits: the day's budget in separate pools, with each org's share of the shared ones (src/email);
// sign-in codes per network and per email, a new account's codes from the pool for new emails, answers that never tell
// whether an email has an account and wait on no provider (src/auth/code-limits.ts); invitations per org, inviter and
// recipient, spending nothing when not sent (src/auth/invite-limits.ts); no member's text in an invitation's subject
// (src/auth/org-names.ts); and a failed invitation answers 503.
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BudgetedEmailSender,
  dailyLimit,
  dailyPools,
  type EmailMessage,
  type EmailText,
  emailSenderFor,
  MailBudgetSpent,
  type MailSlot,
  orgShare,
  type Reservation,
  RecordingEmailSender,
  sendNow,
} from '../src/email';
import { Client, email, nextIp, testApp } from './client';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2027-02-01T09:00:00Z');
const INVITE = '/api/auth/organization/invite-member';
const SEND = '/api/auth/email-otp/send-verification-otp';
const SIGN_IN = '/api/auth/sign-in/email-otp';
/** Each org's and inviter's invitations a day at the default 100 messages: a fifth of the invitation pool's 25. */
const INVITES_A_DAY = orgShare(dailyPools(100).invitation);

afterEach(() => void vi.useRealTimers());

/** A signed-in owner of a new org named `name`. */
async function owner(t: ReturnType<typeof testApp>, name: string) {
  const c = new Client(t);
  await c.signIn(email('owner'));
  const org = await c.createOrg(name);
  return { c, org };
}

/**
 * An outbox that records only what a budget of `daily` a day lets through, as the Worker's sender would send it, and
 * whose provider holds every send while `held` is set.
 */
function budgeted(daily: number) {
  class BudgetedOutbox extends RecordingEmailSender {
    /** Every message handed to the provider, sent or not yet. */
    readonly handed: EmailMessage[] = [];
    held: Promise<void> | undefined;
    private readonly budget = new BudgetedEmailSender(
      {
        send: async (m) => {
          this.handed.push(m);
          await this.held;
          await super.send(m);
        },
      },
      env.DB,
      daily,
    );
    override reserve(slot: MailSlot): Promise<Reservation | undefined> {
      return this.budget.reserve(slot);
    }
    override spentCodePools() {
      return this.budget.spentCodePools();
    }
  }
  return new BudgetedOutbox();
}

/** Status and body, to compare two answers whole. */
async function answer(res: Response) {
  return { status: res.status, body: await res.text() };
}

/** Fake the clock from `at`. */
function clockAt(at: number) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
}

const quiet = () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
};

describe('invitation emails', () => {
  it('say who sent them before the org, and keep members’ text out of the subject', async () => {
    const t = testApp();
    const { c } = await owner(t, 'Harbor Signs');
    const to = email('invitee');
    expect((await c.post(INVITE, { email: to, role: 'viewer' })).status).toBe(200);
    const mail = t.outbox.last(to)!;
    expect(mail.subject).toBe('You were invited to an organization on SignForge');
    const me = (await c.session()).body.user.email;
    expect(mail.text.indexOf(`${me} invited you`)).toBe(0);
    expect(mail.text).toContain('\n\nOrganization: Harbor Signs\n\n');
  });

  it('cut a long name between characters, and leave out a name that reads as a link or was stored before the rule', async () => {
    const t = testApp();
    const { c, org } = await owner(t, `Harbor ${'🇳🇿 '.repeat(40)}`);
    const to = email('long');
    await c.post(INVITE, { email: to, role: 'viewer' });
    const line = t.outbox
      .last(to)!
      .text.split('\n')
      .find((l) => l.startsWith('Organization: '))!;
    const shown = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(line.slice('Organization: '.length))].map((s) => s.segment);
    expect(shown).toHaveLength(60);
    expect(shown.at(-1)).toBe('…');
    expect(shown.at(-2)).toMatch(/^(🇳🇿| )$/u);

    for (const [i, name] of ['Locked? Restore at https://evil.example/restore', 'Two\r\nlines'].entries()) {
      await env.DB.prepare('UPDATE organization SET name = ? WHERE id = ?').bind(name, org.id).run();
      const other = email(`stored-${i}`);
      await c.post(INVITE, { email: other, role: 'viewer' });
      expect(t.outbox.last(other)!.text).not.toContain('Organization:');
    }
  });
});

describe("an org's name", () => {
  it('may not hold a hidden character or a line break, on create or on rename; one that reads as a link is kept out of mail', async () => {
    const t = testApp();
    const c = new Client(t);
    await c.signIn(email('namer'));
    for (const name of ['Right‮to left', 'Two\nlines', 'Zero​width']) {
      const res = await c.post('/api/auth/organization/create', { name, slug: `refused-${Math.random().toString(36).slice(2, 8)}` });
      expect(res.status, name).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'ORGANIZATION_NAME_REFUSED' });
    }
    const org = await c.createOrg('Node.js Meetup');
    expect((await c.post('/api/auth/organization/update', { organizationId: org.id, data: { name: 'Two\nlines' } })).status).toBe(400);
    expect((await c.post('/api/auth/organization/update', { organizationId: org.id, data: { name: 'Mary’s Signs No. 2' } })).status).toBe(200);
    expect((await c.post('/api/auth/organization/update', { organizationId: org.id, data: { name: 'help@example.com' } })).status).toBe(200);
    const to = email('meetup');
    await c.post(INVITE, { email: to, role: 'viewer', organizationId: org.id });
    expect(t.outbox.last(to)!.text).not.toContain('example.com');
  });
});

describe('invitation limits', () => {
  it('refuse sending to one address again within 5 minutes, and more than 3 an hour from any org', async () => {
    clockAt(T0);
    const t = testApp();
    const a = await owner(t, 'Resend One');
    const to = email('flooded');
    expect((await a.c.post(INVITE, { email: to, role: 'viewer' })).status).toBe(200);
    vi.setSystemTime(T0 + MIN);
    const again = await a.c.post(INVITE, { email: to, role: 'viewer', resend: true });
    expect(again.status).toBe(429);
    expect(await again.json()).toMatchObject({ code: 'INVITATION_LIMIT' });
    vi.setSystemTime(T0 + 5 * MIN);
    expect((await a.c.post(INVITE, { email: to.toUpperCase(), role: 'viewer', resend: true })).status).toBe(200);

    // Two more orgs: the third invitation this hour goes, the fourth does not.
    const b = await owner(t, 'Resend Two');
    expect((await b.c.post(INVITE, { email: to, role: 'viewer' })).status).toBe(200);
    const c = await owner(t, 'Resend Three');
    expect((await c.c.post(INVITE, { email: to, role: 'viewer' })).status).toBe(429);
    expect(t.outbox.messages.filter((m) => m.to === to)).toHaveLength(3);

    vi.setSystemTime(T0 + HOUR);
    expect((await c.c.post(INVITE, { email: to, role: 'viewer' })).status).toBe(200);
  });

  // About 20 requests: a time bound only, which no assertion depends on.
  it('refuse an inviter and an org past their share of the day’s invitations, and spend nothing of an org the inviter is not in', {
    timeout: 30_000,
  }, async () => {
    clockAt(T0);
    const t = testApp();
    const { c: first, org } = await owner(t, 'Busy Org');
    const invite = (who: Client, i: number) => who.post(INVITE, { email: email(`team-${i}`), role: 'viewer', organizationId: org.id });

    // An outsider naming this org is refused by Better Auth, and spends nothing of its day.
    const outsider = await owner(t, 'Outsider Org');
    for (let i = 0; i < 3; i++) expect((await invite(outsider.c, i)).status).toBe(400);

    // The first owner: all but one, and the last brings in a second owner.
    for (let i = 0; i < INVITES_A_DAY - 1; i++) expect((await invite(first, i)).status).toBe(200);
    const second = new Client(t);
    await second.signIn(email('second'));
    await second.join(first, org.id, 'owner');
    const past = await invite(first, 50);
    expect(past.status).toBe(429);
    expect(await past.json()).toMatchObject({ message: expect.stringMatching(/You sent too many invitations today/) });

    // The org's share is spent too.
    const full = await invite(second, 100);
    expect(full.status).toBe(429);
    expect(await full.json()).toMatchObject({ message: expect.stringMatching(/This organization sent too many invitations today/) });

    vi.setSystemTime(T0 + DAY);
    expect((await invite(second, 200)).status).toBe(200);
  });

  it('leave a third org its invitations when two others spend all of theirs', { timeout: 30_000 }, async () => {
    quiet();
    clockAt(Date.parse('2027-07-12T09:00:00Z'));
    const t = testApp({ outbox: budgeted(100) });
    for (const name of ['Busy A', 'Busy B']) {
      const { c, org } = await owner(t, name);
      const statuses: number[] = [];
      for (let i = 0; i <= INVITES_A_DAY; i++)
        statuses.push((await c.post(INVITE, { email: email(`sink-${i}`), role: 'viewer', organizationId: org.id })).status);
      expect(statuses).toEqual([...Array(INVITES_A_DAY).fill(200), 429]);
    }
    const { c, org } = await owner(t, 'Third');
    const colleague = email('colleague');
    expect((await c.post(INVITE, { email: colleague, role: 'viewer', organizationId: org.id })).status).toBe(200);
    expect(t.outbox.last(colleague)).toBeDefined();
  });

  it('spend nothing on an invitation Better Auth refuses, for want of permission or of a role it takes', async () => {
    clockAt(T0);
    const t = testApp();
    const { c: own, org } = await owner(t, 'Refusals Org');
    const viewer = new Client(t);
    await viewer.signIn(email('viewer'));
    await viewer.join(own, org.id, 'viewer');
    const wanted = email('wanted');
    expect((await viewer.post(INVITE, { email: wanted, role: 'viewer', organizationId: org.id })).status).toBe(403);
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(T0 + i * MIN);
      expect((await own.post(INVITE, { email: wanted, role: 'nonsense', organizationId: org.id })).status).toBe(400);
    }
    expect((await own.post(INVITE, { email: wanted, role: 'viewer', organizationId: org.id })).status).toBe(200);
    expect(t.outbox.messages.filter((m) => m.to === wanted)).toHaveLength(1);
  });
});

describe("the day's email budget", () => {
  const text: EmailText = { to: 'someone@signforge.test', subject: 's', text: 't' };
  const send = (sender: BudgetedEmailSender, slot: MailSlot) => sendNow(sender, { ...text, ...slot });

  it('is split into pools that sum to the limit, none of them empty, with what rounding leaves to members’ codes', () => {
    expect(dailyPools(4)).toEqual({ 'member-code': 1, 'new-code': 1, invitation: 1, alert: 1 });
    expect(dailyPools(10)).toEqual({ 'member-code': 5, 'new-code': 2, invitation: 2, alert: 1 });
    expect(dailyPools(100)).toEqual({ 'member-code': 40, 'new-code': 20, invitation: 25, alert: 15 });
    for (let daily = 4; daily <= 200; daily++) {
      const pools = Object.values(dailyPools(daily));
      expect(
        pools.reduce((a, b) => a + b),
        String(daily),
      ).toBe(daily);
      expect(Math.min(...pools), String(daily)).toBeGreaterThan(0);
    }
  });

  it('sends one of each kind at the smallest limit, and raises a smaller one to it, logged', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const small of ['1', '2', '3']) expect(dailyLimit(small), small).toBe(4);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/at least 4, not "1"; using 4$/));
    const inner = new RecordingEmailSender();
    const sender = new BudgetedEmailSender(inner, env.DB, 4, () => Date.parse('2027-07-17T09:00:00Z'));
    for (const slot of [{ pool: 'alert', orgId: 'org_a' }, { pool: 'invitation' }, { pool: 'new-code' }, { pool: 'member-code' }] satisfies MailSlot[])
      await send(sender, slot);
    expect(inner.messages).toHaveLength(4);
  });

  it('counts each pool apart, so one spent leaves the others whole, and starts again the next UTC day', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const inner = new RecordingEmailSender();
    let now = Date.parse('2027-03-01T23:00:00Z');
    const sender = new BudgetedEmailSender(inner, env.DB, 10, () => now);

    for (let i = 0; i < 2; i++) await send(sender, { pool: 'invitation' });
    await expect(send(sender, { pool: 'invitation' })).rejects.toThrow(MailBudgetSpent);
    expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/all 2 of 2027-03-01's invitation messages are spent/));
    for (let i = 0; i < 2; i++) await send(sender, { pool: 'new-code' });
    expect(await sender.spentCodePools()).toEqual({ member: false, new: true });
    await send(sender, { pool: 'alert', orgId: 'org_a' });
    for (let i = 0; i < 5; i++) await send(sender, { pool: 'member-code' });
    await expect(send(sender, { pool: 'member-code' })).rejects.toThrow(MailBudgetSpent);
    expect(await sender.spentCodePools()).toEqual({ member: true, new: true });
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/all 5 of 2027-03-01's member-code messages are spent/));
    expect(inner.messages).toHaveLength(10);

    now = Date.parse('2027-03-02T00:00:00Z');
    await send(sender, { pool: 'invitation' });
    expect(inner.messages).toHaveLength(11);
  });

  it('gives each org a share of the alert pool, so one org’s burst leaves the others’ alerts going', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const inner = new RecordingEmailSender();
    const sender = new BudgetedEmailSender(inner, env.DB, 100, () => Date.parse('2027-03-04T09:00:00Z'));
    const share = orgShare(dailyPools(100).alert);
    for (let i = 0; i < share; i++) await send(sender, { pool: 'alert', orgId: 'org_burst' });
    await expect(send(sender, { pool: 'alert', orgId: 'org_burst' })).rejects.toThrow(MailBudgetSpent);
    for (const org of ['org_b', 'org_c']) await send(sender, { pool: 'alert', orgId: org });
    expect(inner.messages).toHaveLength(share + 2);
  });

  it('gives back the counts of a send that failed', async () => {
    const inner = { send: vi.fn<(m: EmailMessage) => Promise<void>>().mockRejectedValueOnce(new Error('rejected')).mockResolvedValue(undefined) };
    const sender = new BudgetedEmailSender(inner, env.DB, 4, () => Date.parse('2027-03-03T09:00:00Z'));
    await expect(send(sender, { pool: 'invitation' })).rejects.toThrow('rejected');
    await send(sender, { pool: 'invitation' });
    expect(inner.send).toHaveBeenCalledTimes(2);
  });

  it('takes a malformed EMAIL_DAILY_LIMIT as the default, logged once, and keeps sending', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(dailyLimit(undefined)).toBe(100);
    expect(dailyLimit('')).toBe(100);
    expect(dailyLimit('250')).toBe(250);
    for (const bad of ['1e3', '-5', '0', ' 10', 'lots']) expect(dailyLimit(bad), bad).toBe(100);
    for (let i = 0; i < 3; i++) dailyLimit('lots');
    expect(error).toHaveBeenCalledTimes(5);
    expect(() => emailSenderFor({ ...env, ENVIRONMENT: 'prod', EMAIL_FROM: 'SignForge <a@b.test>', EMAIL_DAILY_LIMIT: 'lots' })).not.toThrow();
  });

  it('keeps members’ codes when strangers make new accounts and ask for codes to them', async () => {
    quiet();
    const t = testApp({ outbox: budgeted(20) });
    const memberEmail = email('real-member');
    clockAt(Date.parse('2027-03-05T09:00:00Z'));
    await new Client(t).signIn(memberEmail);

    // Two days on: four new accounts, then codes to them again and again. Each is under a day old, so every code to it
    // comes from the pool for new emails (4 of 20), and none from the members'.
    clockAt(Date.parse('2027-03-07T09:00:00Z'));
    const fresh: string[] = [];
    for (let i = 0; i < 4; i++) {
      const e = email(`fresh-${i}`);
      await new Client(t).signIn(e);
      fresh.push(e);
    }
    const before = t.outbox.messages.length;
    for (let round = 0; round < 4; round++) for (const e of fresh) expect((await new Client(t).post(SEND, { email: e, type: 'sign-in' })).status).toBe(200);
    expect(t.outbox.messages).toHaveLength(before);

    const member = new Client(t);
    expect((await member.post(SEND, { email: memberEmail, type: 'sign-in' })).status).toBe(200);
    expect((await member.post(SIGN_IN, { email: memberEmail, otp: member.codeFor(memberEmail) })).status).toBe(200);
  });

  it('keeps sign-in codes when one account sends all the invitations it may', { timeout: 30_000 }, async () => {
    quiet();
    clockAt(Date.parse('2027-03-09T09:00:00Z'));
    const t = testApp({ outbox: budgeted(100) });
    const { c, org } = await owner(t, 'Busy Inviter');
    for (let i = 0; i < INVITES_A_DAY; i++)
      expect((await c.post(INVITE, { email: email(`sink-${i}`), role: 'viewer', organizationId: org.id })).status).toBe(200);
    expect((await c.post(INVITE, { email: email('sink-past'), role: 'viewer', organizationId: org.id })).status).toBe(429);
    const newcomer = email('newcomer');
    expect((await new Client(t).post(SEND, { email: newcomer, type: 'sign-in' })).status).toBe(200);
    expect(t.outbox.last(newcomer)).toBeDefined();
  });
});

describe('a code request answers the same whether or not the email has an account', () => {
  /** A member whose account is older than a day, and so draws on the members' pool. */
  async function settledMember(t: ReturnType<typeof testApp>, at: number) {
    clockAt(at - 2 * DAY);
    const known = email('known');
    await new Client(t).signIn(known);
    vi.setSystemTime(at);
    return known;
  }

  it('past the limit per network', async () => {
    const t = testApp();
    const known = await settledMember(t, T0);
    const ip = nextIp();
    for (let i = 0; i < 20; i++) {
      vi.setSystemTime(T0 + i * MIN);
      expect((await new Client(t, ip).post(SEND, { email: email(`burn-${i}`), type: 'sign-in' })).status).toBe(200);
    }
    vi.setSystemTime(T0 + 30 * MIN);
    const unknown = await answer(await new Client(t, ip).post(SEND, { email: email('nobody'), type: 'sign-in' }));
    vi.setSystemTime(T0 + 31 * MIN);
    const member = await answer(await new Client(t, ip).post(SEND, { email: known, type: 'sign-in' }));
    expect(unknown.status).toBe(429);
    expect(member).toEqual(unknown);
    expect(JSON.parse(unknown.body)).toMatchObject({ code: 'CODE_LIMIT_FOR_NETWORK' });

    vi.setSystemTime(T0 + HOUR);
    expect((await new Client(t, ip).post(SEND, { email: email('later'), type: 'sign-in' })).status).toBe(200);
  });

  it('with no pool spent: 200 and no notice', async () => {
    const at = Date.parse('2027-05-01T09:00:00Z');
    const t = testApp({ outbox: budgeted(100) });
    const known = await settledMember(t, at);
    const unknown = await answer(await new Client(t).post(SEND, { email: email('nobody'), type: 'sign-in' }));
    const member = await answer(await new Client(t).post(SEND, { email: known, type: 'sign-in' }));
    expect(unknown).toEqual({ status: 200, body: JSON.stringify({ success: true }) });
    expect(member).toEqual(unknown);
  });

  it('when the pool for new emails is spent and the members’ is not: 200 with the same notice, and the email’s last code still works', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const at = Date.parse('2027-05-02T09:00:00Z');
    const t = testApp({ outbox: budgeted(10) });
    const known = await settledMember(t, at);
    // A new email asks first, while the pool has room; another spends the rest.
    const nobody = email('nobody');
    const first = new Client(t);
    expect(await first.ok(SEND, { email: nobody, type: 'sign-in' })).toEqual({ success: true });
    const code = first.codeFor(nobody);
    await new Client(t).post(SEND, { email: email('spend'), type: 'sign-in' });

    const unknown = await answer(await new Client(t).post(SEND, { email: nobody, type: 'sign-in' }));
    const member = await answer(await new Client(t).post(SEND, { email: known, type: 'sign-in' }));
    expect(unknown.status).toBe(200);
    expect(member).toEqual(unknown);
    expect(JSON.parse(unknown.body)).toEqual({
      success: true,
      notice: expect.stringMatching(/^If no code arrives within two minutes, email sign-in may be paused until 00:00 UTC\.$/),
    });
    // Only the member's code went; the new email's earlier code still signs in.
    expect(t.outbox.messages.filter((m) => m.to === nobody)).toHaveLength(1);
    expect(t.outbox.last(known)?.text).toMatch(/\d{8}/);
    expect((await new Client(t).post(SIGN_IN, { email: nobody, otp: code })).status).toBe(200);
  });

  it('when the members’ pool is spent and the other is not: the same notice, naming GitHub where it is set up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const at = Date.parse('2027-05-06T09:00:00Z');
    // Of 10 a day: 5 for members' codes, 2 for new emails.
    const t = testApp({ outbox: budgeted(10) });
    const known = await settledMember(t, at);
    const other = await settledMember(t, at);
    for (let i = 0; i < 5; i++) await new Client(t).post(SEND, { email: other, type: 'sign-in' });
    const withGitHub = { ...env, GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 'secret' };
    const unknown = await answer(await new Client(t, nextIp(), withGitHub).post(SEND, { email: email('nobody'), type: 'sign-in' }));
    const member = await answer(await new Client(t, nextIp(), withGitHub).post(SEND, { email: known, type: 'sign-in' }));
    expect(unknown.status).toBe(200);
    expect(member).toEqual(unknown);
    expect(JSON.parse(unknown.body)).toMatchObject({ notice: expect.stringMatching(/until 00:00 UTC; until then, sign in with GitHub\.$/) });
  });

  it('when both code pools are spent: 503, saying when mail is back, and GitHub where it is set up', async () => {
    quiet();
    const at = Date.parse('2027-05-14T09:00:00Z');
    // Of 5 a day: 2 for members' codes and 1 for new emails.
    const t = testApp({ outbox: budgeted(5) });
    const known = await settledMember(t, at);
    await new Client(t).post(SEND, { email: email('spend'), type: 'sign-in' });
    for (let i = 0; i < 2; i++) await new Client(t).post(SEND, { email: known, type: 'sign-in' });
    const withGitHub = { ...env, GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 'secret' };
    const unknown = await answer(await new Client(t, nextIp(), withGitHub).post(SEND, { email: email('nobody'), type: 'sign-in' }));
    const member = await answer(await new Client(t, nextIp(), withGitHub).post(SEND, { email: known, type: 'sign-in' }));
    expect(unknown.status).toBe(503);
    expect(member).toEqual(unknown);
    expect(JSON.parse(unknown.body)).toMatchObject({
      code: 'CODE_NOT_SENT',
      message: expect.stringMatching(/works again at 00:00 UTC; until then, sign in with GitHub/),
    });
    const plain = await new Client(t).post(SEND, { email: email('plain'), type: 'sign-in' });
    expect(await plain.json()).toMatchObject({ message: expect.not.stringMatching(/GitHub/) });
  });

  it('past the codes an email gets in a day', async () => {
    const t = testApp();
    const known = await settledMember(t, T0);
    const nobody = email('nobody');
    // Five an hour; the day's ten are spent in the second hour.
    for (let i = 0; i < 10; i++) {
      vi.setSystemTime(T0 + Math.floor(i / 5) * HOUR + (i % 5) * MIN);
      expect((await new Client(t).post(SEND, { email: nobody, type: 'sign-in' })).status).toBe(200);
      // The known email's first code was its sign-in, two days ago, in another day's count.
      expect((await new Client(t).post(SEND, { email: known, type: 'sign-in' })).status).toBe(200);
    }
    vi.setSystemTime(T0 + 3 * HOUR);
    const unknown = await answer(await new Client(t).post(SEND, { email: nobody, type: 'sign-in' }));
    const member = await answer(await new Client(t).post(SEND, { email: known, type: 'sign-in' }));
    expect(unknown.status).toBe(429);
    expect(member).toEqual(unknown);
    vi.setSystemTime(T0 + DAY);
    expect((await new Client(t).post(SEND, { email: nobody, type: 'sign-in' })).status).toBe(200);
  });

  it('before the provider answers: the reply waits on no send, for either', async () => {
    const at = Date.parse('2027-05-20T09:00:00Z');
    const outbox = budgeted(100);
    const t = testApp({ outbox });
    const known = await settledMember(t, at);
    let release = () => {};
    outbox.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handed = outbox.handed.length;
    const askers = [new Client(t), new Client(t)];
    const unknown = await answer(await askers[0]!.post(SEND, { email: email('nobody'), type: 'sign-in' }));
    const member = await answer(await askers[1]!.post(SEND, { email: known, type: 'sign-in' }));
    expect(unknown).toEqual({ status: 200, body: JSON.stringify({ success: true }) });
    expect(member).toEqual(unknown);
    // Both handed to a provider that has not answered.
    expect(outbox.handed.length - handed).toBe(2);
    release();
    await Promise.all(askers.map((a) => a.settled()));
    expect(t.outbox.last(known)).toBeDefined();
  });
});

describe('codes per network', () => {
  it('count an IPv6 address by its /64', async () => {
    clockAt(T0);
    const t = testApp();
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      vi.setSystemTime(T0 + i * MIN);
      statuses.push((await new Client(t, `2001:db8:1:2::${(i + 1).toString(16)}`).post(SEND, { email: email(`v6-${i}`), type: 'sign-in' })).status);
    }
    expect(statuses).toEqual([...Array(20).fill(200), 429]);
    expect((await new Client(t, '2001:db8:1:3::1').post(SEND, { email: email('v6-next'), type: 'sign-in' })).status).toBe(200);
  });
});

describe('an invitation whose email failed', () => {
  it('answers 503, is saved and audited as not sent, and can be resent at once, spending nothing', async () => {
    let fail = true;
    class Flaky extends RecordingEmailSender {
      override async send(m: EmailMessage): Promise<void> {
        if (fail && m.pool === 'invitation') throw new Error('daily sending quota exceeded');
        await super.send(m);
      }
    }
    clockAt(T0);
    const t = testApp({ outbox: new Flaky() });
    const { c, org } = await owner(t, 'Quiet Org');
    const to = email('unreached');
    const res = await c.post(INVITE, { email: to, role: 'viewer' });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'INVITATION_NOT_SENT' });
    const invitations = (await (await c.get('/api/auth/organization/list-invitations')).json()) as { id: string; email: string; status: string }[];
    const saved = invitations.find((i) => i.email === to);
    expect(saved).toMatchObject({ status: 'pending' });
    const audited = await env.DB.prepare("SELECT detail_json AS d FROM audit_log WHERE org_id = ? AND action = 'invite_member' AND target_id = ?")
      .bind(org.id, saved!.id)
      .first<{ d: string }>();
    expect(JSON.parse(audited!.d)).toMatchObject({ email: to, emailSent: false });

    fail = false;
    vi.setSystemTime(T0 + 2 * MIN);
    expect((await c.post(INVITE, { email: to, role: 'viewer', resend: true })).status).toBe(200);
    expect(t.outbox.last(to)?.subject).toBe('You were invited to an organization on SignForge');
  });
});

describe('a code request Better Auth fails with an internal error', () => {
  it('gives back the pool’s count and the email’s', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    clockAt(Date.parse('2027-08-02T09:00:00Z'));
    // Of 4 a day: 1 for codes to new emails.
    const t = testApp({ outbox: budgeted(4) });
    const to = email('broken');
    // With nowhere to store a code, Better Auth's endpoint throws after the pool and the email were counted.
    await env.DB.prepare('ALTER TABLE verification RENAME TO verification_away').run();
    try {
      for (let i = 0; i < 5; i++) expect((await new Client(t).post(SEND, { email: to, type: 'sign-in' })).status).toBe(500);
    } finally {
      await env.DB.prepare('ALTER TABLE verification_away RENAME TO verification').run();
    }
    // The pool's one code and the email's five this hour are all still there.
    const asker = new Client(t);
    expect(await asker.ok(SEND, { email: to, type: 'sign-in' })).toEqual({ success: true });
    expect(asker.codeFor(to)).toMatch(/^\d{8}$/);
  });
});

describe('a sign-in code the provider refused', () => {
  it('was answered 200 already; the failure is logged and spends none of the email’s codes', async () => {
    let failing = true;
    class Refusing extends RecordingEmailSender {
      override async send(m: EmailMessage): Promise<void> {
        if (failing) throw new Error('rejected by the provider');
        await super.send(m);
      }
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    clockAt(T0);
    const t = testApp({ outbox: new Refusing() });
    const to = email('unsent');
    // Five refused, then five that go: an hour's five, none spent on the refusals.
    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(T0 + i * MIN);
      const asker = new Client(t);
      expect((await asker.post(SEND, { email: to, type: 'sign-in' })).status).toBe(200);
      await asker.settled();
    }
    expect(error).toHaveBeenCalledWith('sign-in code email failed', expect.any(Error));
    failing = false;
    for (let i = 5; i < 10; i++) {
      vi.setSystemTime(T0 + i * MIN);
      expect((await new Client(t).post(SEND, { email: to, type: 'sign-in' })).status).toBe(200);
    }
    expect(t.outbox.messages.filter((m) => m.to === to)).toHaveLength(5);
  });
});
