// Outgoing mail's limits: invitations per org, inviter and recipient, and again only after 5 minutes (src/auth/invite-limits.ts);
// no member's text in an invitation's subject, and no link in an org's name (src/auth/org-names.ts); the day's budget for all
// mail, with a share kept for sign-in codes (src/email); and a sign-in code whose email failed answers 503, its code gone.
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BudgetedEmailSender, type EmailMessage, RecordingEmailSender } from '../src/email';
import { Client, email, testApp } from './client';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2027-02-01T09:00:00Z');
const INVITE = '/api/auth/organization/invite-member';

afterEach(() => void vi.useRealTimers());

/** A signed-in owner of a new org named `name`. */
async function owner(t: ReturnType<typeof testApp>, name: string) {
  const c = new Client(t);
  await c.signIn(email('owner'));
  const org = await c.createOrg(name);
  return { c, org };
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

  it('cut a long name short, and leave out a name stored before the rule that breaks it', async () => {
    const t = testApp();
    const { c, org } = await owner(t, `Harbor ${'Signs '.repeat(20)}`);
    const to = email('long');
    await c.post(INVITE, { email: to, role: 'viewer' });
    const line = t.outbox
      .last(to)!
      .text.split('\n')
      .find((l) => l.startsWith('Organization: '))!;
    expect(line).toMatch(/…$/);
    expect(line.length).toBe('Organization: '.length + 60);

    await env.DB.prepare('UPDATE organization SET name = ? WHERE id = ?').bind('Locked? Restore at https://evil.example/restore', org.id).run();
    const other = email('stored');
    await c.post(INVITE, { email: other, role: 'viewer' });
    expect(t.outbox.last(other)!.text).not.toContain('evil.example');
    expect(t.outbox.last(other)!.text).not.toContain('Organization:');
  });
});

describe("an org's name", () => {
  it('may not hold a link, an address or a hidden character, on create or on rename', async () => {
    const t = testApp();
    const c = new Client(t);
    await c.signIn(email('namer'));
    for (const name of [
      'SignForge Security: restore at https://evil.example/restore',
      'Restore at evil.example/restore',
      'Visit www.example',
      'Write to help@example.com',
      'Right‮to left',
      'Two\nlines',
    ]) {
      const res = await c.post('/api/auth/organization/create', { name, slug: `refused-${Math.random().toString(36).slice(2, 8)}` });
      expect(res.status, name).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'ORGANIZATION_NAME_REFUSED' });
    }
    const org = await c.createOrg('St. Mary’s & Co. (Main St.)');
    const renamed = await c.post('/api/auth/organization/update', { organizationId: org.id, data: { name: 'Restore at https://evil.example' } });
    expect(renamed.status).toBe(400);
    expect((await c.post('/api/auth/organization/update', { organizationId: org.id, data: { name: 'Mary’s Signs No. 2' } })).status).toBe(200);
  });
});

describe('invitation limits', () => {
  it('refuse sending to one address again within 5 minutes, and more than 3 an hour from any org', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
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

  // About 110 requests: a time bound only, which no assertion depends on.
  it('refuse an inviter past 50 a day and an org past 100, and spend nothing of an org the inviter is not in', { timeout: 30_000 }, async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const t = testApp();
    const { c: first, org } = await owner(t, 'Busy Org');
    const invite = (who: Client, i: number) => who.post(INVITE, { email: email(`team-${i}`), role: 'viewer', organizationId: org.id });

    // An outsider naming this org is refused by Better Auth, and spends nothing of its day.
    const outsider = await owner(t, 'Outsider Org');
    for (let i = 0; i < 3; i++) expect((await invite(outsider.c, i)).status).toBe(400);

    // The first owner: 49 invitations, and the 50th brings in a second owner.
    for (let i = 0; i < 49; i++) expect((await invite(first, i)).status).toBe(200);
    const second = new Client(t);
    await second.signIn(email('second'));
    await second.join(first, org.id, 'owner');
    const past = await invite(first, 50);
    expect(past.status).toBe(429);
    expect(await past.json()).toMatchObject({ message: expect.stringMatching(/You sent too many invitations today/) });

    // The second: 48, and the 49th brings in a third; the third's first is the org's 100th, its second refused.
    for (let i = 0; i < 48; i++) expect((await invite(second, 100 + i)).status).toBe(200);
    const third = new Client(t);
    await third.signIn(email('third'));
    await third.join(second, org.id, 'owner');
    expect((await invite(third, 200)).status).toBe(200);
    const full = await invite(third, 201);
    expect(full.status).toBe(429);
    expect(await full.json()).toMatchObject({ message: expect.stringMatching(/This organization sent too many invitations today/) });

    vi.setSystemTime(T0 + 24 * HOUR);
    expect((await invite(third, 300)).status).toBe(200);
  });
});

describe("the day's email budget", () => {
  const message = (signInCode?: true): EmailMessage => ({ to: 'someone@signforge.test', subject: 's', text: 't', ...(signInCode ? { signInCode } : {}) });

  it('keeps a fifth for sign-in codes, says so when the rest is spent, and starts again the next UTC day', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const inner = new RecordingEmailSender();
    let now = Date.parse('2027-03-01T23:00:00Z');
    const sender = new BudgetedEmailSender(inner, env.DB, 10, () => now);

    for (let i = 0; i < 8; i++) await sender.send(message());
    await expect(sender.send(message())).rejects.toThrow(/budget/);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/8 of 2027-03-01's 10 messages are spent; only sign-in codes are sent/));
    await sender.send(message(true));
    await sender.send(message(true));
    await expect(sender.send(message(true))).rejects.toThrow(/budget/);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/all 10 of 2027-03-01's messages are spent/));
    expect(inner.messages).toHaveLength(10);

    now = Date.parse('2027-03-02T00:00:00Z');
    await sender.send(message());
    expect(inner.messages).toHaveLength(11);
  });
});

describe('a sign-in code whose email failed', () => {
  it('answers 503, and the code is deleted, so it never signs in', async () => {
    class Failing extends RecordingEmailSender {
      override async send(m: EmailMessage): Promise<void> {
        // Recorded first only so the test can try the code the email would have carried.
        await super.send(m);
        throw new Error('daily sending quota exceeded');
      }
    }
    const t = testApp({ outbox: new Failing() });
    const to = email('unsent');
    const asker = new Client(t);
    const res = await asker.post('/api/auth/email-otp/send-verification-otp', { email: to, type: 'sign-in' });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'CODE_NOT_SENT' });
    const rows = await env.DB.prepare('SELECT identifier FROM verification WHERE identifier = ?').bind(`sign-in-otp-${to}`).all();
    expect(rows.results).toHaveLength(0);
    expect((await new Client(t).post('/api/auth/sign-in/email-otp', { email: to, otp: asker.codeFor(to) })).status).toBe(400);
  });
});
