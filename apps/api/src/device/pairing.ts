/**
 * Pairing (docs/backend-plan.md#screens), the screen's half. Before the bearer middleware: an
 * unpaired screen has no credential.
 *
 *   POST /v1/device/pair/start   { kind?, handoffHash? } -> PairStartResponse: a code to show, a poll token to keep, a QR code's page
 *   POST /v1/device/pair/poll    { pollToken }           -> PairPollResponse: waiting, expired, paired with the credential (once),
 *                                                           or handed off to another server
 *   POST /v1/device/pair/handoff { code, api, token? }   -> PairHandoffResponse: server to server, below
 *
 * A member claims the code with the `claim_screen` tool (packages/tools/src/pairing.ts). The screen's
 * calls are rate limited per address (`PAIR_START_LIMIT`, `PAIR_POLL_LIMIT`); 429 carries `retry-after`.
 *
 * Any server is a default pairing server for the screens that start on it (docs/proposals/screen-server.md).
 * A screen that sends `handoffHash` can be claimed on another server: a member there types the code, and
 * that server, whose `PAIR_DIRECTORY` is this one, calls `pair/handoff` with its own device API base.
 * This server checks that the base answers a pairing poll as SignForge does, marks the code handed off,
 * and answers with the screen's kind and handoff hash; the screen's next poll here says where it went,
 * and it collects its credential there with the secret behind the hash, which this server never sees.
 * A handoff is called by servers, not members, so `claim_screen`'s per-member limit does not cover it:
 * each address may hand off 10 a minute (`PAIR_HANDOFF_LIMIT`), and past `HANDOFF_FAILURES` failed
 * handoffs in an hour, from any address, a code is handed off only with the token in its `pairUrl`.
 */
import {
  type PairHandoffResponse,
  type PairPollResponse,
  type PairStartResponse,
  DEVICE_API_BASE,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  parsePairHandoffRequest,
  parsePairHandoffResponse,
  parsePairPollResponse,
  parsePairStartRequest,
} from '@signforge/contract';
import { collectPairing, countReached, type CountWindow, handOffPairing, PAIRING_TTL_MS, startPairing, takeCount } from '@signforge/db';
import type { PairDirectory } from '@signforge/tools';
import type { Context } from 'hono';
import { boundedBytes } from '../body';
import { hashSecret, mintCredential } from './credential';

type PairEnv = { Bindings: Env };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

const tooMany = () =>
  json({ error: 'rate_limited', message: 'too many pairing requests from this address; try again in a minute' }, 429, { 'retry-after': '60' });

/** The caller's address as Cloudflare saw it. */
export const clientIp = (c: Context) => c.req.header('cf-connecting-ip') ?? 'unknown';

const POLL_TOKEN = /^[A-Za-z0-9_-]{43}$/;

function randomCode(): string {
  // 256 is a multiple of the alphabet's 32 letters, so every letter is equally likely.
  const bytes = crypto.getRandomValues(new Uint8Array(PAIRING_CODE_LENGTH));
  return [...bytes].map((b) => PAIRING_CODE_ALPHABET[b % PAIRING_CODE_ALPHABET.length]).join('');
}

/** `size` random bytes in base64url: 32 for a poll token (43 characters), 16 for a pair URL's token (22). */
function randomToken(size: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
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
  const { kind, handoffHash } = request.value;
  const pollToken = randomToken(32);
  const pollTokenHash = await hashSecret(pollToken);
  // Only a screen that can be handed off gets a token to hand it off with.
  const token = handoffHash ? randomToken(16) : undefined;
  const handoff = handoffHash && token ? { hash: handoffHash, tokenHash: await hashSecret(token) } : undefined;
  // The QR code's page is the CMS's Screens page. The contract takes only https, which dev's CMS is not.
  const cms = c.env.CMS_ORIGIN?.startsWith('https://') ? c.env.CMS_ORIGIN : undefined;
  const now = Date.now();
  // A clash with a live code is rare (a billion codes); pick another.
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    if (await startPairing(c.env.DB, { code, pollTokenHash, kind, handoff, now })) {
      const body: PairStartResponse = { code, pollToken, expiresAt: new Date(now + PAIRING_TTL_MS).toISOString() };
      // The token in the fragment, which a browser does not send: the CMS's logs never hold it.
      if (cms) body.pairUrl = `${cms}/screens?code=${code}${token ? `#token=${token}` : ''}`;
      return json(body);
    }
  }
  return json({ error: 'unavailable', message: 'no free pairing code; try again' }, 503);
}

export async function pairPoll(c: Context<PairEnv>): Promise<Response> {
  if (!(await c.env.PAIR_POLL_LIMIT.limit({ key: clientIp(c) })).success) return tooMany();
  let pollToken: unknown;
  try {
    pollToken = ((await c.req.json()) as { pollToken?: unknown } | null)?.pollToken;
  } catch {
    // Not JSON: refused below.
  }
  if (typeof pollToken !== 'string' || !POLL_TOKEN.test(pollToken)) return json({ error: 'invalid_input', message: 'send { pollToken } from pair/start' }, 400);
  const result = await collectPairing(c.env.DB, await hashSecret(pollToken), Date.now(), mintCredential);
  // A screen trusts the key its image carries; a server that signs with another names it, for the screen to pin.
  const key = c.env.PLAYER_RELEASE_PUBLIC_KEY;
  const body: PairPollResponse = result.status === 'paired' && key && key !== IMAGE_RELEASE_PUBLIC_KEY ? { ...result, releaseKey: key } : result;
  return json(body);
}

