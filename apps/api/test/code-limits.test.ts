// Sign-in codes per email (src/auth/code-limits.ts): guesses from many addresses at one email are refused once its
// tries are spent, the right code too, until the hour ends; and an email is sent only so many codes an hour.
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { Client, email, testApp } from './client';

const HOUR = 60 * 60_000;
const T0 = Date.parse('2027-01-04T09:00:00Z');
const SEND = '/api/auth/email-otp/send-verification-otp';
const SIGN_IN = '/api/auth/sign-in/email-otp';

/** A code that is not `code`, of its length. */
const wrongFor = (code: string, n: number) => String((Number(code) + 1 + n) % 10 ** code.length).padStart(code.length, '0');

describe('sign-in codes per email', () => {
  afterEach(() => void vi.useRealTimers());

  it('refuses guesses at one email from many addresses once its tries are spent, the right code too, until the hour ends', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0 - 2 * HOUR);
    const t = testApp();
    const victimEmail = email('victim');
    const victim = new Client(t);
    await victim.signIn(victimEmail);
    const org = await victim.createOrg('Victim Org');

    // A new address for every request, as the attack used: a code, then three wrong guesses at it, again and again.
    // A minute a round: Better Auth finds an email's newest code by when it was stored.
    const statuses: number[] = [];
    let code = '';
    for (let round = 0; round < 4; round++) {
      vi.setSystemTime(T0 + round * 60_000);
      const asker = new Client(t);
      expect((await asker.post(SEND, { email: victimEmail, type: 'sign-in' })).status).toBe(200);
      code = asker.codeFor(victimEmail);
      for (let g = 0; g < 3; g++) statuses.push((await new Client(t).post(SIGN_IN, { email: victimEmail, otp: wrongFor(code, g) })).status);
    }
    // Ten tries an hour: the eleventh and twelfth are refused before the code is checked.
    expect(statuses).toEqual([...Array(10).fill(400), 429, 429]);
    expect(code).toMatch(/^\d{8}$/);

    // The right code, from an address that never asked, is refused too; so is a new code, in any case.
    const right = await new Client(t).post(SIGN_IN, { email: victimEmail, otp: code });
    expect(right.status).toBe(429);
    expect(await right.json()).toMatchObject({ code: 'CODE_LIMIT_FOR_EMAIL' });
    const sent = t.outbox.messages.length;
    expect((await new Client(t).post(SEND, { email: victimEmail.toUpperCase(), type: 'sign-in' })).status).toBe(429);
    expect(t.outbox.messages).toHaveLength(sent);
    expect((await new Client(t).post('/api/auth/email-otp/check-verification-otp', { email: victimEmail, type: 'sign-in', otp: code })).status).toBe(429);

    // An hour after the first try the owner signs in again.
    vi.setSystemTime(T0 + HOUR);
    const owner = new Client(t);
    await owner.signIn(victimEmail);
    await owner.setActive(org.id);
    expect((await owner.session()).body.organization).toEqual({ id: org.id, role: 'owner' });
  });

  it('sends an email five codes an hour, whatever the address or case it is asked with', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const t = testApp();
    const addr = email('codes');
    const asks = [addr, addr.toUpperCase(), addr, addr, addr, addr];
    const statuses = [];
    for (const [i, asked] of asks.entries()) {
      vi.setSystemTime(T0 + i * 60_000);
      statuses.push((await new Client(t).post(SEND, { email: asked, type: 'sign-in' })).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(t.outbox.messages.filter((m) => m.to === addr)).toHaveLength(5);

    // The tries are not spent, so the last code sent still signs in.
    const c = new Client(t);
    expect((await c.post(SIGN_IN, { email: addr, otp: c.codeFor(addr) })).status).toBe(200);

    vi.setSystemTime(T0 + HOUR);
    expect((await new Client(t).post(SEND, { email: addr, type: 'sign-in' })).status).toBe(200);
  });

  it('counts in D1, so another isolate sees the same count', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const addr = email('isolates');
    // Each request from its own app, as each isolate builds one.
    for (let i = 0; i < 5; i++) expect((await new Client(testApp()).post(SEND, { email: addr, type: 'sign-in' })).status).toBe(200);
    expect((await new Client(testApp()).post(SEND, { email: addr, type: 'sign-in' })).status).toBe(429);
    const row = await env.DB.prepare('SELECT count FROM limit_counts WHERE key = ?').bind(`code-sends:${addr}`).first<{ count: number }>();
    expect(row?.count).toBe(5);
  });

  it('drops the counts whose windows ended in the 01:00 UTC run', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const addr = email('expired');
    await new Client(testApp()).post(SEND, { email: addr, type: 'sign-in' });
    const row = () => env.DB.prepare('SELECT count FROM limit_counts WHERE key = ?').bind(`code-sends:${addr}`).first();
    expect(await row()).not.toBeNull();
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ scheduledTime: Date.parse('2027-01-05T01:00:00Z'), cron: '* * * * *' }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await row()).toBeNull();
  });
});
