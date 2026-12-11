// Pairing through the default pairing server (#762, docs/proposals/screen-server.md). A screen starts on the
// directory, a member of another server types its code there, and the screen collects its credential from that
// server with a signature the directory cannot make. Two instances of the app: the directory, on a database of its
// own, and claimants, which hand codes they do not know to the directory. Each one's outbound fetches reach the other.
import type { PairHandoffResponse, PairPollResponse, PairStartResponse } from '@signforge/contract';
import {
  HANDOFF_POLL_CONTEXT,
  validatePairPollResponse,
  validatePairStartResponse,
  validatePairStatusResponse,
  validateServerIdentity,
} from '@signforge/contract';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { scoped } from '@signforge/db';
import { TOOLS } from '@signforge/tools';
import { IMAGE_RELEASE_PUBLIC_KEY, releasePublicKey, vouchProof } from '../src/device/pairing';
import { app } from '../src/index';
import { Client, clockLimits, email, nextIp, testApp } from './client';

/** Every test starts at this time and moves it only by offsets from it: nothing here reads the real clock. */
const T0 = Date.parse('2026-11-02T09:00:00Z');
vi.setSystemTime(T0);

const DIRECTORY = 'https://pair.test/v1/device';
// The claimant's address: Client's origin, where its members call the API.
const CLAIMANT = 'https://api.test/v1/device';
const SECOND = 'https://api2.test/v1/device';
const NOT_SIGNFORGE = 'https://elsewhere.test/v1/device';
/** A host that answers every request with one fixed body, a poll's and a vouch's alike. */
const FIXED = 'https://fixed.test/v1/device';

const directory: Env = { ...clockLimits(), DB: env.DIRECTORY_DB, CMS_ORIGIN: 'https://cms.pair.test' };
/** A claiming server at `api`: its own device API base, on the test database. */
const claimantAt = (api: string): Env => ({ ...clockLimits(), PAIR_DIRECTORY: DIRECTORY, DEVICE_API: api });
const claimant = claimantAt(CLAIMANT);
const servers: Record<string, Env> = { 'pair.test': directory, 'api.test': claimant, 'api2.test': claimantAt(SECOND) };
/** Another claiming server, `https://<name>.test/v1/device`, added to the servers fetches reach. */
function serverNamed(name: string): string {
  const api = `https://${name}.test/v1/device`;
  servers[`${name}.test`] ??= claimantAt(api);
  return api;
}

/** Every request the directory received, as text: its URL, headers and body. */
const seenByDirectory: string[] = [];
/** The address every server's own requests come from, as Cloudflare's Worker subrequests all do. */
const SERVER_IP = '2a06:98c0:3600::103';
/** When set, each vouch the directory asks of a claimant waits on it, so a test can hold handoffs in flight. */
let vouchGate: (() => Promise<void>) | undefined;
/** When set, runs as each handoff reaches the directory, before it is answered. */
let onHandoff: (() => Promise<void>) | undefined;

// Every fetch, the servers' own and the screens': to a server's host, that server answers; elsewhere, a page that is
// not SignForge.
beforeEach(() => {
  vi.setSystemTime(T0);
  seenByDirectory.length = 0;
  // Each test has its own minute of every rate limit, on every server: per server, per member, per address.
  const names = Object.keys(JSON.parse(env.RATE_LIMITS));
  for (const bindings of new Set(Object.values(servers))) {
    const fresh = clockLimits();
    Object.assign(bindings, Object.fromEntries(names.map((name) => [name, fresh[name as keyof Env]])));
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.host === 'fixed.test') return Response.json({ status: 'expired', answer: 'A'.repeat(43) });
    const bindings = servers[url.host];
    if (!bindings) return new Response('<html>Welcome to nginx</html>', { headers: { 'content-type': 'text/html' } });
    if (bindings === directory) seenByDirectory.push(`${req.url} ${JSON.stringify([...req.headers])} ${await req.clone().text()}`);
    if (vouchGate && bindings !== directory && url.pathname.endsWith('/pair/vouch')) await vouchGate();
    if (onHandoff && bindings === directory && url.pathname.endsWith('/pair/handoff')) await onHandoff();
    const headers = new Headers(req.headers);
    if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', SERVER_IP);
    return app.request(new Request(req, { headers }), undefined, bindings, createExecutionContext());
  });
});
afterEach(async () => {
  vouchGate = undefined;
  onHandoff = undefined;
  vi.restoreAllMocks();
  // The failure budgets and open codes are the directory's, and the forwarded misses the claimant's, across tests: each
  // test starts with all of the budgets and none of the codes, which size the global budget.
  await env.DIRECTORY_DB.prepare("DELETE FROM limit_counts WHERE key LIKE 'pair-handoff-failures%'").run();
  await env.DIRECTORY_DB.prepare('DELETE FROM pairing_codes').run();
  await env.DB.prepare("DELETE FROM limit_counts WHERE key LIKE 'pair-forward-misses:%'").run();
});

const post = (base: string, path: string, body: unknown, ip = nextIp()) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify(body) });