/** The key SignForge's published images carry (device/pi/player-release.pub), which every screen trusts. */
export const IMAGE_RELEASE_PUBLIC_KEY = 'MCowBQYDK2VwAyEAwCkrMWF7x/CTowuvNj/Nf1gY+pzpogvDKvv1JMlgfks=';

/**
 * Failed handoffs, across every address, before a code is handed off only with its pair URL's token. A guess at a
 * 6-character code (about a billion) finds one of L live codes with odds L in a billion, so this caps the guesses at
 * 2,400 a day. A guess, not a measure: the owner's pairing volume is not known yet (the proposal's Unknowns).
 */
const HANDOFF_FAILURES: CountWindow = { limit: 100, ms: 3_600_000 };
const HANDOFF_FAILURES_KEY = 'pair-handoff-failures';

const PROBE_TIMEOUT_MS = 5_000;
/** A pairing poll's answer is a few dozen bytes. */
const MAX_PROBE_BYTES = 4_096;

/**
 * Whether `api` answers a pairing poll as a SignForge device API does: a poll token no screen holds is expired. A
 * screen handed to anything else could not collect its credential there, and its code would be spent.
 */
async function answersAsSignForge(api: string): Promise<boolean> {
  try {
    const res = await fetch(`${api}/pair/poll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pollToken: randomToken(32) }),
      redirect: 'manual',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (res.status !== 200) return false;
    const bytes = await boundedBytes(res, MAX_PROBE_BYTES);
    if (!bytes) return false;
    const answer = parsePairPollResponse(JSON.parse(new TextDecoder().decode(bytes)));
    return answer.ok && answer.value.status === 'expired';
  } catch {
    // Unreachable, too slow, or not JSON.
    return false;
  }
}

export async function pairHandoff(c: Context<PairEnv>): Promise<Response> {
  if (!(await c.env.PAIR_HANDOFF_LIMIT.limit({ key: clientIp(c) })).success) return tooMany();
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    // Not JSON: refused below.
  }
  const request = parsePairHandoffRequest(body);
  if (!request.ok) return json({ error: 'invalid_input', message: request.problems.join('; ') }, 400);
  const { code, api, token } = request.value;
  const now = Date.now();
  // Before the code is looked at, so the answer says nothing about it.
  if (!token && (await countReached(c.env.DB, HANDOFF_FAILURES_KEY, HANDOFF_FAILURES, now)))
    return json(
      { error: 'token_required', message: "too many failed handoffs: a code is handed off only with the token from its screen's QR code for now" },
      403,
    );
  if (!(await answersAsSignForge(api))) return json({ error: 'invalid_input', message: `${api} does not answer as a SignForge device API` }, 422);
  const answer = await handOffPairing(c.env.DB, { code, api, tokenHash: token && (await hashSecret(token)), now });
  if (answer) return json(answer satisfies PairHandoffResponse);
  await takeCount(c.env.DB, HANDOFF_FAILURES_KEY, HANDOFF_FAILURES, now);
  // One answer for unknown, expired, claimed here, handed to another server, and a wrong token.
  return json({ error: 'not_found', message: `pairing code ${code} is not open` }, 404);
}

const HANDOFF_TIMEOUT_MS = 10_000;

/**
 * The default pairing server, as `claim_screen` reaches it from this server: none while `PAIR_DIRECTORY` is unset, or
 * when it is this server's own device API base (`requestUrl`'s origin, where members and screens reach it).
 */
export function pairDirectory(env: Env, requestUrl: string): PairDirectory | undefined {
  const directory = env.PAIR_DIRECTORY;
  if (!directory) return undefined;
  const api = new URL('/v1/device', requestUrl).href;
  if (directory === api) return undefined;
  return {
    handoff: async (code, token) => {
      // Deployment config, checked where it is used: a wrong one fails claims of other servers' codes loudly, and nothing else.
      if (!DEVICE_API_BASE.test(directory))
        throw new Error(`PAIR_DIRECTORY must be an https device API base, such as https://pair.example.com/v1/device; it is ${directory}`);
      let res: Response;
      try {
        res = await fetch(`${directory}/pair/handoff`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code, api, ...(token ? { token } : {}) }),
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
      if (res.status === 403 && typeof answer === 'object' && answer !== null && 'error' in answer && answer.error === 'token_required')
        return 'token-required';
      const parsed = res.status === 200 ? parsePairHandoffResponse(answer) : undefined;
      if (parsed?.ok) return parsed.value;
      // A 400 or 422 here means this server's own address was refused: worth a look at the deployment.
      console.error('pairing handoff: the default pairing server answered', res.status, answer);
      return 'unavailable';
    },
  };
}
