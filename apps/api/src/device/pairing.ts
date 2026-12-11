/**
 * Pairing (docs/backend-plan.md#screens), the screen's half. Before the bearer middleware: an
 * unpaired screen has no credential.
 *
 *   POST /v1/device/pair/start   { kind?, handoffKey? }                      -> PairStartResponse: a code to show, a poll token to keep, a QR code's page
 *   POST /v1/device/pair/poll    { pollToken } or { code, handoffKey, signature } -> PairPollResponse: waiting, expired, paired with the
 *                                                                               credential (once), or handed off to another server
 *   POST /v1/device/pair/handoff { code, api, token?, proof }                -> PairHandoffResponse: server to server, below
 *   POST /v1/device/pair/vouch   { directory, code, proof, nonce }           -> PairVouchResponse: server to server, below
 *   POST /v1/device/pair/status  { code, token }                             -> PairStatusResponse: the QR code's page asking where its code went
 *   GET  /v1/device/identity                                                  -> ServerIdentity: public, what this server is, below
 *
 * A member claims the code with the `claim_screen` tool (packages/tools/src/pairing.ts). The screen's
 * calls are rate limited per address (`PAIR_START_LIMIT`, `PAIR_POLL_LIMIT`); 429 carries `retry-after`.
 *
 * Any server is a default pairing server for the screens that start on it (docs/proposals/screen-server.md).
 * A screen that sends `handoffKey` can be claimed on another server: a member there types the code, and
 * that server, whose `PAIR_DIRECTORY` is this one, calls `pair/handoff` with its own device API base and a
 * proof only it can make for the code. This server asks that base's `pair/vouch` to confirm the proof
 * against a fresh nonce, so the caller is the server it names and no fixed response passes. Then it marks
 * the code handed off and answers with the screen's kind and handoff key; the screen's next poll here says
 * where it went, and it collects its credential there with a signature for that server alone, which this
 * server cannot make.
 *
 * A handoff is called by servers, not members, so `claim_screen`'s per-member limit does not cover it. Before
 * the vouch, each caller may try 60 a minute (`PAIR_HANDOFF_CALLER_LIMIT`). After it, the limits are keyed by
 * the proven server's host name, never by the caller's address, which on Cloudflare is one address for every
 * Worker: each server may hand off 10 a minute (`PAIR_HANDOFF_LIMIT`), and past
 * `HANDOFF_SERVER_FAILURES` failed typed handoffs in an hour its typed codes need the token in the code's
 * `pairUrl`. Behind those, a global budget sized by the open codes (`HANDOFF_GUESS_BUDGET`) does the same
 * for every server. A claiming server caps the codes each org forwards here that miss (`FORWARDED_MISSES`).
 * A claiming server names its own device API base from `DEVICE_API`, never from the address a member
 * reached it at.
 */
import {
  type PairHandoffRequest,
  type PairHandoffResponse,
  type PairPollResponse,
  type PairStartResponse,
  type PairStatusResponse,
  type PairVouchResponse,
  type ServerIdentity,
  DEVICE_API_BASE,
  HANDOFF_POLL_CONTEXT,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  parsePairHandoffRequest,
  parsePairHandoffResponse,
  parsePairPollRequest,
  parsePairStartRequest,
  parsePairStatusRequest,
  parsePairVouchRequest,
  parsePairVouchResponse,
  RELEASE_PUBLIC_KEY,
  validateServerIdentity,
} from '@signforge/contract';
import {
  collectPairing,
  type CountWindow,
  giveBackCount,
  handedInPollKey,
  handOffPairing,
  openHandoffCodes,
  PAIRING_TTL_MS,
  pairingStatus,
  startPairing,
  takeCount,
} from '@signforge/db';
import type { PairDirectory } from '@signforge/tools';
import type { Context } from 'hono';
import { authSecret } from '../auth';
import { boundedBytes } from '../body';
import { hashSecret, mintCredential } from './credential';