const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** A screen on the directory: its code, poll token and pair URL, its handoff key, and a signer only it holds. */
async function screenStarts(kind?: 'browser') {
  const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair;
  const handoffKey = b64url((await crypto.subtle.exportKey('raw', keys.publicKey)) as ArrayBuffer);
  const res = await post(DIRECTORY, '/pair/start', { handoffKey, ...(kind ? { kind } : {}) });
  expect(res.status).toBe(200);
  const body = await res.json<PairStartResponse>();
  expect(validatePairStartResponse(body)).toEqual([]);
  const signFor = async (api: string, code = body.code) =>
    b64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`${HANDOFF_POLL_CONTEXT}${api}\n${code}`)));
  return { ...body, handoffKey, signFor };
}
type Screen = Awaited<ReturnType<typeof screenStarts>>;

async function answer(res: Response): Promise<PairPollResponse> {
  expect(res.status).toBe(200);
  const body = await res.json<PairPollResponse>();
  expect(validatePairPollResponse(body)).toEqual([]);
  return body;
}
/** The screen's poll where it started. */
const poll = async (s: Screen) => answer(await post(DIRECTORY, '/pair/poll', { pollToken: s.pollToken }));
/** The screen's poll on the server it was handed to, signed for that server. */
const pollAt = async (api: string, s: Screen) =>
  answer(await post(api, '/pair/poll', { code: s.code, handoffKey: s.handoffKey, signature: await s.signFor(api) }));

/** A handoff as the server at `api` sends it, with its own proof unless the test gives another. */
const handoff = async (body: { code: string; api: string; token?: string; proof?: string }, ip = SERVER_IP) =>
  post(DIRECTORY, '/pair/handoff', { proof: await vouchProof(env, DIRECTORY, body.api, body.code), ...body }, ip);
const tokenOf = (pairUrl = '') => new URL(pairUrl).hash.replace('#token=', '');
const claimInput = (code: string) => ({ code, name: 'Lobby', timezone: 'Europe/London', orientation: 'landscape' });
/** A code that is not `s`'s, and not open, but for odds of one in a billion per screen started. */
const wrongCode = (s?: Screen) => (s?.code === 'ZZZZZZ' ? 'YYYYYY' : 'ZZZZZZ');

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
  vi.setSystemTime(T0);
  member = await memberOn(claimant, 'claimant');
  local = await memberOn(directory, 'directory');
});

