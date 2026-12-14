// A screen whose server comes from its supervisor (docs/proposals/screen-server.md, step 5): it pairs on the default
// server, which may hand its code to another server. The fixture server is the default server and the supervisor; the
// claiming servers are https APIs that Playwright answers in the page, as a real one would over the network.
import { webcrypto } from 'node:crypto';
import { HANDOFF_POLL_CONTEXT } from '@signforge/contract';
import jsQR from 'jsqr';
import type { Page, Request, Route } from 'playwright';
import { expect, it } from 'vitest';
import type { FixtureServer } from './fixture-server';
import { useHarness, type Player } from './harness';

const h = useHarness();

const CLAIMANT = 'https://signage.example.org/v1/device';
const OTHER = 'https://elsewhere.example.net/v1/device';
const CLAIMED = `sfd_scr_claimed.${'C'.repeat(43)}`;
const RELEASE_KEY = `MCowBQYDK2VwAyEA${'Q'.repeat(43)}=`;
const PAIR_URL = 'https://pair.signforge.example/pair';

/** A device API that Playwright answers: its `pair/poll` from `answers` (the last repeated), every request recorded. */
interface StubApi {
  requests: { path: string; body: Record<string, unknown>; bearer?: string }[];
  answers: unknown[];
}

async function stubApi(page: Page, base: string, answers: unknown[] = [{ status: 'waiting' }]): Promise<StubApi> {
  const api: StubApi = { requests: [], answers };
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, if-none-match' };
  await page.route(`${base}/**`, async (route: Route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const path = req.url().slice(base.length);
    const bearer = /^Bearer (\S+)$/.exec((await req.allHeaders()).authorization ?? '')?.[1];
    api.requests.push({ path, body: req.postData() ? JSON.parse(req.postData()!) : {}, ...(bearer ? { bearer } : {}) });
    if (path !== '/pair/poll') return route.fulfill({ status: 503, headers: cors, body: '' });
    const answer = api.answers.length > 1 ? api.answers.shift() : api.answers[0];
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(answer) });
  });
  return api;
}

/** A freshly flashed screen opened as the kiosk will open it: no `content=`, its server from the supervisor's `/server`. */
const flashed = (server: FixtureServer) => {
  server.supervisorCredential = undefined;
  server.supervisorServes = true;
  server.authorised.clear();
  server.pairUrl = PAIR_URL;
};

const b64urlBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function signedFor(api: string, code: string, handoffKey: string, signature: string): Promise<boolean> {
  const key = await webcrypto.subtle.importKey('raw', b64urlBytes(handoffKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return webcrypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    b64urlBytes(signature),
    new TextEncoder().encode(`${HANDOFF_POLL_CONTEXT}${api}\n${code}`),
  );
}

/** The pairing card's text lines, and what its QR code reads as, painted by Chromium and decoded as a phone would. */
const card = (p: Player) =>
  p.page.evaluate(async () => {
    const el = document.querySelector('#pair .card');
    if (!el) return undefined;
    const svg = el.querySelector('.qr svg');
    let rgba: number[] = [];
    let width = 0;
    if (svg) {
      const img = new Image();
      img.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
      await img.decode();
      width = 400;
      const c = Object.assign(document.createElement('canvas'), { width, height: width });
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0, width, width);
      rgba = [...g.getImageData(0, 0, width, width).data];
    }
    return {
      code: el.querySelector('.code')?.textContent ?? '',
      hint: el.querySelector('.hint')?.textContent ?? '',
      server: el.querySelector('.server')?.textContent ?? '',
      rgba,
      width,
    };
  });
const qrText = (c: NonNullable<Awaited<ReturnType<typeof card>>>) => (c.width ? jsQR(Uint8ClampedArray.from(c.rgba), c.width, c.width)?.data : undefined);