type PairEnv = { Bindings: Env };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

const tooMany = () =>
  json({ error: 'rate_limited', message: 'too many pairing requests from this address; try again in a minute' }, 429, { 'retry-after': '60' });

/**
 * What `cf-connecting-ip` is on a request a Worker on another Cloudflare zone sent, whichever Worker it was
 * (developers.cloudflare.com/fundamentals/reference/http-headers/, "CF-Connecting-IP in Worker subrequests").
 */
const WORKER_SUBREQUEST_IP = '2a06:98c0:3600::103';

/** The caller's address as Cloudflare saw it. */
export const clientIp = (c: Context) => c.req.header('cf-connecting-ip') ?? 'unknown';

function randomCode(): string {
  // 256 is a multiple of the alphabet's 32 letters, so every letter is equally likely.
  const bytes = crypto.getRandomValues(new Uint8Array(PAIRING_CODE_LENGTH));
  return [...bytes].map((b) => PAIRING_CODE_ALPHABET[b % PAIRING_CODE_ALPHABET.length]).join('');
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const fromB64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
const encoder = new TextEncoder();

/** `size` random bytes in base64url: 32 for a poll token (43 characters), 16 for a pair URL's token (22). */
const randomToken = (size: number) => b64url(crypto.getRandomValues(new Uint8Array(size)));

/** HMAC-SHA256 of `message` keyed with `key`'s characters, in base64url. */
async function hmac(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', k, encoder.encode(message)));
}

function sameText(a: string, b: string): boolean {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
}

export async function pairStart(c: Context<PairEnv>): Promise<Response> {
  if (!(await c.env.PAIR_START_LIMIT.limit({ key: clientIp(c) })).success) return tooMany();
  // Players before M3-41 send no body: a device.
  const text = await c.req.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    // Not JSON: refused below.
  }
  const request = parsePairStartRequest(body);
  if (!request.ok) return json({ error: 'invalid_input', message: request.problems.join('; ') }, 400);
  const { kind, handoffKey } = request.value;
  const pollToken = randomToken(32);
  const pollTokenHash = await hashSecret(pollToken);
  // Only a screen that can be handed off gets a token to hand it off with.
  const token = handoffKey ? randomToken(16) : undefined;
  const handoff = handoffKey && token ? { key: handoffKey, tokenHash: await hashSecret(token) } : undefined;
  // The QR code's page is the CMS's `/pair`, which asks which SignForge the member's is. The contract takes only https,
  // which dev's CMS is not.
  const cms = c.env.CMS_ORIGIN?.startsWith('https://') ? c.env.CMS_ORIGIN : undefined;
  const now = Date.now();
  // A clash with a live code is rare (a billion codes); pick another.
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    if (await startPairing(c.env.DB, { code, pollTokenHash, kind, handoff, now })) {
      const body: PairStartResponse = { code, pollToken, expiresAt: new Date(now + PAIRING_TTL_MS).toISOString() };
      // The token in the fragment, which a browser does not send: the CMS's logs never hold it.
      if (cms) body.pairUrl = `${cms}/pair?code=${code}${token ? `#token=${token}` : ''}`;
      return json(body);
    }
  }
  return json({ error: 'unavailable', message: 'no free pairing code; try again' }, 503);
}