describe('a screen started on the directory', () => {
  it('is claimed on another server, and collects its credential there with a signature only it can make', async () => {
    const s = await screenStarts();
    expect(s.pairUrl).toMatch(new RegExp(`^https://cms\\.pair\\.test/pair\\?code=${s.code}#token=[A-Za-z0-9_-]{22}$`));
    expect(await poll(s)).toEqual({ status: 'waiting' });

    // Typed as people type it.
    const res = await member.tool('claim_screen', claimInput(s.code.toLowerCase()));
    const claimed = await res.json<{ screen: { id: string; kind: string } }>();
    expect(res.status, JSON.stringify(claimed)).toBe(200);
    expect(claimed.screen.kind).toBe('device');

    // Typed, not from the QR code: the screen will not keep a release key from this server.
    expect(await poll(s)).toEqual({ status: 'handed-off', api: CLAIMANT, withToken: false });
    const paired = await pollAt(CLAIMANT, s);
    // Dev's release key is the contract's test key, not the image's: the screen is told it.
    expect(paired).toMatchObject({ status: 'paired', screenId: claimed.screen.id, releaseKey: env.PLAYER_RELEASE_PUBLIC_KEY });
    const { credential } = paired as { credential: string };
    const manifest = await fetch(`${CLAIMANT}/manifest.json`, { headers: { authorization: `Bearer ${credential}` } });
    // Authenticated: nothing is published yet, which is a 404, not a 401.
    expect(manifest.status).toBe(404);
    // The directory keeps answering where the screen went.
    expect(await poll(s)).toEqual({ status: 'handed-off', api: CLAIMANT, withToken: false });

    // The directory saw the screen's public key, never a signature or the credential.
    const seen = seenByDirectory.join('\n');
    expect(seen).toContain(s.handoffKey);
    expect(seen).not.toContain(await s.signFor(CLAIMANT));
    expect(seen).not.toContain(credential.split('.')[1]);
  });

  it('pairs a browser screen as a browser screen', async () => {
    const s = await screenStarts('browser');
    const claimed = await (await member.tool('claim_screen', claimInput(s.code))).json<{ screen: { kind: string } }>();
    expect(claimed.screen.kind).toBe('browser');
  });

  it('claimed on the directory itself pairs there, and no other server can take it after', async () => {
    const s = await screenStarts();
    expect((await local.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(404);
    expect((await handoff({ code: s.code, api: CLAIMANT, token: tokenOf(s.pairUrl) })).status).toBe(404);
    expect(await poll(s)).toMatchObject({ status: 'paired' });
  });

  it('handed off cannot be claimed on the directory after', async () => {
    const s = await screenStarts();
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    expect((await local.tool('claim_screen', claimInput(s.code))).status).toBe(404);
    expect(await poll(s)).toEqual({ status: 'handed-off', api: CLAIMANT, withToken: false });
  });

  it('cannot be handed off without a handoff key: it pairs only where it started', async () => {
    const res = await post(DIRECTORY, '/pair/start', {});
    const { code, pairUrl } = await res.json<PairStartResponse>();
    expect(pairUrl).toBe(`https://cms.pair.test/pair?code=${code}`);
    expect((await member.tool('claim_screen', claimInput(code))).status).toBe(404);
    expect((await local.tool('claim_screen', claimInput(code))).status).toBe(200);
  });

  it('is handed off only while its code is open, 15 minutes', async () => {
    const START = T0;
    vi.setSystemTime(START);
    const early = await screenStarts();
    const late = await screenStarts();
    vi.setSystemTime(START + 15 * 60_000 - 1);
    expect((await member.tool('claim_screen', claimInput(early.code))).status).toBe(200);
    vi.setSystemTime(START + 15 * 60_000);
    expect((await member.tool('claim_screen', claimInput(late.code))).status).toBe(404);
    expect((await handoff({ code: late.code, api: CLAIMANT, token: tokenOf(late.pairUrl) })).status).toBe(404);
    expect(await poll(late)).toEqual({ status: 'expired' });
    expect(await poll(early)).toEqual({ status: 'handed-off', api: CLAIMANT, withToken: false });
  });
});

describe('the screen handed to a server', () => {
  it('signs for that server alone: a server the directory wrongly named collects nothing with what the screen sent it', async () => {
    const s = await screenStarts();
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    // What the screen would send a server a lying directory named instead, replayed to the real claimant.
    const sentElsewhere = { code: s.code, handoffKey: s.handoffKey, signature: await s.signFor(NOT_SIGNFORGE) };
    expect(await answer(await post(CLAIMANT, '/pair/poll', sentElsewhere))).toEqual({ status: 'expired' });
    // Nor does the key alone, with a signature that is not the screen's.
    const unsigned = { code: s.code, handoffKey: s.handoffKey, signature: 'A'.repeat(86) };
    expect(await answer(await post(CLAIMANT, '/pair/poll', unsigned))).toEqual({ status: 'expired' });
    // The screen's own poll, signed for this server, still collects.
    expect(await pollAt(CLAIMANT, s)).toMatchObject({ status: 'paired' });
  });

  it("is told the claim showed the QR code's token, so it may keep that server's release key", async () => {
    const s = await screenStarts();
    expect((await member.tool('claim_screen', { ...claimInput(s.code), token: tokenOf(s.pairUrl) })).status).toBe(200);
    expect(await poll(s)).toEqual({ status: 'handed-off', api: CLAIMANT, withToken: true });

    // A typed handoff first, then the same server again with the token: the token marks it.
    const typed = await screenStarts();
    expect((await handoff({ code: typed.code, api: SECOND })).status).toBe(200);
    expect(await poll(typed)).toEqual({ status: 'handed-off', api: SECOND, withToken: false });
    expect((await handoff({ code: typed.code, api: SECOND, token: tokenOf(typed.pairUrl) })).status).toBe(200);
    expect(await poll(typed)).toEqual({ status: 'handed-off', api: SECOND, withToken: true });
  });

  it('is not stranded by a claim refused for its labels: the refusal comes before the handoff', async () => {
    // An org whose screens use every label key it may have.
    const full = await memberOn(claimant, 'full-labels');
    for (let n = 0; n < 4; n++) {
      const start = await (await post(CLAIMANT, '/pair/start', {})).json<PairStartResponse>();
      const labels = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`k${n * 25 + i}`, 'v']));
      expect((await full.tool('claim_screen', { ...claimInput(start.code), labels })).status).toBe(200);
    }
    const s = await screenStarts();
    const refused = await full.tool('claim_screen', { ...claimInput(s.code), labels: { another: 'v' } });
    expect(refused.status).toBe(409);
    // The code was never handed off, so it is still the screen's to pair, here or anywhere.
    expect(await poll(s)).toEqual({ status: 'waiting' });
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
  });

  it('is paired by a retry when the claim fails after the handoff, polling through expired meanwhile', async () => {
    const s = await screenStarts();
    // A row for the same code, written here while the handoff is in flight, fails the claim's write after it.
    onHandoff = async () => {
      onHandoff = undefined;
      await env.DB.prepare(
        "INSERT INTO pairing_codes (id, code, poll_token_hash, kind, expires_at, handed_off_api, created_at) VALUES ('pair_blocking', ?, 'blocking', 'device', ?, 'https://other.test/v1/device', ?)",
      )
        .bind(s.code, T0 + 60_000, T0)
        .run();
    };
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(404);
    expect(await poll(s)).toEqual({ status: 'handed-off', api: CLAIMANT, withToken: false });
    expect(await pollAt(CLAIMANT, s)).toEqual({ status: 'expired' });

    await env.DB.prepare("DELETE FROM pairing_codes WHERE id = 'pair_blocking'").run();
    const retried = await member.tool('claim_screen', claimInput(s.code));
    expect(retried.status).toBe(200);
    expect(await pollAt(CLAIMANT, s)).toMatchObject({ status: 'paired', screenId: (await retried.json<{ screen: { id: string } }>()).screen.id });
  });

  it('is stored over a day-old handed-in row for the same code, which the claim sweeps', async () => {
    const START = T0;
    vi.setSystemTime(START);
    const first = await screenStarts();
    expect((await member.tool('claim_screen', claimInput(first.code))).status).toBe(200);
    // A day on, the directory's next start sweeps its row, and the same code goes to another screen.
    vi.setSystemTime(START + 24 * 3_600_000 + 1);
    const again = await screenStarts();
    await env.DIRECTORY_DB.prepare('UPDATE pairing_codes SET code = ? WHERE code = ?').bind(first.code, again.code).run();
    expect((await member.tool('claim_screen', claimInput(first.code))).status).toBe(200);
    const reissued = { ...again, code: first.code, signFor: (api: string) => again.signFor(api, first.code) };
    expect(await pollAt(CLAIMANT, reissued)).toMatchObject({ status: 'paired' });
  });
});

