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
  const sent = watchRequests(page);

  await page.goto(`/pair?code=${code}#token=${TOKEN}`);
  // Signed out, and still here: no sign-in in the way of a member of another server.
  await expect(page.getByRole('heading', { name: 'Pair this screen' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Which SignForge is your organisation on?' })).toBeVisible();
  expect(page.url()).not.toContain(TOKEN);
  // Where the code went was asked with the token, in the body.
  expect(status).toEqual([JSON.stringify({ code, token: TOKEN })]);

  await page.getByRole('button', { name: /^This SignForge/ }).click();
  await expect(page).toHaveURL(new URL(`/sign-in?redirect=${encodeURIComponent(`/screens?code=${code}`)}`, page.url()).href);
  await signIn(page, email);
  await expect(page).toHaveURL(new RegExp(`/screens\\?code=${code}$`));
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
  await expect(page.getByRole('button', { name: `Pair with ${host}` })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Use a different server' })).toBeVisible();
  await page.getByRole('button', { name: `Pair with ${host}` }).click();
  await expect(page).toHaveURL(new RegExp(`/screens\\?code=${next}$`));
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
  await expect(page.getByRole('heading', { name: `Pair this screen with Second Harbour at ${SECOND}?` })).toBeVisible();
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

  await page.getByRole('button', { name: `Pair with ${SECOND}` }).click();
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
  await page.getByRole('button', { name: `Pair with ${SECOND}` }).click();
  await expect(page.getByRole('heading', { name: 'Second Harbour screens' })).toBeVisible();
  expect(page.url()).toBe(`https://${SECOND}/screens?code=DEF567#token=${TOKEN}`);
  expect(asked.map((r) => r.url())).toEqual([`https://${SECOND}/v1/device/identity`, `https://${SECOND}/screens?code=DEF567`]);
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
  await expect(page.getByRole('heading', { name: `Sent to ${SECOND}` })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Another SignForge/ })).toHaveCount(0);
});

test("with a token that is not the code's, this server says only that the code is not open", async ({ page, request }) => {
  // The real lookup: a dev screen's token never leaves the API, so this one is wrong.
  const code = await screenCode(request);
  await page.goto(`/pair?code=${code}#token=${TOKEN}`);
  await expect(page.getByRole('heading', { name: 'This code is no longer open' })).toBeVisible();
});
