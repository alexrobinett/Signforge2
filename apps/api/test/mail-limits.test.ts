// Outgoing mail's limits: the day's budget in separate pools (src/email); sign-in codes per network and per email, a new
// account's codes from the pool for emails with no account, and answers that never tell whether an email has an account
// (src/auth/code-limits.ts); invitations per org, inviter and recipient, spending nothing when not sent
// (src/auth/invite-limits.ts); no member's text in an invitation's subject (src/auth/org-names.ts); and a code or an
// invitation whose email failed answers 503.
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BudgetedEmailSender,
  dailyLimit,
  dailyPools,
  type EmailMessage,
  emailSenderFor,
  MailBudgetSpent,
  type MailPool,
  RecordingEmailSender,
} from '../src/email';
import { Client, email, nextIp, testApp } from './client';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2027-02-01T09:00:00Z');
const INVITE = '/api/auth/organization/invite-member';
const SEND = '/api/auth/email-otp/send-verification-otp';
const SIGN_IN = '/api/auth/sign-in/email-otp';

afterEach(() => void vi.useRealTimers());

/** A signed-in owner of a new org named `name`. */
async function owner(t: ReturnType<typeof testApp>, name: string) {
  const c = new Client(t);
  await c.signIn(email('owner'));
  const org = await c.createOrg(name);
  return { c, org };
}

