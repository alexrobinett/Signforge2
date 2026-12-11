// The page a screen's QR code opens, `/pair?code=X#token=Y` (#797): signed out, it asks which SignForge the member's
// organisation is on. This one pairs here through sign-in; another is typed, checked and confirmed, and then gets the
// code with the token in the fragment only. The phone remembers the host, and the page says where a code went.
// The second server is a stub at an https host the browser never reaches: Playwright answers for it.
import { expect, type Page, type Request, test } from '@playwright/test';
import { createOrg, signIn, signInAs } from './helpers';
import { API_PORT } from './servers';

/** This spec's own client addresses: the member's, and the screen's. */
const ADDRESS = '192.0.2.29';
const SCREEN_ADDRESS = '192.0.2.30';

const TOKEN = 'Hb4_tQ8-zW2nR6vK1mX9pL';
const SECOND = 'second.signforge.test';
const NOT_SIGNFORGE = 'nginx.signforge.test';
/** A host that runs past a phone's width, and a name that reads as a host. */
const LONG = 'signage.riverside-school.org.example-long.io';
const HOSTLIKE_NAME = 'Riverside at signage.riverside-school.org';

/** Every request the page makes, with its Referer, to check the token never leaves in one. */
function watchRequests(page: Page) {
  const sent: { url: string; referer: string | undefined; body: string | null }[] = [];
  page.on('request', (r) => sent.push({ url: r.url(), referer: r.headers().referer, body: r.postData() }));
  return sent;
}
const holdingToken = (sent: { url: string; referer: string | undefined }[]) => sent.filter((r) => r.url.includes(TOKEN) || r.referer?.includes(TOKEN));

