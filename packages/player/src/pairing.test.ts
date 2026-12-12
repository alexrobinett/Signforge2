// Pairing's handoff (docs/proposals/screen-server.md, step 5), against fake servers on a fixed clock: which server the
// screen polls, what it signs, what it follows and ignores, and which release key it keeps.
import { HANDOFF_KEY, HANDOFF_POLL_CONTEXT, HANDOFF_SIGNATURE, type PairPollResponse } from '@signforge/contract';
import { describe, expect, it, vi } from 'vitest';
import { pair, type PairingOptions, type PairingView } from './pairing';

const DEFAULT = 'https://pair.signforge.example/v1/device';
const CLAIMANT = 'https://signage.example.org/v1/device';
const OTHER = 'https://elsewhere.example.net/v1/device';
const RELEASE_KEY = `MCowBQYDK2VwAyEA${'Q'.repeat(43)}=`;
const T0 = Date.parse('2026-12-11T12:00:00Z');
const TTL_MS = 15 * 60_000;
const CREDENTIAL = `sfd_scr_1.${'S'.repeat(43)}`;

type Answer = PairPollResponse | { status: number; retryAfter?: string };

interface WorldOptions extends Partial<PairingOptions> {
  /** How far after the screen's clock each code's `expiresAt` is (the API's 15 minutes unless set). */
  expiresInMs?: number;
  /** Called with each request's URL: a test may move the screen's wall clock (`clock.wall`), as NTP would. */
  onRequest?: (url: string, clock: { wall: number; mono: number }) => void;
}

/**
 * Fake servers: `pair/start` on any base hands out a code, and each server's `pair/poll` answers from its own queue,
 * repeating the last answer. `sleep` moves both fixed clocks on (the wall clock and the monotonic one), so a test runs
 * as fast as it can.
 */
function world(polls: Record<string, Answer[]>, { expiresInMs = TTL_MS, onRequest, ...opts }: WorldOptions = {}) {
  const clock = { wall: T0, mono: 1000 };
  let slept = 0;
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const shown: { code: string; pairUrl?: string; host: string }[] = [];
  let starts = 0;
  const view: PairingView = { show: (c) => void shown.push(c), hide: () => undefined };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ url, body });
    onRequest?.(url, clock);
    if (url.endsWith('/pair/start')) {
      starts++;
      return Response.json({
        code: `ABCDE${starts}`,
        pollToken: 'p'.repeat(43),
        expiresAt: new Date(clock.wall + expiresInMs).toISOString(),
        pairUrl: `https://cms.example/pair?code=ABCDE${starts}#token=x`,
      });
    }
    const base = url.slice(0, -'/pair/poll'.length);
    const queue = polls[base] ?? [{ status: 'waiting' }];
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    if (typeof next.status !== 'number') return Response.json(next);
    return new Response('', { status: next.status, headers: 'retryAfter' in next && next.retryAfter ? { 'retry-after': next.retryAfter } : {} });
  };
  const run = (stopAfter = 200) => {
    let checks = 0;
    return pair(
      { base: DEFAULT, kind: 'device', handoff: true, stop: async () => ++checks > stopAfter, onCode: () => undefined, ...opts },
      {
        fetch: fetchImpl,
        sleep: async (ms) => {
          slept += ms;
          clock.wall += ms;
          clock.mono += ms;
        },
        now: () => clock.wall,
        monotonic: () => clock.mono,
        view,
      },
    );
  };
  return { run, requests, shown, slept: () => slept, polledAt: (base: string) => requests.filter((r) => r.url === `${base}/pair/poll`) };
}

