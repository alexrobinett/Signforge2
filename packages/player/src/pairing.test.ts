// Pairing's handoff (docs/proposals/screen-server.md, step 5), against fake servers on a fixed clock: which server the
// screen polls, what it signs, what it follows and ignores, and which release key it keeps.
import { HANDOFF_KEY, HANDOFF_POLL_CONTEXT, HANDOFF_SIGNATURE, type PairPollResponse } from '@signforge/contract';
import { describe, expect, it } from 'vitest';
import { pair, type PairingOptions, type PairingView } from './pairing';

const DEFAULT = 'https://pair.signforge.example/v1/device';
const CLAIMANT = 'https://signage.example.org/v1/device';
const OTHER = 'https://elsewhere.example.net/v1/device';
const RELEASE_KEY = `MCowBQYDK2VwAyEA${'Q'.repeat(43)}=`;
const T0 = Date.parse('2026-12-11T12:00:00Z');
const TTL_MS = 15 * 60_000;

type Answer = PairPollResponse | { status: number };

/**
 * Fake servers: `pair/start` on any base hands out a code, and each server's `pair/poll` answers from its own queue,
 * repeating the last answer. `sleep` moves the fixed clock on, so a test runs as fast as it can.
 */
function world(polls: Record<string, Answer[]>, opts: Partial<PairingOptions> = {}) {
  let t = T0;
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const shown: { code: string; pairUrl?: string; host: string }[] = [];
  let starts = 0;
  const view: PairingView = { show: (c) => void shown.push(c), hide: () => undefined };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ url, body });
    if (url.endsWith('/pair/start')) {
      starts++;
      return Response.json({
        code: `ABCDE${starts}`,
        pollToken: 'p'.repeat(43),
        expiresAt: new Date(t + TTL_MS).toISOString(),
        pairUrl: `https://cms.example/pair?code=ABCDE${starts}#token=x`,
      });
    }
    const base = url.slice(0, -'/pair/poll'.length);
    const queue = polls[base] ?? [{ status: 'waiting' }];
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    return typeof next.status === 'number' ? new Response('', { status: next.status }) : Response.json(next);
  };
  const run = (stopAfter = 200) => {
    let checks = 0;
    return pair(
      { base: DEFAULT, kind: 'device', handoff: true, stop: async () => ++checks > stopAfter, onCode: () => undefined, ...opts },
      { fetch: fetchImpl, sleep: async (ms) => void (t += ms), now: () => t, view },
    );
  };
  return { run, requests, shown, polledAt: (base: string) => requests.filter((r) => r.url === `${base}/pair/poll`) };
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
  credential: 'sfd_scr_1.secret',
  ...(releaseKey ? { releaseKey } : {}),
});

describe('pairing on the server it started on', () => {
  it('sends a new handoff key with every code, and shows the code, its QR page and the host', async () => {
    const w = world({ [DEFAULT]: [{ status: 'waiting' }, { status: 'expired' }, { status: 'waiting' }, paired()] });
    expect(await w.run()).toEqual({ credential: 'sfd_scr_1.secret', api: DEFAULT });
    const keys = w.requests.filter((r) => r.url.endsWith('/pair/start')).map((r) => r.body.handoffKey);
    expect(keys).toHaveLength(2);
    for (const k of keys) expect(k).toMatch(HANDOFF_KEY);
    expect(keys[0]).not.toBe(keys[1]);
    expect(w.shown[0]).toEqual({ code: 'ABCDE1', pairUrl: 'https://cms.example/pair?code=ABCDE1#token=x', host: 'pair.signforge.example' });
  });

  it('sends no handoff key, and follows no handoff, when its server came from its address', async () => {
    const w = world({ [DEFAULT]: [{ status: 'handed-off', api: CLAIMANT, withToken: true }, { status: 'waiting' }, paired()] }, { handoff: false });
    expect(await w.run()).toEqual({ credential: 'sfd_scr_1.secret', api: DEFAULT });
    expect(w.requests[0]!.body).toEqual({ kind: 'device' });
    expect(w.polledAt(CLAIMANT)).toEqual([]);
  });

  it('keeps the release key of the server it started on over https, and drops it over http', async () => {
    expect(await world({ [DEFAULT]: [paired(RELEASE_KEY)] }).run()).toEqual({ credential: 'sfd_scr_1.secret', api: DEFAULT, releaseKey: RELEASE_KEY });
    const http = 'http://192.168.1.20:8787/v1/device';
    expect(await world({ [http]: [paired(RELEASE_KEY)] }, { base: http }).run()).toEqual({ credential: 'sfd_scr_1.secret', api: http });
  });
});

describe('a handed-off code', () => {
  it('is collected on the claiming server, each poll there signed for that server and the code', async () => {
    const w = world({
      [DEFAULT]: [{ status: 'waiting' }, { status: 'handed-off', api: CLAIMANT, withToken: true }],
      [CLAIMANT]: [{ status: 'waiting' }, { status: 503 }, { status: 'waiting' }, paired()],
    });
    expect(await w.run()).toEqual({ credential: 'sfd_scr_1.secret', api: CLAIMANT });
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
    expect(await w.run()).toEqual({ credential: 'sfd_scr_1.secret', api: CLAIMANT });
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

  it('keeps a release key from the claiming server only when the handoff showed the QR token', async () => {
    const run = (withToken: boolean) => world({ [DEFAULT]: [{ status: 'handed-off', api: CLAIMANT, withToken }], [CLAIMANT]: [paired(RELEASE_KEY)] }).run();
    expect(await run(true)).toEqual({ credential: 'sfd_scr_1.secret', api: CLAIMANT, releaseKey: RELEASE_KEY });
    expect(await run(false)).toEqual({ credential: 'sfd_scr_1.secret', api: CLAIMANT });
  });
});