/** An outbox that records only what a budget of `daily` a day lets through, as the Worker's sender would send it. */
function budgeted(daily: number) {
  class BudgetedOutbox extends RecordingEmailSender {
    private readonly budget = new BudgetedEmailSender({ send: (m) => super.send(m) }, env.DB, daily);
    override send(m: EmailMessage) {
      return this.budget.send(m);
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

  // About 60 requests: a time bound only, which no assertion depends on.
  it('refuse an inviter past 20 a day and an org past 50, and spend nothing of an org the inviter is not in', { timeout: 30_000 }, async () => {
    clockAt(T0);
    const t = testApp();
    const { c: first, org } = await owner(t, 'Busy Org');
    const invite = (who: Client, i: number) => who.post(INVITE, { email: email(`team-${i}`), role: 'viewer', organizationId: org.id });

    // An outsider naming this org is refused by Better Auth, and spends nothing of its day.
    const outsider = await owner(t, 'Outsider Org');
    for (let i = 0; i < 3; i++) expect((await invite(outsider.c, i)).status).toBe(400);

    // The first owner: 19 invitations, and the 20th brings in a second owner.
    for (let i = 0; i < 19; i++) expect((await invite(first, i)).status).toBe(200);
    const second = new Client(t);
    await second.signIn(email('second'));
    await second.join(first, org.id, 'owner');
    const past = await invite(first, 50);
    expect(past.status).toBe(429);
    expect(await past.json()).toMatchObject({ message: expect.stringMatching(/You sent too many invitations today/) });

    // The second: 19, and the 20th brings in a third; the third's ten bring the org to 50, its eleventh refused.
    for (let i = 0; i < 19; i++) expect((await invite(second, 100 + i)).status).toBe(200);
    const third = new Client(t);
    await third.signIn(email('third'));
    await third.join(second, org.id, 'owner');
    for (let i = 0; i < 10; i++) expect((await invite(third, 200 + i)).status).toBe(200);
    const full = await invite(third, 300);
    expect(full.status).toBe(429);
    expect(await full.json()).toMatchObject({ message: expect.stringMatching(/This organization sent too many invitations today/) });

    vi.setSystemTime(T0 + DAY);
    expect((await invite(third, 400)).status).toBe(200);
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
  const message = (pool: MailPool): EmailMessage => ({ to: 'someone@signforge.test', subject: 's', text: 't', pool });

  it('is split into pools that sum to the limit, with what rounding leaves to members’ codes', () => {
    expect(dailyPools(10)).toEqual({ 'member-code': 5, 'new-code': 2, invitation: 2, alert: 1 });
    expect(dailyPools(100)).toEqual({ 'member-code': 40, 'new-code': 20, invitation: 25, alert: 15 });
  });

  it('counts each pool apart, so one spent leaves the others whole, and starts again the next UTC day', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const inner = new RecordingEmailSender();
    let now = Date.parse('2027-03-01T23:00:00Z');
    const sender = new BudgetedEmailSender(inner, env.DB, 10, () => now);

    for (let i = 0; i < 2; i++) await sender.send(message('invitation'));
    await expect(sender.send(message('invitation'))).rejects.toThrow(MailBudgetSpent);
    expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/all 2 of 2027-03-01's invitation messages are spent/));
    for (let i = 0; i < 2; i++) await sender.send(message('new-code'));
    const newSpent = await sender.send(message('new-code')).catch((e: unknown) => e);
    expect(newSpent).toEqual(expect.objectContaining({ pool: 'new-code', codesPaused: false }));
    await sender.send(message('alert'));
    for (let i = 0; i < 5; i++) await sender.send(message('member-code'));
    const memberSpent = await sender.send(message('member-code')).catch((e: unknown) => e);
    expect(memberSpent).toEqual(expect.objectContaining({ pool: 'member-code', codesPaused: true }));
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/all 5 of 2027-03-01's member-code messages are spent/));
    expect(inner.messages).toHaveLength(10);

    now = Date.parse('2027-03-02T00:00:00Z');
    await sender.send(message('invitation'));
    expect(inner.messages).toHaveLength(11);
  });

  it('gives back the count of a send that failed', async () => {
    const inner = { send: vi.fn<(m: EmailMessage) => Promise<void>>().mockRejectedValueOnce(new Error('rejected')).mockResolvedValue(undefined) };
    const sender = new BudgetedEmailSender(inner, env.DB, 10, () => Date.parse('2027-03-03T09:00:00Z'));
    await expect(sender.send(message('alert'))).rejects.toThrow('rejected');
    await sender.send(message('alert'));
    expect(inner.send).toHaveBeenCalledTimes(2);
  });

  it('takes a malformed EMAIL_DAILY_LIMIT as the default, logged, and keeps sending', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(dailyLimit(undefined)).toBe(100);
    expect(dailyLimit('')).toBe(100);
    expect(dailyLimit('250')).toBe(250);
    for (const bad of ['1e3', '-5', '0', ' 10', 'lots']) expect(dailyLimit(bad), bad).toBe(100);
    expect(error).toHaveBeenCalledTimes(5);
    expect(() => emailSenderFor({ ...env, ENVIRONMENT: 'prod', EMAIL_FROM: 'SignForge <a@b.test>', EMAIL_DAILY_LIMIT: 'lots' })).not.toThrow();
  });

  it('keeps members’ codes when strangers make new accounts and ask for codes to them', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = testApp({ outbox: budgeted(20) });
    const memberEmail = email('real-member');
    clockAt(Date.parse('2027-03-05T09:00:00Z'));
    await new Client(t).signIn(memberEmail);

    // Two days on: four new accounts, then codes to them again and again. Each is under a day old, so every code to it
    // comes from the pool for emails with no account (4 of 20), and none from the members'.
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
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    clockAt(Date.parse('2027-03-09T09:00:00Z'));
    const t = testApp({ outbox: budgeted(100) });
    const { c, org } = await owner(t, 'Busy Inviter');
    for (let i = 0; i < 20; i++) expect((await c.post(INVITE, { email: email(`sink-${i}`), role: 'viewer', organizationId: org.id })).status).toBe(200);
    expect((await c.post(INVITE, { email: email('sink-20'), role: 'viewer', organizationId: org.id })).status).toBe(429);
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

  it('when the pool for emails with no account is spent and the members’ is not', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const at = Date.parse('2027-05-02T09:00:00Z');
    const t = testApp({ outbox: budgeted(10) });
    const known = await settledMember(t, at);
    for (let i = 0; i < 2; i++) await new Client(t).post(SEND, { email: email(`spend-${i}`), type: 'sign-in' });
    const nobody = email('nobody');
    const unknown = await answer(await new Client(t).post(SEND, { email: nobody, type: 'sign-in' }));
    const member = await answer(await new Client(t).post(SEND, { email: known, type: 'sign-in' }));
    expect(unknown.status).toBe(200);
    expect(member).toEqual(unknown);
    // Only the member's code went; the other is not kept either.
    expect(t.outbox.last(nobody)).toBeUndefined();
    expect(t.outbox.last(known)?.text).toMatch(/\d{8}/);
  });

  it('when both code pools are spent: 503, saying when mail is back, and GitHub where it is set up', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const at = Date.parse('2027-05-14T09:00:00Z');
    // Of 5 a day: 3 for members' codes and 1 for codes to emails with no account.
    const t = testApp({ outbox: budgeted(5) });
    const known = await settledMember(t, at);
    await new Client(t).post(SEND, { email: email('spend'), type: 'sign-in' });
    for (let i = 0; i < 3; i++) await new Client(t).post(SEND, { email: known, type: 'sign-in' });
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

describe('a sign-in code whose email failed', () => {
  it('answers 503, the code deleted so it never signs in, and spends none of the email’s codes', async () => {
    let failing = true;
    class Failing extends RecordingEmailSender {
      override async send(m: EmailMessage): Promise<void> {
        // Recorded first only so the test can try the code the email would have carried.
        await super.send(m);
        if (failing) throw new Error('rejected by the provider');
      }
    }
    clockAt(T0);
    const t = testApp({ outbox: new Failing() });
    const to = email('unsent');
    const asker = new Client(t);
    const res = await asker.post(SEND, { email: to, type: 'sign-in' });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'CODE_NOT_SENT', message: expect.stringMatching(/Try again in a few minutes/) });
    const rows = await env.DB.prepare('SELECT identifier FROM verification WHERE identifier = ?').bind(`sign-in-otp-${to}`).all();
    expect(rows.results).toHaveLength(0);
    expect((await new Client(t).post(SIGN_IN, { email: to, otp: asker.codeFor(to) })).status).toBe(400);

    // Four more failures, then five codes that go: an hour's five, none spent on the failures.
    for (let i = 1; i < 5; i++) {
      vi.setSystemTime(T0 + i * MIN);
      expect((await new Client(t).post(SEND, { email: to, type: 'sign-in' })).status).toBe(503);
    }
    failing = false;
    for (let i = 5; i < 10; i++) {
      vi.setSystemTime(T0 + i * MIN);
      expect((await new Client(t).post(SEND, { email: to, type: 'sign-in' })).status).toBe(200);
    }
  });
});