describe("the QR code's page asking where its code went", () => {
  const status = (body: unknown, ip = nextIp()) => post(DIRECTORY, '/pair/status', body, ip);
  const notOpen = (code: string) => ({ error: 'not_found', message: `pairing code ${code} is not open` });

  it("with the code's token, hears open, then the host it was handed to", async () => {
    const s = await screenStarts();
    const token = tokenOf(s.pairUrl);
    const open = await status({ code: s.code, token });
    expect(open.status).toBe(200);
    expect(await open.json()).toEqual({ status: 'open' });
    expect((await member.tool('claim_screen', { ...claimInput(s.code), token })).status).toBe(200);
    const sent = await status({ code: s.code, token });
    expect(validatePairStatusResponse(await sent.clone().json())).toEqual([]);
    // The host alone: not the claimant's device API path.
    expect(await sent.json()).toEqual({ status: 'handed-off', host: 'api.test' });
    // Never cached: the next look may say otherwise.
    expect(sent.headers.get('cache-control')).toBe('no-store');
  });

  it('hears paired for a code claimed on the directory itself', async () => {
    const s = await screenStarts();
    expect((await local.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    expect(await (await status({ code: s.code, token: tokenOf(s.pairUrl) })).json()).toEqual({ status: 'paired' });
  });

  it('without the right token learns nothing: a wrong token, an unknown code and an expired one get one answer, as a typed claim does', async () => {
    const s = await screenStarts();
    const token = tokenOf(s.pairUrl);
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    const other = tokenOf((await screenStarts()).pairUrl);
    const answers = [await status({ code: s.code, token: other }), await status({ code: wrongCode(s), token })];
    expect(answers.map((r) => r.status)).toEqual([404, 404]);
    expect(await answers[0]!.json()).toEqual(notOpen(s.code));
    expect(await answers[1]!.json()).toEqual(notOpen(wrongCode(s)));
    // No token at all is refused before any code is looked at.
    const absent = await status({ code: s.code });
    expect(absent.status).toBe(400);
    expect(await absent.json()).toEqual({ error: 'invalid_input', message: 'token must be the 22 characters in the pairUrl' });
    // A code started with no handoff key has no token, so no token is its.
    const plain = await (await post(DIRECTORY, '/pair/start', {})).json<PairStartResponse>();
    expect(await (await status({ code: plain.code, token })).json()).toEqual(notOpen(plain.code));
    // Its own token, past the code's 15 minutes, unclaimed.
    const late = await screenStarts();
    vi.setSystemTime(T0 + 15 * 60_000);
    const expired = await status({ code: late.code, token: tokenOf(late.pairUrl) });
    expect([expired.status, await expired.json()]).toEqual([404, notOpen(late.code)]);
  });

  it('is limited to 30 a minute per address, the right token included', async () => {
    const s = await screenStarts();
    const token = tokenOf(s.pairUrl);
    const ip = nextIp();
    for (let i = 0; i < 30; i++) expect((await status({ code: wrongCode(s), token }, ip)).status, `look ${i + 1}`).toBe(404);
    vi.setSystemTime(T0 + 59_999);
    const refused = await status({ code: s.code, token }, ip);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    // Another address has its own.
    expect((await status({ code: s.code, token })).status).toBe(200);
    vi.setSystemTime(T0 + 60_000);
    expect(await (await status({ code: s.code, token }, ip)).json()).toEqual({ status: 'open' });
  });
});

describe("a server's identity", () => {
  const identity = (bindings: Env, base: string) =>
    app.request(`${base}/identity`, { headers: { origin: 'https://cms.pair.test' } }, bindings, createExecutionContext());

  it('says it is SignForge, its name and its CMS host, to any origin, with no credential', async () => {
    const res = await identity(directory, DIRECTORY);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    const body = await res.json();
    expect(validateServerIdentity(body)).toEqual([]);
    expect(body).toEqual({ service: 'signforge', name: 'SignForge', host: 'cms.pair.test' });
    // A server whose CMS and API share an origin names the host it was asked at; one with a name gives it.
    expect(await (await identity({ ...claimant, SERVER_NAME: ' Harbour Signage ' }, CLAIMANT)).json()).toEqual({
      service: 'signforge',
      name: 'Harbour Signage',
      host: 'api.test',
    });
  });

  it('is withheld, loudly, when it is not one other servers accept', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await identity({ ...claimant, SERVER_NAME: 'x'.repeat(61) }, CLAIMANT)).status).toBe(503);
    // Dev: the CMS on a local address.
    expect((await identity({ ...claimant, CMS_ORIGIN: 'http://localhost:3997' }, CLAIMANT)).status).toBe(503);
    expect(logged).toHaveBeenCalledTimes(2);
  });
});