/** The second SignForge, and a host that is a web server but not SignForge: what each was asked. */
async function stubServers(page: Page) {
  const asked: Request[] = [];
  await page.context().route(`https://${SECOND}/**`, async (route) => {
    asked.push(route.request());
    const url = new URL(route.request().url());
    if (url.pathname === '/v1/device/identity')
      return route.fulfill({ json: { service: 'signforge', name: 'Second Harbour', host: SECOND }, headers: { 'access-control-allow-origin': '*' } });
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Second Harbour</title><h1>Second Harbour screens</h1>' });
  });
  await page.context().route(`https://${LONG}/**`, async (route) => {
    asked.push(route.request());
    return route.fulfill({ json: { service: 'signforge', name: HOSTLIKE_NAME, host: LONG }, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.context().route(`https://${NOT_SIGNFORGE}/**`, async (route) => {
    asked.push(route.request());
    return route.fulfill({ contentType: 'text/html', body: '<html>Welcome to nginx</html>', headers: { 'access-control-allow-origin': '*' } });
  });
  return asked;
}

/** This server's answer about the code, as the token would get it: a dev screen's QR token never leaves the API. */
async function codeIs(page: Page, answer: Record<string, string>) {
  const asked: string[] = [];
  await page.route('**/v1/device/pair/status', (route) => {
    asked.push(route.request().postData() ?? '');
    return route.fulfill({ json: answer });
  });
  return asked;
}

/**
 * Whether this document's policy lets its scripts reach another https server: `/pair`'s alone does, for the identity
 * check. The server is stubbed and answers, so only the policy can stop the request.
 */
function reachOutside(page: Page) {
  return page.evaluate(async (url) => {
    const refused = new Promise<string>((resolve) =>
      document.addEventListener('securitypolicyviolation', (e) => resolve(e.effectiveDirective), { once: true }),
    );
    try {
      await fetch(url);
      return 'reached';
    } catch {
      return refused;
    }
  }, `https://${SECOND}/v1/device/identity`);
}

/** The server's host shown whole (not cut short), and nothing on the card past its edges. */
async function fitsCard(page: Page, host: string) {
  const card = page.getByRole('main');
  const shown = card.locator('dd', { hasText: host });
  await expect(shown).toHaveText(host);
  expect(await shown.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  const edge = (await card.boundingBox())!;
  for (const el of [shown, ...(await card.getByRole('button').all())]) {
    const box = (await el.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(edge.x);
    expect(box.x + box.width).toBeLessThanOrEqual(edge.x + edge.width);
  }
}

async function screenCode(request: import('@playwright/test').APIRequestContext) {
  const start = await request.post(`http://127.0.0.1:${API_PORT}/v1/device/pair/start`, { headers: { 'cf-connecting-ip': SCREEN_ADDRESS } });
  expect(start.status()).toBe(200);
  return ((await start.json()) as { code: string }).code;
}

test('signed out, the QR page asks which SignForge; this one pairs through sign-in with the token, and is remembered', async ({ page, request }) => {
  const email = `e2e-pair-qr-${Date.now()}@example.com`;
  await signInAs(page, email, ADDRESS);
  await createOrg(page, 'Pair QR Harbour', ADDRESS);
  await page.context().clearCookies();
  const code = await screenCode(request);
  const status = await codeIs(page, { status: 'open' });
  await stubServers(page);
  const sent = watchRequests(page);

  await page.goto(`/pair?code=${code}#token=${TOKEN}`);
  // Signed out, and still here: no sign-in in the way of a member of another server.
  await expect(page.getByRole('heading', { name: 'Pair this screen' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Which SignForge is your organisation on?' })).toBeVisible();
  expect(page.url()).not.toContain(TOKEN);
  // Where the code went was asked with the token, in the body.
  expect(status).toEqual([JSON.stringify({ code, token: TOKEN })]);
  expect(await reachOutside(page)).toBe('reached');

  await page.getByRole('button', { name: /^This SignForge/ }).click();
  await expect(page).toHaveURL(new URL(`/sign-in?redirect=${encodeURIComponent(`/screens?code=${code}`)}`, page.url()).href);
  // A new document, under the app's policy: /pair's reach to any https server stays on /pair.
  expect(await reachOutside(page)).toBe('connect-src');
  await signIn(page, email);
  await expect(page).toHaveURL(new RegExp(`/screens\\?code=${code}$`));
  expect(await reachOutside(page)).toBe('connect-src');
  await page.getByLabel('Name it').fill('Harbour door');
  const claim = page.waitForRequest((r) => r.url().endsWith('/api/tools/claim_screen'));
  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  expect((await claim).postDataJSON()).toMatchObject({ code, token: TOKEN });
  await expect(page).toHaveURL(/\/screens\/scr_/);
  expect(holdingToken(sent.filter((r) => !r.url.endsWith('/v1/device/pair/status')))).toEqual([]);

  // The next screen, on this phone: one tap.
  const host = new URL(page.url()).host;
  expect(await page.evaluate(() => localStorage.getItem('sf-pair-server'))).toBe(host);
  const next = await screenCode(request);
  await page.goto(`/pair?code=${next}`);
  await expect(page.getByRole('main').locator('dd')).toHaveText(host);
  await expect(page.getByRole('button', { name: 'Use a different server' })).toBeVisible();
  await page.getByRole('button', { name: 'Pair with this server' }).click();
  await expect(page).toHaveURL(new RegExp(`/screens\\?code=${next}$`));
  expect(await reachOutside(page)).toBe('connect-src');
});

test('another SignForge is checked with nothing about the code, confirmed by its host, and gets the token in the fragment only', async ({ page }) => {
  const asked = await stubServers(page);
  await codeIs(page, { status: 'open' });
  const sent = watchRequests(page);
  await page.goto(`/pair?code=ABC234#token=${TOKEN}`);

  await page.getByRole('button', { name: /^Another SignForge/ }).click();
  const address = page.getByLabel('Your organisation’s SignForge address');
  // Not SignForge: said so, and nothing more is asked of it.
  await address.fill(NOT_SIGNFORGE);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toContainText(`${NOT_SIGNFORGE} didn’t answer as a SignForge server`);
  await address.fill(`http://${SECOND}`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toContainText('SignForge servers use https');

  await address.fill(`${SECOND.toUpperCase()}/`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Pair this screen with this server?' })).toBeVisible();
  await expect(page.getByRole('main').locator('dd')).toHaveText(['“Second Harbour”', SECOND]);
  await expect(page.getByText(`Only continue if ${SECOND} is your organisation’s SignForge.`)).toBeVisible();
  // So far each server was asked its identity, once, with no code, token, cookie or Referer.
  expect(asked.map((r) => r.url())).toEqual([`https://${NOT_SIGNFORGE}/v1/device/identity`, `https://${SECOND}/v1/device/identity`]);
  for (const r of asked) {
    expect(r.method()).toBe('GET');
    const headers = await r.allHeaders();
    expect(headers.referer).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(JSON.stringify(headers)).not.toMatch(/ABC234|Hb4_/);
  }

  await page.getByRole('button', { name: 'Pair with this server' }).click();
  await expect(page.getByRole('heading', { name: 'Second Harbour screens' })).toBeVisible();
  // The address holds the token, in the fragment; the request that opened the page did not.
  expect(page.url()).toBe(`https://${SECOND}/screens?code=ABC234#token=${TOKEN}`);
  const opened = asked.at(-1)!;
  expect(opened.isNavigationRequest()).toBe(true);
  expect(opened.url()).toBe(`https://${SECOND}/screens?code=ABC234`);
  expect(holdingToken(sent)).toEqual([]);
  expect(sent.filter((r) => r.body?.includes(TOKEN) && !r.url.endsWith('/v1/device/pair/status'))).toEqual([]);

  // Back on this server, the tab no longer keeps the token, and the phone remembers the host alone.
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Pair this screen' })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('sf-pair-link'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('sf-pair-server'))).toBe(SECOND);
});

test('a remembered server is one tap: checked again, then sent the code', async ({ page }) => {
  const asked = await stubServers(page);
  await codeIs(page, { status: 'open' });
  await page.goto('/pair?code=ABC234');
  await page.evaluate((host) => localStorage.setItem('sf-pair-server', host), SECOND);
  await page.goto(`/pair?code=DEF567#token=${TOKEN}`);
  await expect(page.getByText('Last time, this phone paired a screen with another SignForge.')).toBeVisible();
  await expect(page.getByRole('main').locator('dd')).toHaveText(SECOND);
  await page.getByRole('button', { name: 'Pair with this server' }).click();
  await expect(page.getByRole('heading', { name: 'Second Harbour screens' })).toBeVisible();
  expect(page.url()).toBe(`https://${SECOND}/screens?code=DEF567#token=${TOKEN}`);
  expect(asked.map((r) => r.url())).toEqual([`https://${SECOND}/v1/device/identity`, `https://${SECOND}/screens?code=DEF567`]);
});

test('at phone width a long host is shown whole, apart from a name that reads as a host, and no button leaves the card', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubServers(page);
  await codeIs(page, { status: 'open' });
  await page.goto('/pair?code=ABC234');
  await page.evaluate((host) => localStorage.setItem('sf-pair-server', host), LONG);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Pair with this server' })).toBeVisible();
  await fitsCard(page, LONG);

  await page.getByRole('button', { name: 'Use a different server' }).click();
  await page.getByRole('button', { name: /^Another SignForge/ }).click();
  await page.getByLabel('Your organisation’s SignForge address').fill(LONG);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Pair this screen with this server?' })).toBeVisible();
  // The name quoted, on its line; the host on its own.
  await expect(page.getByRole('main').locator('dd')).toHaveText([`“${HOSTLIKE_NAME}”`, LONG]);
  await fitsCard(page, LONG);
});

test('"Use a different server" shows both choices again', async ({ page }) => {
  await codeIs(page, { status: 'open' });
  await page.goto('/pair?code=ABC234');
  await page.evaluate((host) => localStorage.setItem('sf-pair-server', host), SECOND);
  await page.reload();
  await page.getByRole('button', { name: 'Use a different server' }).click();
  await expect(page.getByRole('button', { name: /^This SignForge/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Another SignForge/ })).toBeVisible();
});

test('reopened after its code was handed off, the QR page says where it went', async ({ page }) => {
  await codeIs(page, { status: 'handed-off', host: SECOND });
  await page.goto(`/pair?code=ABC234#token=${TOKEN}`);
  await expect(page.getByRole('heading', { name: 'Sent to another SignForge' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('status')).toContainText(`whose device API is at ${SECOND}. A member there may still be finishing pairing it.`);
  await expect(page.getByRole('button', { name: /^Another SignForge/ })).toHaveCount(0);
});

test("with a token that is not the code's, this server says only that the code is not open", async ({ page, request }) => {
  // The real lookup: a dev screen's token never leaves the API, so this one is wrong.
  const code = await screenCode(request);
  await page.goto(`/pair?code=${code}#token=${TOKEN}`);
  await expect(page.getByRole('heading', { name: 'This code is no longer open' })).toBeVisible();
});