it('a screen started on the default server is handed off, signs its polls on the claimant, and collects its credential there', async () => {
  let claimant!: StubApi;
  const p = await h.openPlayer(
    (server) => {
      flashed(server);
      server.pairReleaseKey = RELEASE_KEY;
    },
    { pairmove: '1' },
    { before: async (page) => (claimant = await stubApi(page, CLAIMANT, [{ status: 'waiting' }, { status: 'waiting' }])) },
  );
  const code = (await p.until((s) => s.pairing !== '')).pairing;
  const start = p.server.pairings.find((x) => x.code === code)!;
  expect(start.handoffKey).toMatch(/^B[A-Za-z0-9_-]{86}$/);
  const first = (await card(p))!;
  expect(first.server).toBe(`Pairing with ${new URL(p.server.deviceApi).host}`);
  expect(qrText(first)).toBe(`${PAIR_URL}?code=${code}#token=${'T'.repeat(22)}`);

  p.server.handOff(code, CLAIMANT, true);
  await expect.poll(() => claimant.requests.length, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await card(p))?.server, { timeout: 5000 }).toBe('Pairing with signage.example.org');
  claimant.answers.push({ status: 'paired', screenId: 'scr_claimed', credential: CLAIMED, releaseKey: RELEASE_KEY });

  // The supervisor keeps it, bound to the claimant, with the claimant's key: the member scanned the QR code.
  await expect.poll(() => p.server.supervisorCredential, { timeout: 20_000 }).toBe(CLAIMED);
  expect(p.server.supervisorApi).toBe(CLAIMANT);
  expect(p.server.supervisorReleaseKey).toBe(RELEASE_KEY);
  const polls = claimant.requests.filter((r) => r.path === '/pair/poll');
  for (const { body } of polls) {
    expect(body).toEqual({ code, handoffKey: start.handoffKey, signature: expect.any(String) });
    expect(await signedFor(CLAIMANT, code, start.handoffKey!, String(body.signature))).toBe(true);
  }

  // The player starts again on the server `/server` now names, and sends the credential there, never to the default server.
  await expect.poll(() => p.server.requestsTo(/^\/$/).length, { timeout: 10_000 }).toBe(2);
  await expect.poll(() => claimant.requests.some((r) => r.path === '/sync' && r.bearer === CLAIMED), { timeout: 15_000 }).toBe(true);
  expect(p.server.requests.filter((r) => r.bearer)).toEqual([]);
  expect(await p.page.evaluate(() => document.getElementById('status')!.textContent)).toContain('Paired with signage.example.org');
});

it('ignores a handed-off from a server it was not started on, and a second one', async () => {
  let claimant!: StubApi;
  let other!: StubApi;
  const p = await h.openPlayer(
    flashed,
    { pairmove: '1' },
    {
      before: async (page) => {
        // The claimant says the code went elsewhere again: never followed.
        claimant = await stubApi(page, CLAIMANT, [{ status: 'handed-off', api: OTHER, withToken: true }]);
        other = await stubApi(page, OTHER);
      },
    },
  );
  const code = (await p.until((s) => s.pairing !== '')).pairing;
  const pairing = p.server.handOff(code, CLAIMANT, true);
  await expect.poll(() => claimant.requests.length, { timeout: 15_000 }).toBeGreaterThan(1);
  // A second handoff on the default server is never seen: the screen polls only the claimant now.
  pairing.handedOff = { api: OTHER, withToken: true };
  const defaultPolls = p.server.requestsTo(/^\/content\/pair\/poll$/).length;
  // Two more polls on the claimant: a full poll interval in which the default server's handoff could have been seen.
  const claimantPolls = claimant.requests.length;
  await expect.poll(() => claimant.requests.length, { timeout: 15_000 }).toBeGreaterThan(claimantPolls + 1);
  expect(other.requests).toEqual([]);
  expect(p.server.requestsTo(/^\/content\/pair\/poll$/).length).toBe(defaultPolls);
  expect(claimant.requests.length).toBeGreaterThan(2);

  claimant.answers.splice(0, claimant.answers.length, { status: 'paired', screenId: 'scr_claimed', credential: CLAIMED });
  await expect.poll(() => p.server.supervisorApi, { timeout: 15_000 }).toBe(CLAIMANT);
  expect(other.requests).toEqual([]);
});