describe('a screen key known to others', () => {
  it('does not let a row planted for another code under that key capture the screen', async () => {
    const squatter = await memberOn(claimant, 'squatter');
    const owner = await memberOn(claimant, 'owner');
    const s = await screenStarts();
    // Anyone may read a public key and start a code with it, and claim that code in their own org.
    const planted = await (await post(DIRECTORY, '/pair/start', { handoffKey: s.handoffKey })).json<PairStartResponse>();
    expect((await squatter.tool('claim_screen', claimInput(planted.code))).status).toBe(200);
    const claimed = await owner.tool('claim_screen', { ...claimInput(s.code), token: tokenOf(s.pairUrl) });
    expect(claimed.status).toBe(200);
    // The screen's poll names its own code, and collects the screen its owner claimed.
    expect(await pollAt(CLAIMANT, s)).toMatchObject({ status: 'paired', screenId: (await claimed.json<{ screen: { id: string } }>()).screen.id });
  });
});

describe('a handoff', () => {
  it('raced by two servers goes to one; a replay from that one gets the same answer, from the other nothing', async () => {
    const s = await screenStarts();
    const [a, b] = await Promise.all([handoff({ code: s.code, api: CLAIMANT }), handoff({ code: s.code, api: SECOND })]);
    expect([a.status, b.status].sort()).toEqual([200, 404]);
    const [won, lost] = a.status === 200 ? [CLAIMANT, SECOND] : [SECOND, CLAIMANT];
    const expected: PairHandoffResponse = { kind: 'device', handoffKey: s.handoffKey };
    expect(await (a.status === 200 ? a : b).json()).toEqual(expected);
    const replay = await handoff({ code: s.code, api: won });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(expected);
    expect((await handoff({ code: s.code, api: lost })).status).toBe(404);
    expect(await poll(s)).toEqual({ status: 'handed-off', api: won, withToken: false });
  });

  it('raced by two orgs on the claiming server pairs the screen with one of them', async () => {
    const other = await memberOn(claimant, 'claimant-two');
    const s = await screenStarts();
    const results = await Promise.all([member.tool('claim_screen', claimInput(s.code)), other.tool('claim_screen', claimInput(s.code))]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
    const winner = await results.find((r) => r.status === 200)!.json<{ screen: { id: string } }>();
    expect(await pollAt(CLAIMANT, s)).toMatchObject({ status: 'paired', screenId: winner.screen.id });
    // A later claim of the same code, which the directory answers again for this server, pairs nothing more.
    expect((await other.tool('claim_screen', claimInput(s.code))).status).toBe(404);
  });

  it('is refused unless the server it names vouches for it, and the code stays open', async () => {
    const s = await screenStarts();
    const token = tokenOf(s.pairUrl);
    // Not SignForge; a host with one fixed answer; and a real server that never sent this handoff.
    for (const refused of [
      { code: s.code, api: NOT_SIGNFORGE, token },
      { code: s.code, api: FIXED, token },
      { code: s.code, api: CLAIMANT, token, proof: await vouchProof(env, DIRECTORY, CLAIMANT, wrongCode(s)) },
      { code: s.code, api: CLAIMANT, token, proof: await vouchProof(env, DIRECTORY, SECOND, s.code) },
      // A proof the claimant made for another default server.
      { code: s.code, api: CLAIMANT, token, proof: await vouchProof(env, 'https://pair.elsewhere.test/v1/device', CLAIMANT, s.code) },
    ]) {
      const res = await handoff(refused);
      expect(res.status, refused.api).toBe(422);
      expect(await res.json()).toMatchObject({ error: 'invalid_input' });
    }
    for (const api of ['http://api.test/v1/device', 'https://api.test/v1/device?x=1', 'https://user@api.test/v1/device'])
      expect((await handoff({ code: s.code, api })).status, api).toBe(400);
    expect(await poll(s)).toEqual({ status: 'waiting' });
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
  });

  it('with a wrong token is refused like a wrong code', async () => {
    const s = await screenStarts();
    expect((await handoff({ code: s.code, api: CLAIMANT, token: 'A'.repeat(22) })).status).toBe(404);
    expect(await poll(s)).toEqual({ status: 'waiting' });
  });
});

describe('a proof passed on', () => {
  it('to another default server gets no vouch there: the claimant answers only the one it sent it to', async () => {
    servers['pair2.test'] = { ...directory };
    try {
      const s = await screenStarts();
      const proof = await vouchProof(env, DIRECTORY, CLAIMANT, s.code);
      const relayed = await post('https://pair2.test/v1/device', '/pair/handoff', { code: s.code, api: CLAIMANT, proof }, '198.51.100.90');
      expect(relayed.status).toBe(422);
      expect(await poll(s)).toEqual({ status: 'waiting' });
      // The same proof, at the default server it was made for, goes through.
      expect((await handoff({ code: s.code, api: CLAIMANT, proof })).status).toBe(200);
    } finally {
      delete servers['pair2.test'];
    }
  });
});

describe('a server vouching', () => {
  it('answers only for a proof it made, with an answer that changes with the nonce', async () => {
    const proof = await vouchProof(env, DIRECTORY, CLAIMANT, 'ABC234');
    const ask = (nonce: string, p = proof, asking = DIRECTORY) => post(CLAIMANT, '/pair/vouch', { directory: asking, code: 'ABC234', proof: p, nonce });
    const one = await ask('a'.repeat(43));
    const two = await ask('b'.repeat(43));
    expect([one.status, two.status]).toEqual([200, 200]);
    expect((await one.json<{ answer: string }>()).answer).not.toBe((await two.json<{ answer: string }>()).answer);
    expect((await ask('a'.repeat(43), await vouchProof(env, DIRECTORY, CLAIMANT, 'ABC235'))).status).toBe(404);
    // Its own proof, asked about by a default server it did not send it to.
    expect((await ask('a'.repeat(43), proof, 'https://pair2.test/v1/device')).status).toBe(404);
    // A server with no default pairing server hands off nothing, so vouches for nothing.
    servers['api.test'] = { ...claimant, PAIR_DIRECTORY: undefined };
    try {
      expect((await ask('a'.repeat(43))).status).toBe(404);
    } finally {
      servers['api.test'] = claimant;
    }
  });
});

describe('limits', () => {
  it("are kept per proven server: junk from the address every Worker shares does not hold up another server's claim", async () => {
    vi.setSystemTime(T0);
    // Unproven handoffs from the shared address, naming the claimant, then a second server's 10 a minute.
    for (let i = 0; i < 20; i++) expect((await handoff({ code: wrongCode(), api: CLAIMANT, proof: 'A'.repeat(43) })).status).toBe(422);
    for (let i = 0; i < 10; i++) expect((await handoff({ code: wrongCode(), api: SECOND, token: 'A'.repeat(22) })).status, `${i + 1}`).toBe(404);
    const limited = await handoff({ code: wrongCode(), api: SECOND, token: 'A'.repeat(22) });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    // The claimant's own claim, from the same address, goes through.
    const s = await screenStarts();
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
  });

  it("after 10 failed typed handoffs in an hour, takes that server's typed codes only with their QR token, and no other's", async () => {
    const HOUR = T0;
    vi.setSystemTime(HOUR);
    const guesser = serverNamed('guesser');
    for (let i = 0; i < 10; i++) {
      vi.setSystemTime(HOUR + i * 60_000);
      expect((await handoff({ code: wrongCode(), api: guesser })).status, `guess ${i + 1}`).toBe(404);
    }
    const s = await screenStarts();
    // The right code, typed: refused before it is looked at, so the answer says nothing about it.
    const typed = await handoff({ code: s.code, api: guesser });
    expect(typed.status).toBe(403);
    expect(await typed.json()).toMatchObject({ error: 'token_required' });
    expect(await poll(s)).toEqual({ status: 'waiting' });
    // Another server's typed claim is not held up.
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    const next = await screenStarts();
    expect((await handoff({ code: next.code, api: guesser, token: tokenOf(next.pairUrl) })).status).toBe(200);
    // An hour on, its typed codes work again.
    vi.setSystemTime(HOUR + 3_600_000);
    const later = await screenStarts();
    expect((await handoff({ code: later.code, api: guesser })).status).toBe(200);
  });

  it('stop every typed code once failures times open codes reach the budget, until the hour is up', async () => {
    const HOUR = T0;
    vi.setSystemTime(HOUR);
    // 100 open codes: 1,000 / 100 = 10 failures between every server.
    const open = await Promise.all(Array.from({ length: 100 }, () => screenStarts()));
    const s = open[0]!;
    for (let i = 0; i < 10; i++) expect((await handoff({ code: wrongCode(s), api: serverNamed(`budget${i % 2}`) })).status, `guess ${i + 1}`).toBe(404);

    const typed = await member.tool('claim_screen', claimInput(s.code));
    expect(typed.status).toBe(429);
    expect(await typed.json()).toMatchObject({ error: 'rate_limited', message: expect.stringContaining('QR code') });
    expect(await poll(s)).toEqual({ status: 'waiting' });
    // With the token from the screen's QR code it goes through.
    expect((await member.tool('claim_screen', { ...claimInput(s.code), token: tokenOf(s.pairUrl) })).status).toBe(200);
    // An hour on, with these codes expired, typed codes work again.
    vi.setSystemTime(HOUR + 3_600_000);
    const next = await screenStarts();
    expect((await member.tool('claim_screen', claimInput(next.code))).status).toBe(200);
  });

  it('are not spent by claiming again a code this server already holds: it is refused here, never forwarded', async () => {
    const repeater = await memberOn(claimant, 'repeater');
    const s = await screenStarts();
    expect((await repeater.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    const forwarded = () => seenByDirectory.filter((x) => x.includes('/pair/handoff')).length;
    const before = forwarded();
    for (let i = 0; i < 9; i++) expect((await repeater.tool('claim_screen', claimInput(s.code))).status, `claim ${i + 1}`).toBe(404);
    expect(forwarded()).toBe(before);
    // Another org's claim goes through.
    const other = await screenStarts();
    expect((await member.tool('claim_screen', claimInput(other.code))).status).toBe(200);
  });

  it('count one host as one server, whichever port it names', async () => {
    const statuses: number[] = [];
    for (const port of ['', ':8443']) {
      const api = `https://portly.test${port}/v1/device`;
      servers[`portly.test${port}`] = claimantAt(api);
      for (let i = 0; i < 5; i++) statuses.push((await handoff({ code: wrongCode(), api })).status);
    }
    expect(statuses).toEqual(Array(10).fill(404));
    vi.setSystemTime(T0 + 60_000);
    expect((await handoff({ code: wrongCode(), api: 'https://portly.test:8443/v1/device' })).status).toBe(403);
  });

  it("let one caller try 60 handoffs a minute before any is vouched for: by address, or by Worker zone from Cloudflare's Worker address", async () => {
    const junk = (headers: Record<string, string>) =>
      fetch(`${DIRECTORY}/pair/handoff`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ code: wrongCode(), api: NOT_SIGNFORGE, proof: 'A'.repeat(43) }),
      });
    // From an ordinary address, a cf-worker header is the caller's own: a new one on every request changes nothing.
    const rotated: number[] = [];
    for (let i = 0; i < 61; i++) rotated.push((await junk({ 'cf-connecting-ip': '203.0.113.9', 'cf-worker': `zone${i}.example` })).status);
    expect(rotated.slice(0, 60)).toEqual(Array(60).fill(422));
    expect(rotated[60]).toBe(429);
    // Nor does naming a real server's zone from an ordinary address spend that zone's count.
    for (let i = 0; i < 60; i++) await junk({ 'cf-connecting-ip': '203.0.113.10', 'cf-worker': 'api.test' });
    expect((await junk({ 'cf-connecting-ip': SERVER_IP, 'cf-worker': 'api.test' })).status).toBe(422);
    // Workers on other zones share Cloudflare's one address, and each is counted by its zone there.
    for (let i = 0; i < 59; i++) expect((await junk({ 'cf-connecting-ip': SERVER_IP, 'cf-worker': 'noisy.example' })).status).toBe(422);
    expect((await junk({ 'cf-connecting-ip': SERVER_IP, 'cf-worker': 'noisy.example' })).status).toBe(422);
    expect((await junk({ 'cf-connecting-ip': SERVER_IP, 'cf-worker': 'noisy.example' })).status).toBe(429);
    expect((await junk({ 'cf-connecting-ip': SERVER_IP, 'cf-worker': 'quiet.example' })).status).toBe(422);
  });

  it('let an org on the claiming server forward 5 codes an hour that the directory does not have, and other orgs theirs', async () => {
    vi.setSystemTime(T0);
    const typist = await memberOn(claimant, 'typist');
    for (let i = 0; i < 5; i++) expect((await typist.tool('claim_screen', claimInput(wrongCode()))).status, `miss ${i + 1}`).toBe(404);
    const s = await screenStarts();
    const capped = await typist.tool('claim_screen', claimInput(s.code));
    expect(capped.status).toBe(429);
    expect(await capped.json()).toMatchObject({ error: 'rate_limited', message: expect.stringContaining('organization') });
    expect(await poll(s)).toEqual({ status: 'waiting' });
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
  });
});