const b64urlBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function signedFor(api: string, code: string, handoffKey: string, signature: string): Promise<boolean> {
  const key = await crypto.subtle.importKey('raw', b64urlBytes(handoffKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    b64urlBytes(signature),
    new TextEncoder().encode(`${HANDOFF_POLL_CONTEXT}${api}\n${code}`),
  );
}

const paired = (releaseKey?: string): PairPollResponse => ({
  status: 'paired',
  screenId: 'scr_1',
  credential: CREDENTIAL,
  ...(releaseKey ? { releaseKey } : {}),
});

describe('pairing on the server it started on', () => {
  it('sends a new handoff key with every code, and shows the code, its QR page and the host', async () => {
    const w = world({ [DEFAULT]: [{ status: 'waiting' }, { status: 'expired' }, { status: 'waiting' }, paired()] });
    expect(await w.run()).toEqual({ credential: CREDENTIAL, api: DEFAULT });
    const keys = w.requests.filter((r) => r.url.endsWith('/pair/start')).map((r) => r.body.handoffKey);
    expect(keys).toHaveLength(2);
    for (const k of keys) expect(k).toMatch(HANDOFF_KEY);
    expect(keys[0]).not.toBe(keys[1]);
    expect(w.shown[0]).toEqual({ code: 'ABCDE1', pairUrl: 'https://cms.example/pair?code=ABCDE1#token=x', host: 'pair.signforge.example' });
  });

  it('makes each handoff key with a private half that cannot be exported', async () => {
    const made = vi.spyOn(crypto.subtle, 'generateKey');
    try {
      await world({ [DEFAULT]: [{ status: 'expired' }, paired()] }).run();
      const pairs = (await Promise.all(made.mock.results.map((r) => r.value))) as CryptoKeyPair[];
      expect(pairs).toHaveLength(2);
      for (const { privateKey } of pairs) {
        expect(privateKey.extractable).toBe(false);
        await expect(crypto.subtle.exportKey('pkcs8', privateKey)).rejects.toThrow();
      }
    } finally {
      made.mockRestore();
    }
  });

  it('sends no handoff key, and follows no handoff, when its server came from its address', async () => {
    const w = world({ [DEFAULT]: [{ status: 'handed-off', api: CLAIMANT, withToken: true }, { status: 'waiting' }, paired()] }, { handoff: false });
    expect(await w.run()).toEqual({ credential: CREDENTIAL, api: DEFAULT });
    expect(w.requests[0]!.body).toEqual({ kind: 'device' });
    expect(w.polledAt(CLAIMANT)).toEqual([]);
  });

  it('keeps the release key of the server it started on over https, and drops it over http', async () => {
    expect(await world({ [DEFAULT]: [paired(RELEASE_KEY)] }).run()).toEqual({ credential: CREDENTIAL, api: DEFAULT, releaseKey: RELEASE_KEY });
    const http = 'http://192.168.1.20:8787/v1/device';
    expect(await world({ [http]: [paired(RELEASE_KEY)] }, { base: http }).run()).toEqual({ credential: CREDENTIAL, api: http });
  });
});

describe('a rate limit', () => {
  it('is waited out for a few minutes at most, and stops as soon as a credential turns up', async () => {
    const w = world({ [DEFAULT]: [{ status: 429, retryAfter: '2000000' }, { status: 'waiting' }, paired()] });
    expect(await w.run()).toEqual({ credential: CREDENTIAL, api: DEFAULT });
    expect(w.slept()).toBeLessThanOrEqual(5 * 60_000 + 3 * 5000);
    const stopped = world({ [DEFAULT]: [{ status: 429, retryAfter: '2000000' }] });
    expect(await stopped.run(3)).toBeUndefined();
    expect(stopped.slept()).toBeLessThanOrEqual(3 * 5000);
  });
});

describe('a handed-off code', () => {
  it('is collected on the claiming server, each poll there signed for that server and the code', async () => {
    const w = world({
      [DEFAULT]: [{ status: 'waiting' }, { status: 'handed-off', api: CLAIMANT, withToken: true }],
      [CLAIMANT]: [{ status: 'waiting' }, { status: 503 }, { status: 'waiting' }, paired()],
    });
    expect(await w.run()).toEqual({ credential: CREDENTIAL, api: CLAIMANT });
    expect(w.polledAt(DEFAULT)).toHaveLength(2);
    const polls = w.polledAt(CLAIMANT);
    expect(polls).toHaveLength(4);
    const handoffKey = String(w.requests[0]!.body.handoffKey);
    for (const { body } of polls) {
      expect(Object.keys(body).sort()).toEqual(['code', 'handoffKey', 'signature']);
      expect(body.code).toBe('ABCDE1');
      expect(body.handoffKey).toBe(handoffKey);
      expect(body.signature).toMatch(HANDOFF_SIGNATURE);
      expect(await signedFor(CLAIMANT, 'ABCDE1', handoffKey, String(body.signature))).toBe(true);
      expect(await signedFor(DEFAULT, 'ABCDE1', handoffKey, String(body.signature))).toBe(false);
    }
    // The card says where the screen is pairing now.
    expect(w.shown.at(-1)).toMatchObject({ code: 'ABCDE1', host: 'signage.example.org' });
  });

  it('follows one handoff only: another from the claiming server is ignored', async () => {
    const w = world({
      [DEFAULT]: [{ status: 'handed-off', api: CLAIMANT, withToken: true }],
      [CLAIMANT]: [{ status: 'handed-off', api: OTHER, withToken: true }, { status: 'waiting' }, paired()],
    });
    expect(await w.run()).toEqual({ credential: CREDENTIAL, api: CLAIMANT });
    expect(w.polledAt(OTHER)).toEqual([]);
    expect(w.requests.filter((r) => r.url.startsWith(CLAIMANT) && !r.url.endsWith('/pair/poll'))).toEqual([]);
  });

  it('keeps polling through expired until the code expires, then starts again where it started', async () => {
    const w = world({
      [DEFAULT]: [{ status: 'handed-off', api: CLAIMANT, withToken: true }, { status: 'waiting' }],
      [CLAIMANT]: [{ status: 'expired' }],
    });
    expect(await w.run(400)).toBeUndefined();
    const claimantPolls = w.polledAt(CLAIMANT).length;
    // One poll every 5 s for the code's 15 minutes, then a new code from the default server.
    expect(claimantPolls).toBeGreaterThanOrEqual(TTL_MS / 5000 - 1);
    expect(claimantPolls).toBeLessThanOrEqual(TTL_MS / 5000 + 1);
    const starts = w.requests.filter((r) => r.url.endsWith('/pair/start'));
    expect(starts.map((r) => r.url)).toEqual([`${DEFAULT}/pair/start`, `${DEFAULT}/pair/start`]);
    expect(starts[1]!.body.handoffKey).not.toBe(starts[0]!.body.handoffKey);
  });

  /** How many times the claimant was polled before the screen started a new code on the default server. */
  const claimantPollsBeforeNewCode = async (opts: WorldOptions = {}, claimant: Answer[] = [{ status: 'waiting' }]) => {
    const w = world({ [DEFAULT]: [{ status: 'handed-off', api: CLAIMANT, withToken: true }, { status: 'waiting' }], [CLAIMANT]: claimant }, opts);
    expect(await w.run(400)).toBeUndefined();
    expect(w.requests.filter((r) => r.url.endsWith('/pair/start'))).toHaveLength(2);
    return w.polledAt(CLAIMANT).length;
  };
  const FULL_TTL_POLLS = TTL_MS / 5000;

  it("counts the code's time down on a clock that NTP cannot move", async () => {
    // A fresh Pi sets its clock a day forward, or back, just after the handoff: the code is still followed for its 15 minutes.
    for (const jump of [24 * 3_600_000, -24 * 3_600_000]) {
      let jumped = false;
      const polls = await claimantPollsBeforeNewCode({
        onRequest: (url, clock) => {
          if (url.startsWith(CLAIMANT) && !jumped) {
            jumped = true;
            clock.wall += jump;
          }
        },
      });
      expect(polls).toBeGreaterThanOrEqual(FULL_TTL_POLLS - 1);
      expect(polls).toBeLessThanOrEqual(FULL_TTL_POLLS + 1);
    }
  });

  it("follows a code for the API's 15 minutes when its expiresAt is not believable on this clock, and to its expiresAt when it is", async () => {
    for (const expiresInMs of [-60_000, 2 * 3_600_000]) {
      const polls = await claimantPollsBeforeNewCode({ expiresInMs });
      expect(polls).toBeGreaterThanOrEqual(FULL_TTL_POLLS - 1);
      expect(polls).toBeLessThanOrEqual(FULL_TTL_POLLS + 1);
    }
    const polls = await claimantPollsBeforeNewCode({ expiresInMs: 5 * 60_000 });
    expect(polls).toBeGreaterThanOrEqual(5 * 12 - 1);
    expect(polls).toBeLessThanOrEqual(5 * 12 + 1);
  });

  it("waits out a claimant's rate limit only until the code's time is up, however long its Retry-After", async () => {
    let newCodeAt = 0;
    let starts = 0;
    await claimantPollsBeforeNewCode({ onRequest: (url, clock) => void (url.endsWith('/pair/start') && ++starts === 2 && (newCodeAt = clock.mono)) }, [
      { status: 429, retryAfter: '2000000' },
    ]);
    expect(newCodeAt).toBeGreaterThan(1000 + TTL_MS - 10_000);
    expect(newCodeAt).toBeLessThanOrEqual(1000 + TTL_MS + 10_000);
  });

  it('keeps a release key from the claiming server only when the handoff showed the QR token', async () => {
    const run = (withToken: boolean) => world({ [DEFAULT]: [{ status: 'handed-off', api: CLAIMANT, withToken }], [CLAIMANT]: [paired(RELEASE_KEY)] }).run();
    expect(await run(true)).toEqual({ credential: CREDENTIAL, api: CLAIMANT, releaseKey: RELEASE_KEY });
    expect(await run(false)).toEqual({ credential: CREDENTIAL, api: CLAIMANT });
  });
});