export async function pairPoll(c: Context<PairEnv>): Promise<Response> {
  if (!(await c.env.PAIR_POLL_LIMIT.limit({ key: clientIp(c) })).success) return tooMany();
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    // Not JSON: refused below.
  }
  const request = parsePairPollRequest(body);
  if (!request.ok) return json({ error: 'invalid_input', message: request.problems.join('; ') }, 400);
  // Read before the code is collected: a deployment whose key is malformed fails every poll alike, and spends no code.
  const key = releasePublicKey(c.env);
  const screen = request.value;
  let pollTokenHash: string;
  if ('pollToken' in screen) pollTokenHash = await hashSecret(screen.pollToken);
  else {
    // A screen handed here signs for this server's own base and its code, so a server it was wrongly sent to collects
    // nothing here, and a row stored for another code under the same key is not this screen's.
    const api = c.env.DEVICE_API;
    if (!api || !(await signedFor(`${api}\n${screen.code}`, screen.handoffKey, screen.signature)))
      return json({ status: 'expired' } satisfies PairPollResponse);
    pollTokenHash = handedInPollKey(screen.code, screen.handoffKey);
  }
  const result = await collectPairing(c.env.DB, pollTokenHash, Date.now(), mintCredential);
  // A screen trusts the key its image carries; a server that signs with another names it, for the screen to pin.
  const answer: PairPollResponse = result.status === 'paired' && key && key !== IMAGE_RELEASE_PUBLIC_KEY ? { ...result, releaseKey: key } : result;
  return json(answer);
}

/**
 * Where a code went, for the QR code's page (`/pair` in the CMS) opened again after the code was handed off. Only with
 * the code's own token, which shows the asker saw the screen: anything else gets the one "not open" a typed code gets,
 * so a guess learns nothing here that a claim would not tell it. Limited per address, as a screen's calls are.
 */
export async function pairStatus(c: Context<PairEnv>): Promise<Response> {
  if (!(await c.env.PAIR_STATUS_LIMIT.limit({ key: clientIp(c) })).success) return tooMany();
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    // Not JSON: refused below.
  }
  const request = parsePairStatusRequest(body);
  if (!request.ok) return json({ error: 'invalid_input', message: request.problems.join('; ') }, 400);
  const { code, token } = request.value;
  const found = await pairingStatus(c.env.DB, { code, tokenHash: await hashSecret(token), now: Date.now() });
  if (!found) return json({ error: 'not_found', message: `pairing code ${code} is not open` }, 404);
  const answer: PairStatusResponse = found.status === 'handed-off' ? { status: 'handed-off', host: new URL(found.api).host } : found;
  return json(answer);
}

/** What a server calls itself when `SERVER_NAME` is unset. */
const DEFAULT_SERVER_NAME = 'SignForge';

/**
 * What this server is (contract `ServerIdentity`), for a QR code's page on another server to check an address a member
 * typed before it sends that address a code. Public, and the device API's CORS lets any origin read it. Its host is
 * the CMS's, from `CMS_ORIGIN`, else this request's, which is the CMS's where the two share an origin.
 */
export function serverIdentity(c: Context<PairEnv>): Response {
  const identity: ServerIdentity = {
    service: 'signforge',
    name: c.env.SERVER_NAME?.trim() || DEFAULT_SERVER_NAME,
    host: new URL(c.env.CMS_ORIGIN ?? c.req.url).host,
  };
  const problems = validateServerIdentity(identity);
  if (problems.length) {
    // Deployment config: a name too long, or a CMS origin that is not a public host (dev). Other servers' pages then
    // say this is not a SignForge server they can pair with, and nothing else breaks.
    console.error('server identity: not one other servers accept:', problems.join('; '));
    return json({ error: 'unavailable', message: 'this server has no identity other servers accept' }, 503);
  }
  return json(identity, 200, { 'cache-control': 'public, max-age=300' });
}

/** Whether `signature` is the handoff key's signature of the poll context and `signed`, the api and code (contract `PairPollRequest`). */
async function signedFor(signed: string, handoffKey: string, signature: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('raw', fromB64url(handoffKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromB64url(signature), encoder.encode(HANDOFF_POLL_CONTEXT + signed));
  } catch {
    // Not a point on the curve.
    return false;
  }
}

/** The key SignForge's published images carry (device/pi/player-release.pub), which every screen trusts. */
export const IMAGE_RELEASE_PUBLIC_KEY = 'MCowBQYDK2VwAyEAwCkrMWF7x/CTowuvNj/Nf1gY+pzpogvDKvv1JMlgfks=';