describe('a claim whose write a guard refused', () => {
  const refuse = TOOLS.find((tool) => tool.name === 'claim_screen')!.refuseFailedCommit!;
  const failed = (code: string) =>
    refuse({
      org: scoped(env.DB, 'org_failed_claim'),
      input: claimInput(code),
      actor: { kind: 'user', id: 'u', clientId: 'test' },
      by: 'guard',
    } as never);

  it('asks for a retry when this server holds no row for the code: a handed-in claim the label limit refused, its labels back under it since', async () => {
    expect(await failed('HAND23')).toMatchObject({ code: 'unavailable', message: expect.stringContaining('try the claim again') });
  });

  it("says the code is not open when it was this server's own and ran out before the write", async () => {
    const start = await (await post(CLAIMANT, '/pair/start', {})).json<PairStartResponse>();
    vi.setSystemTime(T0 + 15 * 60_000);
    expect(await failed(start.code)).toMatchObject({ code: 'not_found' });
  });

  it('says the code is not open when another claim here holds it', async () => {
    const s = await screenStarts();
    expect((await member.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    expect(await failed(s.code)).toMatchObject({ code: 'not_found' });
  });
});

describe('handoffs made at once', () => {
  /**
   * Holds the directory's vouches with claimants until `release`, as a claimant slow to answer does, and says when `n`
   * handoffs have reached theirs.
   */
  function holdVouches() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let arrived = 0;
    const waiting: { n: number; resolve: () => void }[] = [];
    vouchGate = () => {
      arrived++;
      for (const w of waiting) if (arrived >= w.n) w.resolve();
      return gate;
    };
    return {
      arrived: (n: number) => new Promise<void>((resolve) => (arrived >= n ? resolve() : waiting.push({ n, resolve }))),
      release: () => release(),
    };
  }
  const failures = async () =>
    (await env.DIRECTORY_DB.prepare("SELECT count FROM limit_counts WHERE key = 'pair-handoff-failures'").first<{ count: number }>())?.count;
  /** 200 typed handoffs of `code`, 10 from each of 20 servers on addresses of their own: each within its limits and budget. */
  const fromTwentyServers = (code: string) =>
    Array.from({ length: 200 }, (_, i) => handoff({ code, api: serverNamed(`many${i % 20}`) }, `198.51.100.${i % 20}`));

  it('look up no more codes than the global budget, however many are in flight while their claimants answer', async () => {
    vi.setSystemTime(T0);
    // 100 open codes: a budget of 10.
    const open = await Promise.all(Array.from({ length: 100 }, () => screenStarts()));
    const held = holdVouches();
    const sent = fromTwentyServers(wrongCode(open[0]));
    await held.arrived(200);
    held.release();
    const statuses = (await Promise.all(sent)).map((r) => r.status);
    expect(statuses.filter((x) => x === 404)).toHaveLength(10);
    expect(statuses.filter((x) => x === 403)).toHaveLength(190);
    expect(await failures()).toBe(10);
  });

  it('that hand a code off, or name a server that does not vouch, give their part of the budget back', async () => {
    vi.setSystemTime(T0);
    for (let i = 0; i < 9; i++) expect((await handoff({ code: wrongCode(), api: CLAIMANT })).status, `guess ${i + 1}`).toBe(404);
    const s = await screenStarts();
    expect((await handoff({ code: s.code, api: NOT_SIGNFORGE })).status).toBe(422);
    vi.setSystemTime(T0 + 60_000);
    expect((await handoff({ code: s.code, api: CLAIMANT })).status).toBe(200);
    // A replay of the handoff to the same server is answered again, and costs nothing either.
    expect((await handoff({ code: s.code, api: CLAIMANT })).status).toBe(200);
    expect(await failures()).toBe(9);
    expect((await handoff({ code: wrongCode(), api: CLAIMANT })).status).toBe(404);
    expect((await handoff({ code: wrongCode(), api: CLAIMANT })).status).toBe(403);
  });
});

describe('the claiming server', () => {
  it('names the device API base it is configured with, not the host a member reached it at', async () => {
    // This member reaches the claimant at api.test, and the claimant's DEVICE_API is api2.test.
    const atAnotherHost = await memberOn(claimantAt(SECOND), 'another-host');
    const s = await screenStarts();
    expect((await atAnotherHost.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    expect(await poll(s)).toEqual({ status: 'handed-off', api: SECOND, withToken: false });
    expect(await pollAt(SECOND, s)).toMatchObject({ status: 'paired' });
  });

  it('with PAIR_DIRECTORY and no DEVICE_API fails a claim of a code it does not know, and hands nothing off', async () => {
    const unnamed = await memberOn({ ...claimant, DEVICE_API: undefined }, 'no-device-api');
    const s = await screenStarts();
    expect((await unnamed.tool('claim_screen', claimInput(s.code))).status).toBe(500);
    expect(await poll(s)).toEqual({ status: 'waiting' });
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
        return poll(s);
      } finally {
        servers['pair.test'] = directory;
      }
    };
    expect(await pairedWith(IMAGE_RELEASE_PUBLIC_KEY)).not.toHaveProperty('releaseKey');
    expect(await pairedWith('')).not.toHaveProperty('releaseKey');
  });

  it("is read in the contract's form or not at all: a stray newline or a PEM wrapper fails loudly", () => {
    expect(releasePublicKey({})).toBeUndefined();
    expect(releasePublicKey({ PLAYER_RELEASE_PUBLIC_KEY: '' })).toBeUndefined();
    expect(releasePublicKey({ PLAYER_RELEASE_PUBLIC_KEY: IMAGE_RELEASE_PUBLIC_KEY })).toBe(IMAGE_RELEASE_PUBLIC_KEY);
    for (const key of [
      `${IMAGE_RELEASE_PUBLIC_KEY}\n`,
      ` ${IMAGE_RELEASE_PUBLIC_KEY}`,
      env.RELEASE_PUB_FILE || `-----BEGIN PUBLIC KEY-----\n${IMAGE_RELEASE_PUBLIC_KEY}\n-----END PUBLIC KEY-----\n`,
    ])
      expect(() => releasePublicKey({ PLAYER_RELEASE_PUBLIC_KEY: key }), JSON.stringify(key)).toThrow(/PLAYER_RELEASE_PUBLIC_KEY must be/);
  });

  it("reads every environment's key as the Worker does, so a malformed one fails here", () => {
    const vars: Record<string, { PLAYER_RELEASE_PUBLIC_KEY?: string }> = JSON.parse(env.DEPLOYED_VARS);
    expect(Object.keys(vars)).toEqual(expect.arrayContaining(['dev', 'demo', 'prod']));
    for (const [name, v] of Object.entries(vars)) expect(() => releasePublicKey(v), name).not.toThrow();
  });

  it('when malformed fails the poll before the code is collected, so a fixed key still pairs the screen', async () => {
    const s = await screenStarts();
    expect((await local.tool('claim_screen', claimInput(s.code))).status).toBe(200);
    servers['pair.test'] = { ...directory, PLAYER_RELEASE_PUBLIC_KEY: `${env.PLAYER_RELEASE_PUBLIC_KEY}\n` };
    try {
      expect((await post(DIRECTORY, '/pair/poll', { pollToken: s.pollToken })).status).toBe(500);
    } finally {
      servers['pair.test'] = directory;
    }
    expect(await poll(s)).toMatchObject({ status: 'paired', releaseKey: env.PLAYER_RELEASE_PUBLIC_KEY });
  });

  it("is the image's own, device/pi/player-release.pub", () => {
    expect(env.RELEASE_PUB_FILE.replace(/-----[A-Z ]+-----/g, '').replace(/\s/g, '')).toBe(IMAGE_RELEASE_PUBLIC_KEY);
  });
});