it('does not send the supervisor a release key from a claimant whose handoff did not show the QR token', async () => {
  let claimant!: StubApi;
  const p = await h.openPlayer(
    flashed,
    { pairmove: '1' },
    {
      before: async (page) =>
        (claimant = await stubApi(page, CLAIMANT, [{ status: 'paired', screenId: 'scr_claimed', credential: CLAIMED, releaseKey: RELEASE_KEY }])),
    },
  );
  const code = (await p.until((s) => s.pairing !== '')).pairing;
  p.server.handOff(code, CLAIMANT, false);
  await expect.poll(() => p.server.supervisorCredential, { timeout: 15_000 }).toBe(CLAIMED);
  expect(claimant.requests.filter((r) => r.path === '/pair/poll')).toHaveLength(1);
  expect(p.server.supervisorApi).toBe(CLAIMANT);
  expect(p.server.credentialPosts.every((b) => !('releaseKey' in b))).toBe(true);
});

it("drops an http API's release key, and keeps its credential", async () => {
  const content = h.content([{ id: 'a', durationMs: 800 }]);
  const p = await h.openPlayer(
    (server) => {
      flashed(server);
      server.pairReleaseKey = RELEASE_KEY;
      server.publish(content);
    },
    { pairmove: '1' },
  );
  const code = (await p.until((s) => s.pairing !== '')).pairing;
  const credential = p.server.claim(code);
  await p.until((s) => s.manifestId === content.manifest.id && s.played > 0, 15_000);
  expect(p.server.supervisorCredential).toBe(credential);
  expect(p.server.supervisorApi).toBe(p.server.deviceApi);
  expect(p.server.credentialPosts).toEqual([{ credential, api: p.server.deviceApi }]);
  expect(p.server.requestsTo(/^\/$/)).toHaveLength(1); // paired where it started: no reload
});

it('a screen opened with content= sends no handoff key, and never asks the supervisor for its server', async () => {
  const p = await h.openPlayer(
    (server) => {
      flashed(server);
    },
    (server) => ({ content: server.deviceApi, pairmove: '1' }),
  );
  const code = (await p.until((s) => s.pairing !== '')).pairing;
  expect(p.server.pairings.find((x) => x.code === code)!.handoffKey).toBeUndefined();
  expect(p.server.requestsTo(/^\/supervisor\/server$/)).toEqual([]);
});

it('names the server it is paired with on its status screen, and never over content', async () => {
  const p = await h.openPlayer((server) => (server.supervisorServes = true), {});
  const statusText = () =>
    p.page.evaluate(() => ({
      text: document.getElementById('status')!.textContent,
      shown: getComputedStyle(document.getElementById('status')!).display !== 'none',
    }));
  await expect
    .poll(async () => (await statusText()).text, { timeout: 10_000 })
    .toBe(`SignForge\nPaired with ${new URL(p.server.deviceApi).host}\nWaiting for content…`);
  const content = h.content([{ id: 'a', durationMs: 800 }]);
  p.server.publish(content);
  p.server.push({ type: 'manifest', id: content.manifest.id });
  await p.until((s) => s.played > 0, 15_000);
  expect((await statusText()).shown).toBe(false);
});

/** Answer the supervisor's `GET /server` with `answer(n)` for its n-th ask (from 1), or let the fixture answer it. */
const supervisorServer = (page: Page, answer: (n: number) => ((route: Route) => Promise<void>) | undefined) => {
  let n = 0;
  return page.route('**/supervisor/server', (route) => (answer(++n) ?? ((r: Route) => r.continue()))(route));
};
const handoffKeyOfCode = async (p: Player) => {
  const code = (await p.until((s) => s.pairing !== '', 25_000)).pairing;
  return p.server.pairings.find((x) => x.code === code)!.handoffKey;
};