/**
 * The deployment's `PLAYER_RELEASE_PUBLIC_KEY`, read wherever it is used: undefined when empty, and a loud error when it
 * is not the contract's form, such as with a stray newline or as PEM. `atob` would take those for releases, and a screen
 * would refuse its pairing over them.
 */
export function releasePublicKey(env: { PLAYER_RELEASE_PUBLIC_KEY?: string }): string | undefined {
  const key = env.PLAYER_RELEASE_PUBLIC_KEY;
  if (!key) return undefined;
  if (!RELEASE_PUBLIC_KEY.test(key))
    throw new Error("PLAYER_RELEASE_PUBLIC_KEY must be an Ed25519 public key as base64 SPKI DER on one line, 60 characters: the .pub PEM's body");
  return key;
}

const HOUR_MS = 3_600_000;
/**
 * Failed typed handoffs one proven server may make in an hour before its typed codes need their QR token. A guess, not
 * a measure: the owner's pairing volume is not known yet (the proposal's Unknowns).
 */
const HANDOFF_SERVER_FAILURES: CountWindow = { limit: 10, ms: HOUR_MS };
/**
 * Failed typed handoffs from every server between them, times the codes open to a guess, in an hour. A guess finds one
 * of L open codes with odds L in 2^30 (about a billion), so with L open, 1,000 / L failures an hour keep the odds that
 * any guess in that hour finds a code under one in a million. Past it, every server's typed codes need their token.
 * Hostnames are cheap, so this is what holds when many servers guess at once.
 */
const HANDOFF_GUESS_BUDGET = 1_000;
const HANDOFF_FAILURES_KEY = 'pair-handoff-failures';
const serverFailuresKey = (host: string) => `${HANDOFF_FAILURES_KEY}:${host}`;

const VOUCH_TIMEOUT_MS = 5_000;
/** A vouch's answer is a few dozen bytes. */
const MAX_VOUCH_BYTES = 4_096;

/** Domain separation: the same secret signs Better Auth's cookies and socket tickets. */
const PROOF_CONTEXT = 'sf-pair-vouch.v1.';

/**
 * The proof a claiming server at `api` sends the default pairing server at `directory` with its handoff of `code`,
 * which only a holder of its secret can make. It names the default server's host; what stops that server passing it
 * on to another is the vouch, where the asking server names itself and the claimant answers only its own
 * `PAIR_DIRECTORY`.
 */
export const vouchProof = (env: Pick<Env, 'AUTH_SECRET' | 'ENVIRONMENT'>, directory: string, api: string, code: string) =>
  hmac(authSecret(env), `${PROOF_CONTEXT}${new URL(directory).host}.${api}.${code}`);

/**
 * Whether the server at `api` vouches for a handoff of `code` with `proof`: asked with a nonce made now, it answers
 * with the HMAC only a holder of the proof can make (contract `PairVouchResponse`). A server that did not make the
 * proof refuses, so a caller cannot name another server, and a fixed response cannot pass. It also shows `api` is a
 * SignForge device API, so a screen sent there can collect its credential.
 */
