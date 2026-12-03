// Pairing through the default pairing server (#762, docs/proposals/screen-server.md). A screen starts on the
// directory, a member of another server types its code there, and the screen collects its credential from that
// server with a secret the directory never sees. Two instances of the app: the directory, on a database of its own,
// and the claimant, which hands codes it does not know to the directory. Each one's outbound fetches reach the other.
import type { PairHandoffResponse, PairPollResponse, PairStartResponse } from '@signforge/contract';
import { validatePairPollResponse, validatePairStartResponse } from '@signforge/contract';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashSecret } from '../src/device/credential';
import { IMAGE_RELEASE_PUBLIC_KEY } from '../src/device/pairing';
import { app } from '../src/index';
import { Client, clockLimits, email, nextIp, testApp } from './client';

const DIRECTORY = 'https://pair.test/v1/device';
// The claimant's address: Client's origin, where its members call the API.
const CLAIMANT = 'https://api.test/v1/device';
const SECOND = 'https://api2.test/v1/device';
const NOT_SIGNFORGE = 'https://elsewhere.test/v1/device';

const directory: Env = { ...clockLimits(), DB: env.DIRECTORY_DB, CMS_ORIGIN: 'https://cms.pair.test' };
const claimant: Env = { ...clockLimits(), PAIR_DIRECTORY: DIRECTORY };
const servers: Record<string, Env> = { 'pair.test': directory, 'api.test': claimant, 'api2.test': claimant };

/** Every request the directory received, as text: its URL, headers and body. */
const seenByDirectory: string[] = [];
/** The addresses each server's own requests come from. */
const SERVER_IP = '203.0.113.7';

// Every fetch, the servers' own and the screens': to a server's host, that server answers; elsewhere, a page that is
// not SignForge.
beforeEach(() => {
  seenByDirectory.length = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const bindings = servers[url.host];
    if (!bindings) return new Response('<html>Welcome to nginx</html>', { headers: { 'content-type': 'text/html' } });
    if (bindings === directory) seenByDirectory.push(`${req.url} ${JSON.stringify([...req.headers])} ${await req.clone().text()}`);
    const headers = new Headers(req.headers);
    if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', SERVER_IP);
    return app.request(new Request(req, { headers }), undefined, bindings, createExecutionContext());
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const post = (base: string, path: string, body: unknown, ip = nextIp()) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify(body) });

const randomSecret = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** A screen on the directory: its code, poll token and pair URL, and the handoff secret only it holds. */
async function screenStarts(ip = nextIp()) {
  const secret = randomSecret();
  const handoffHash = await hashSecret(secret);
  const res = await post(DIRECTORY, '/pair/start', { handoffHash }, ip);
  expect(res.status).toBe(200);
  const body = await res.json<PairStartResponse>();
  expect(validatePairStartResponse(body)).toEqual([]);
  return { ...body, secret, handoffHash, ip };
}

async function poll(base: string, pollToken: string): Promise<PairPollResponse> {
  const res = await post(base, '/pair/poll', { pollToken });
  expect(res.status).toBe(200);
  const body = await res.json<PairPollResponse>();
  expect(validatePairPollResponse(body)).toEqual([]);
  return body;
}

const handoff = (body: { code: string; api: string; token?: string }, ip = nextIp()) => post(DIRECTORY, '/pair/handoff', body, ip);
const tokenOf = (pairUrl = '') => new URL(pairUrl).hash.replace('#token=', '');
const claimInput = (code: string) => ({ code, name: 'Lobby', timezone: 'Europe/London', orientation: 'landscape' });

const t = testApp();
/** A member of an org on the claimant, and another on the directory. */
let member: Client;
let local: Client;
async function memberOn(bindings: Env, who: string) {
  const c = new Client(t, nextIp(), bindings);
  await c.signIn(email(who));
  await c.setActive((await c.createOrg(who)).id);
  return c;
}
beforeAll(async () => {
  member = await memberOn(claimant, 'claimant');
  local = await memberOn(directory, 'directory');
});