it('a kiosk loaded while its supervisor restarts plays the static content, keeps asking, and reloads onto the server it then names', async () => {
  // Refused through the boot's five tries and the first ask after: the supervisor is waiting out systemd's RestartSec.
  const p = await h.openPlayer(
    flashed,
    { pairmove: '1' },
    { before: (page) => supervisorServer(page, (n) => (n <= 6 ? (r) => r.abort('connectionrefused') : undefined)) },
  );
  await expect.poll(() => p.server.requestsTo(/^\/supervisor\/server$/).length, { timeout: 20_000 }).toBeGreaterThan(0);
  // The reload comes once the page has the supervisor's answer, after the server has seen the ask: waited for, not assumed.
  await expect.poll(() => p.server.requestsTo(/^\/$/).length, { timeout: 20_000 }).toBe(2);
  expect(await handoffKeyOfCode(p)).toMatch(/^B[A-Za-z0-9_-]{86}$/);
  expect(p.server.requestsTo(/^\/$/)).toHaveLength(2);
});

it("a supervisor's 500 is not taken for having no server: the screen asks again and pairs where it then names", async () => {
  const p = await h.openPlayer(
    flashed,
    { pairmove: '1' },
    { before: (page) => supervisorServer(page, (n) => (n === 1 ? (r) => r.fulfill({ status: 500, body: '' }) : undefined)) },
  );
  expect(await handoffKeyOfCode(p)).toMatch(/^B[A-Za-z0-9_-]{86}$/);
  expect(p.server.requestsTo(/^\/$/)).toHaveLength(1);
});

/** Make the supervisor answer `POST /credential` with `status` (its first `times` posts), as one that will not keep it. */
const refuseCredential = (page: Page, status: number, times = Infinity) => {
  const refused: Request[] = [];
  return {
    refused,
    route: page.route('**/supervisor/credential', (route) => {
      if (route.request().method() !== 'POST' || refused.length >= times) return route.continue();
      refused.push(route.request());
      return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: 'refused' }) });
    }),
  };
};
const statusShown = (p: Player) =>
  p.page.evaluate(() => ({
    text: document.getElementById('status')!.textContent,
    shown: getComputedStyle(document.getElementById('status')!).display !== 'none',
  }));

it('pairs again with a new code where it started when the supervisor refuses the handed-off credential (a 4xx)', async () => {
  let claimant!: StubApi;
  let refusal!: ReturnType<typeof refuseCredential>;
  const p = await h.openPlayer(
    flashed,
    { pairmove: '1' },
    {
      before: async (page) => {
        claimant = await stubApi(page, CLAIMANT, [{ status: 'paired', screenId: 'scr_claimed', credential: CLAIMED }]);
        refusal = refuseCredential(page, 400, 1);
        await refusal.route;
      },
    },
  );
  const first = (await p.until((s) => s.pairing !== '')).pairing;
  p.server.handOff(first, CLAIMANT, true);
  await expect.poll(() => refusal.refused.length, { timeout: 15_000 }).toBe(1);
  // A new code from the default server, with a new handoff key, and nothing left saying "Starting…".
  const second = (await p.until((s) => s.pairing !== '' && s.pairing !== first, 15_000)).pairing;
  const pairing = p.server.pairings.find((x) => x.code === second)!;
  expect(pairing.handoffKey).toMatch(/^B[A-Za-z0-9_-]{86}$/);
  expect(pairing.handoffKey).not.toBe(p.server.pairings.find((x) => x.code === first)!.handoffKey);
  expect((await statusShown(p)).shown).toBe(false);
  expect((await card(p))?.server).toBe(`Pairing with ${new URL(p.server.deviceApi).host}`);
  // Handed off again, the supervisor keeps it this time.
  claimant.answers.splice(0, claimant.answers.length, { status: 'paired', screenId: 'scr_claimed', credential: CLAIMED });
  p.server.handOff(second, CLAIMANT, true);
  await expect.poll(() => p.server.supervisorApi, { timeout: 15_000 }).toBe(CLAIMANT);
});