async function vouches(directory: string, { code, api, proof }: PairHandoffRequest): Promise<boolean> {
  const nonce = randomToken(32);
  try {
    const res = await fetch(`${api}/pair/vouch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ directory, code, proof, nonce }),
      redirect: 'manual',
      signal: AbortSignal.timeout(VOUCH_TIMEOUT_MS),
    });
    if (res.status !== 200) return false;
    const bytes = await boundedBytes(res, MAX_VOUCH_BYTES);
    if (!bytes) return false;
    const answer = parsePairVouchResponse(JSON.parse(new TextDecoder().decode(bytes)));
    return answer.ok && sameText(answer.value.answer, await hmac(proof, nonce));
  } catch {
    // Unreachable, too slow, or not JSON.
    return false;
  }
}

export async function pairHandoff(c: Context<PairEnv>): Promise<Response> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    // Not JSON: refused below.
  }
  const request = parsePairHandoffRequest(body);
  if (!request.ok) return json({ error: 'invalid_input', message: request.problems.join('; ') }, 400);
  const { code, api, token } = request.value;
  // Each unproven handoff costs a request to the server it names, so callers get a generous limit before the vouch, by
  // address. A Worker on another zone reaches this one from Cloudflare's one Worker address, so there its zone, from
  // `cf-worker`, is the key; from any other address that header is the caller's own, and ignored. Workers on
  // workers.dev may all name one zone, and share its count.
  const ip = clientIp(c);
  const caller = ip === WORKER_SUBREQUEST_IP ? `zone:${c.req.header('cf-worker') ?? ''}` : `ip:${ip}`;
  if (!(await c.env.PAIR_HANDOFF_CALLER_LIMIT.limit({ key: caller })).success)
    return json({ error: 'rate_limited', message: 'too many handoffs from this caller; try again in a minute' }, 429, { 'retry-after': '60' });
  // Proven next: every limit below is keyed by the server, which an unproven caller would only name. Nothing is
  // counted and no code is looked at for a caller that is not the server it names.
  // This server as the handoff reached it, which the claimant checks is the default server it sent its proof to.
  const url = new URL(c.req.url);
  const directory = `${url.origin}${url.pathname.slice(0, -'/pair/handoff'.length)}`;
  if (!(await vouches(directory, request.value))) return json({ error: 'invalid_input', message: `${api} does not vouch for this handoff` }, 422);
  // By host name, without the port: one host is one server, whichever ports it answers on. Its subdomains are
  // distinct servers, as anyone who holds a domain can make many; the global budget below is what holds against that.
  const server = new URL(api).hostname;
  if (!(await c.env.PAIR_HANDOFF_LIMIT.limit({ key: server })).success)
    return json({ error: 'rate_limited', message: 'too many handoffs from this server; try again in a minute' }, 429, { 'retry-after': '60' });
  const now = Date.now();
  // A typed code could be a guess. Its failure is counted against the server and the global budget before the code is
  // looked at, each in one statement, and given back once the handoff succeeds: counted after, every handoff in flight
  // would pass a budget no failure had reached yet. Past either, only a handoff with the token goes on, and the answer
  // says nothing about the code. A token cannot be guessed, so a handoff with one is not counted.
  const taken: [string, number][] = [];
  if (!token) {
    const own = await takeCount(c.env.DB, serverFailuresKey(server), HANDOFF_SERVER_FAILURES, now);
    const limit = Math.max(1, Math.floor(HANDOFF_GUESS_BUDGET / Math.max(1, await openHandoffCodes(c.env.DB, now))));
    const all = own === undefined ? undefined : await takeCount(c.env.DB, HANDOFF_FAILURES_KEY, { limit, ms: HOUR_MS }, now);
    if (own !== undefined && all === undefined) await giveBackCount(c.env.DB, serverFailuresKey(server), own);
    if (own === undefined || all === undefined)
      return json(
        {
          error: 'token_required',
          message: "too many failed handoffs: a typed code is handed off only with the token from its screen's QR code for now; try again shortly",
        },
        403,
      );
    taken.push([serverFailuresKey(server), own], [HANDOFF_FAILURES_KEY, all]);
  }
  const answer = await handOffPairing(c.env.DB, { code, api, tokenHash: token && (await hashSecret(token)), now });
  if (answer) {
    await Promise.all(taken.map(([key, resetsAt]) => giveBackCount(c.env.DB, key, resetsAt)));
    return json(answer satisfies PairHandoffResponse);
  }
  // One answer for unknown, expired, claimed here, handed to another server, and a wrong token.
  return json({ error: 'not_found', message: `pairing code ${code} is not open` }, 404);
}

/**
 * The default pairing server asking whether this server sent a handoff (contract `PairVouchRequest`). Called by a
 * server, from Cloudflare's one Worker address, so not limited by address; it costs two HMACs. A server that hands
 * off nothing vouches for nothing.
 */
export async function pairVouch(c: Context<PairEnv>): Promise<Response> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    // Not JSON: refused below.
  }
  const request = parsePairVouchRequest(body);
  if (!request.ok) return json({ error: 'invalid_input', message: request.problems.join('; ') }, 400);
  const { directory, code, proof, nonce } = request.value;
  const api = c.env.DEVICE_API;
  if (!c.env.PAIR_DIRECTORY || directory !== c.env.PAIR_DIRECTORY || !api || !sameText(proof, await vouchProof(c.env, c.env.PAIR_DIRECTORY, api, code)))
    return json({ error: 'not_found', message: 'this server sent no such handoff' }, 404);
  return json({ answer: await hmac(proof, nonce) } satisfies PairVouchResponse);
}

/**
 * Codes an org may forward to the default pairing server in an hour that it did not have, so one org on a shared
 * server cannot spend that server's failure budget there for the rest. A guess, as the budgets are.
 */
const FORWARDED_MISSES: CountWindow = { limit: 5, ms: HOUR_MS };

const HANDOFF_TIMEOUT_MS = 10_000;

/**
 * The default pairing server, as `claim_screen` reaches it from this server for `orgId`: none while `PAIR_DIRECTORY` is
 * unset, or when it is this server's own device API base, `DEVICE_API`.
 */
export function pairDirectory(env: Env, orgId: string): PairDirectory | undefined {
  const directory = env.PAIR_DIRECTORY;
  if (!directory) return undefined;
  const api = env.DEVICE_API;
  if (directory === api) return undefined;
  return {
    handoff: async (code, token) => {
      // Deployment config, checked where it is used: a wrong one fails claims of other servers' codes loudly, and nothing else.
      if (!DEVICE_API_BASE.test(directory))
        throw new Error(`PAIR_DIRECTORY must be an https device API base, such as https://pair.example.com/v1/device; it is ${directory}`);
      // The screen is sent here, so it is the one address screens reach this server at, not whichever a member used.
      if (!api || !DEVICE_API_BASE.test(api))
        throw new Error(`DEVICE_API must be this server's https device API base, such as https://signage.example.com/v1/device; it is ${api}`);
      // Counted before the default server is asked, and given back unless the code was not open there.
      const missesKey = `pair-forward-misses:${orgId}`;
      const missed = await takeCount(env.DB, missesKey, FORWARDED_MISSES, Date.now());
      if (missed === undefined) return 'org-limited';
      const answer = await askDirectory(directory, { code, api, proof: await vouchProof(env, directory, api, code), ...(token ? { token } : {}) });
      if (answer !== 'not-open') await giveBackCount(env.DB, missesKey, missed);
      return answer;
    },
  };
}

/** One handoff asked of the default pairing server at `directory`, and its answer as `PairDirectory` gives it. */
async function askDirectory(directory: string, request: PairHandoffRequest): ReturnType<PairDirectory['handoff']> {
  let res: Response;
  try {
    res = await fetch(`${directory}/pair/handoff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      redirect: 'manual',
      signal: AbortSignal.timeout(HANDOFF_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('pairing handoff: the default pairing server was not reached', err);
    return 'unavailable';
  }
  if (res.status === 404) return 'not-open';
  if (res.status === 429) return 'rate-limited';
  const answer: unknown = await res.json().catch(() => undefined);
  if (res.status === 403 && typeof answer === 'object' && answer !== null && 'error' in answer && answer.error === 'token_required') return 'token-required';
  const parsed = res.status === 200 ? parsePairHandoffResponse(answer) : undefined;
  if (parsed?.ok) return parsed.value;
  // A 400 or 422 here means this server's own address or proof was refused: worth a look at the deployment.
  console.error('pairing handoff: the default pairing server answered', res.status, answer);
  return 'unavailable';
}