describe('a screen started on the directory', () => {
  it('is claimed on another server, and collects its credential there with its own secret', async () => {
    const s = await screenStarts();
    expect(s.pairUrl).toMatch(new RegExp(`^https://cms\\.pair\\.test/screens\\?code=${s.code}#token=[A-Za-z0-9_-]{22}$`));
    expect(await poll(DIRECTORY, s.pollToken)).toEqual({ status: 'waiting' });

    // Typed as people type it.
    const res = await member.tool('claim_screen', claimInput(s.code.toLowerCase()));
    const claimed = await res.json<{ screen: { id: string; kind: string } }>();
    expect(res.status, JSON.stringify(claimed)).toBe(200);
    expect(claimed.screen.kind).toBe('device');

    expect(await poll(DIRECTORY, s.pollToken)).toEqual({ status: 'handed-off', api: CLAIMANT });
    const paired = await poll(CLAIMANT, s.secret);
    // Dev's release key is the contract's test key, not the image's: the screen is told it.
    expect(paired).toMatchObject({ status: 'paired', screenId: claimed.screen.id, releaseKey: env.PLAYER_RELEASE_PUBLIC_KEY });
    const { credential } = paired as { credential: string };
    const manifest = await fetch(`${CLAIMANT}/manifest.json`, { headers: { authorization: `Bearer ${credential}` } });
    // Authenticated: nothing is published yet, which is a 404, not a 401.
    expect(manifest.status).toBe(404);
    // The directory keeps answering where the screen went.
    expect(await poll(DIRECTORY, s.pollToken)).toEqual({ status: 'handed-off', api: CLAIMANT });

    // The directory never saw the screen's secret or its credential, and keeps only the secret's hash.
    const seen = seenByDirectory.join('\n');
    expect(seen).toContain(s.handoffHash);
    expect(seen).not.toContain(s.secret);
    expect(seen).not.toContain(credential.split('.')[1]);
    const stored = JSON.stringify(await env.DIRECTORY_DB.prepare('SELECT * FROM pairing_codes WHERE code = ?').bind(s.code).all());
    expect(stored).toContain(s.handoffHash);
    expect(stored).not.toContain(s.secret);
    // And holding only the hash, it cannot collect: a poll token is the secret itself.
    expect((await post(CLAIMANT, '/pair/poll', { pollToken: s.handoffHash })).status).toBe(400);
  });

  it('pairs a browser screen as a browser screen', async () => {
    const secret = randomSecret();
    const res = await post(DIRECTORY, '/pair/start', { kind: 'browser', handoffHash: await hashSecret(secret) });
    const { code } = await res.json<PairStartResponse>();
    const claimed = await (await member.tool('claim_screen', claimInput(code))).json<{ screen: { kind: string } }>();
    expect(claimed.screen.kind).toBe('browser');
  });

  it('claimed on the directory itself pairs there, and no other server can take it after', async () => {
    const s = await screenStarts();
    expect((await local.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(404);
    expect((await handoff({ code: s.code, api: CLAIMANT, token: tokenOf(s.pairUrl) })).status).toBe(404);
    expect(await poll(DIRECTORY, s.pollToken)).toMatchObject({ status: 'paired' });
  });

  it('handed off cannot be claimed on the directory after', async () => {
    const s = await screenStarts();
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    expect((await local.tool('claim_screen', claimInput(s.code))).status).toBe(404);
    expect(await poll(DIRECTORY, s.pollToken)).toEqual({ status: 'handed-off', api: CLAIMANT });
  });

  it('cannot be handed off without a handoff hash: it pairs only where it started', async () => {
    const res = await post(DIRECTORY, '/pair/start', {});
    const { code, pairUrl } = await res.json<PairStartResponse>();
    expect(pairUrl).toBe(`https://cms.pair.test/screens?code=${code}`);
    expect((await member.tool('claim_screen', claimInput(code))).status).toBe(404);
    expect((await local.tool('claim_screen', claimInput(code))).status).toBe(200);
  });

  it('is handed off only while its code is open, 15 minutes', async () => {
    const START = Date.parse('2026-12-03T12:00:00Z');
    vi.setSystemTime(START);
    const early = await screenStarts();
    const late = await screenStarts();
    vi.setSystemTime(START + 15 * 60_000 - 1);
    expect((await member.tool('claim_screen', claimInput(early.code))).status).toBe(200);
    vi.setSystemTime(START + 15 * 60_000);
    expect((await member.tool('claim_screen', claimInput(late.code))).status).toBe(404);
    expect((await handoff({ code: late.code, api: CLAIMANT, token: tokenOf(late.pairUrl) })).status).toBe(404);
    expect(await poll(DIRECTORY, late.pollToken)).toEqual({ status: 'expired' });
    expect(await poll(DIRECTORY, early.pollToken)).toEqual({ status: 'handed-off', api: CLAIMANT });
  });
});

describe('a handoff', () => {
  it('raced by two servers goes to one; a replay from that one gets the same answer, from the other nothing', async () => {
    const s = await screenStarts();
    const [a, b] = await Promise.all([handoff({ code: s.code, api: CLAIMANT }), handoff({ code: s.code, api: SECOND })]);
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    const [won, lost] = a.status === 200 ? [CLAIMANT, SECOND] : [SECOND, CLAIMANT];
    const answer: PairHandoffResponse = { kind: 'device', handoffHash: s.handoffHash };
    expect(await (a.status === 200 ? a : b).json()).toEqual(answer);
    const replay = await handoff({ code: s.code, api: won });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(answer);
    expect((await handoff({ code: s.code, api: lost })).status).toBe(404);
    expect(await poll(DIRECTORY, s.pollToken)).toEqual({ status: 'handed-off', api: won });
  });

  it('raced by two orgs on the claiming server pairs the screen with one of them', async () => {
    const other = await memberOn(claimant, 'claimant-two');
    const s = await screenStarts();
    const results = await Promise.all([member.tool('claim_screen', claimInput(s.code)), other.tool('claim_screen', claimInput(s.code))]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    const winner = await results.find((r) => r.status === 200)!.json<{ screen: { id: string } }>();
    expect(await poll(CLAIMANT, s.secret)).toMatchObject({ status: 'paired', screenId: winner.screen.id });
    // A later claim of the same code, which the directory answers again for this server, pairs nothing more.
    expect((await other.tool('claim_screen', claimInput(s.code))).status).toBe(404);
  });

  it('to a server that is not SignForge is refused, and the code stays open', async () => {
    const s = await screenStarts();
    const res = await handoff({ code: s.code, api: NOT_SIGNFORGE, token: tokenOf(s.pairUrl) });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'invalid_input' });
    for (const api of ['http://api.test/v1/device', 'https://api.test/v1/device?x=1', 'https://user@api.test/v1/device'])
      expect((await handoff({ code: s.code, api })).status, api).toBe(400);
    expect(await poll(DIRECTORY, s.pollToken)).toEqual({ status: 'waiting' });
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
  });

  it('with a wrong token is refused like a wrong code', async () => {
    const s = await screenStarts();
    expect((await handoff({ code: s.code, api: CLAIMANT, token: 'A'.repeat(22) })).status).toBe(404);
    expect(await poll(DIRECTORY, s.pollToken)).toEqual({ status: 'waiting' });
  });
});

describe('guessing', () => {
  // Failed handoffs count across the server, so each test has an hour of its own.
  it('lets one address hand off 10 codes a minute', async () => {
    vi.setSystemTime(Date.parse('2026-12-04T09:00:00Z'));
    const ip = nextIp();
    for (let i = 0; i < 10; i++) expect((await handoff({ code: 'ZZZZZZ', api: CLAIMANT }, ip)).status, `guess ${i + 1}`).toBe(404);
    const refused = await handoff({ code: 'ZZZZZZ', api: CLAIMANT }, ip);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
  });

  it('after 100 failed handoffs in an hour, from any addresses, takes a typed code only with its QR token', async () => {
    const HOUR = Date.parse('2026-12-05T09:00:00Z');
    vi.setSystemTime(HOUR);
    const s = await screenStarts();
    const wrong = s.code.startsWith('A') ? 'BBBBBB' : 'AAAAAA';
    for (let i = 0; i < 100; i++) expect((await handoff({ code: wrong, api: CLAIMANT })).status, `guess ${i + 1}`).toBe(404);

    // The right code, typed: refused before it is looked at, so the answer says nothing about it.
    const typed = await handoff({ code: s.code, api: CLAIMANT });
    expect(typed.status).toBe(403);
    expect(await typed.json()).toMatchObject({ error: 'token_required' });
    const claim = await member.tool('claim_screen', claimInput(s.code));
    expect(claim.status).toBe(429);
    expect(await claim.json()).toMatchObject({ error: 'rate_limited', message: expect.stringContaining('QR code') });
    expect(await poll(DIRECTORY, s.pollToken)).toEqual({ status: 'waiting' });

    // With the token from the screen's QR code it goes through.
    const withToken = await member.tool('claim_screen', { ...claimInput(s.code), token: tokenOf(s.pairUrl) });
    expect(withToken.status).toBe(200);
    expect(await poll(DIRECTORY, s.pollToken)).toEqual({ status: 'handed-off', api: CLAIMANT });

    // An hour on, typed codes work again.
    vi.setSystemTime(HOUR + 3_600_000);
    const next = await screenStarts();
    expect((await member.tool('claim_screen', claimInput(next.code))).status).toBe(200);
  });
});

describe('a server with no PAIR_DIRECTORY', () => {
  it('answers a code it does not know itself, asking no other server', async () => {
    const own = await memberOn(env, 'no-directory');
    const s = await screenStarts();
    const calls = vi.mocked(fetch).mock.calls.length;
    expect((await own.tool('claim_screen', claimInput(s.code))).status).toBe(404);
    expect(vi.mocked(fetch).mock.calls.length).toBe(calls);
  });
});

describe('the release key', () => {
  it('is named only when the server signs with a key the image does not carry', async () => {
    const pairedWith = async (key: string) => {
      const bindings = { ...directory, PLAYER_RELEASE_PUBLIC_KEY: key };
      servers['pair.test'] = bindings;
      try {
        const s = await screenStarts();
        expect((await local.tool('claim_screen', claimInput(s.code))).status).toBe(200);
        return poll(DIRECTORY, s.pollToken);
      } finally {
        servers['pair.test'] = directory;
      }
    };
    expect(await pairedWith(IMAGE_RELEASE_PUBLIC_KEY)).not.toHaveProperty('releaseKey');
    expect(await pairedWith('')).not.toHaveProperty('releaseKey');
  });

  it("is the image's own, device/pi/player-release.pub", () => {
    expect(env.RELEASE_PUB_FILE.replace(/-----[A-Z ]+-----/g, '').replace(/\s/g, '')).toBe(IMAGE_RELEASE_PUBLIC_KEY);
  });
});