it('never covers content with "Paired with" while the supervisor has yet to take a handed-off credential', async () => {
  // An hour-long spot: each spot that starts clears the status, so only a long one shows what covers it.
  const content = h.content([{ id: 'a', durationMs: 3_600_000 }]);
  let refusal!: ReturnType<typeof refuseCredential>;
  const p = await h.openPlayer(
    (server) => {
      server.supervisorServes = true;
      server.pairUrl = PAIR_URL;
      server.publish(content);
    },
    { pairmove: '1' },
    {
      before: async (page) => {
        await stubApi(page, CLAIMANT, [{ status: 'paired', screenId: 'scr_claimed', credential: CLAIMED }]);
        refusal = refuseCredential(page, 503);
        await refusal.route;
      },
    },
  );
  await p.until((s) => s.manifestId === content.manifest.id && s.played > 0, 15_000);
  // The supervisor loses its credential and the kiosk restarts: the cached content plays while the screen pairs.
  p.server.supervisorCredential = undefined;
  await p.page.reload();
  const code = (await p.until((s) => s.pairing !== '' && s.played > 0, 15_000)).pairing;
  p.server.handOff(code, CLAIMANT, true);
  await expect.poll(() => refusal.refused.length, { timeout: 15_000 }).toBeGreaterThan(0);
  await p.until((s) => s.auth === 'paired elsewhere');
  expect(await statusShown(p)).toMatchObject({ shown: false });
});

it('shows the code, without a QR code, when its page is too long for one', async () => {
  const p = await h.openPlayer(
    (server) => {
      flashed(server);
      server.pairUrl = `https://pair.signforge.example/${'x'.repeat(3000)}`;
    },
    { pairmove: '1' },
  );
  const code = (await p.until((s) => s.pairing !== '')).pairing;
  await expect.poll(async () => (await card(p))?.code, { timeout: 5000 }).toBe(`${code.slice(0, 3)} ${code.slice(3)}`);
  const c = (await card(p))!;
  expect(c.width).toBe(0);
  expect(c.hint).toBe('Enter this code in SignForge to add the screen');
});

it('wraps a long host inside the card, on screen, in landscape and in portrait', async () => {
  const host = `${'screens-for-the-north-wing-of-the-main-building'.repeat(1)}.${'a-very-long-subdomain-name-for-signage'.repeat(1)}.${'x'.repeat(60)}.example.org`;
  const longApi = `https://${host}/v1/device`;
  const p = await h.openPlayer(flashed, { pairmove: '1' }, { before: (page) => stubApi(page, longApi) });
  const code = (await p.until((s) => s.pairing !== '')).pairing;
  p.server.handOff(code, longApi, true);
  await expect.poll(async () => (await card(p))?.server, { timeout: 15_000 }).toBe(`Pairing with ${host}`);
  for (const size of [
    { width: 1920, height: 1080 },
    { width: 1080, height: 1920 },
  ]) {
    await p.page.setViewportSize(size);
    const box = await p.page.evaluate(() => {
      const rect = (sel: string) => document.querySelector(`#pair ${sel}`)!.getBoundingClientRect().toJSON() as DOMRect;
      const server = document.querySelector<HTMLElement>('#pair .server')!;
      return { card: rect('.card'), server: rect('.server'), code: rect('.code'), overflows: server.scrollWidth > server.clientWidth };
    });
    expect(box.overflows).toBe(false);
    expect(box.server.width).toBeLessThanOrEqual(box.card.width);
    expect(box.server.height).toBeGreaterThan(box.code.height / 8); // wrapped, not clipped to nothing
    expect(box.card.width).toBeLessThanOrEqual(size.width);
  }
});
