// The link in a screen's QR code, `/screens?code=X#token=Y`, opened signed out (#797, finding 13): the token leaves the
// address as the page loads, only the code goes through sign-in in the URL, and the claim made after it sends the token.
import { expect, test } from '@playwright/test';
import { createOrg, signIn, signInAs } from './helpers';
import { API_PORT } from './servers';

/** This spec's own client addresses: the member's, and the screen's. */
const ADDRESS = '192.0.2.26';
const SCREEN_ADDRESS = '192.0.2.27';

const TOKEN = 'Pq7_xR2-kL9mN4vB8cD1eF';

test("a QR code's link pairs through sign-in, and its token never reaches a URL's query", async ({ page, request }) => {
  const email = `e2e-pair-link-${Date.now()}@example.com`;
  // A member of an org, signed out.
  await signInAs(page, email, ADDRESS);
  await createOrg(page, 'Pair Link Gallery', ADDRESS);
  await page.context().clearCookies();

  // A screen asking to pair. Locally there is no default pairing server, so the code is this server's own and the
  // token goes unused; what matters here is where it goes.
  const start = await request.post(`http://127.0.0.1:${API_PORT}/v1/device/pair/start`, { headers: { 'cf-connecting-ip': SCREEN_ADDRESS } });
  expect(start.status()).toBe(200);
  const { code } = (await start.json()) as { code: string };

  const sent: { url: string; referer: string | undefined }[] = [];
  page.on('request', (r) => sent.push({ url: r.url(), referer: r.headers().referer }));
  const addresses: string[] = [];
  page.on('framenavigated', (f) => f === page.mainFrame() && addresses.push(f.url()));

  await page.goto(`/screens?code=${code}#token=${TOKEN}`);
  // Sign-in comes back to the code, and nothing else.
  await expect(page).toHaveURL(new URL(`/sign-in?redirect=${encodeURIComponent(`/screens?code=${code}`)}`, page.url()).href);
  expect(page.url()).not.toContain(TOKEN);

  await signIn(page, email);
  await expect(page).toHaveURL(new RegExp(`/screens\\?code=${code}$`));

  // The pairing form, with the code typed.
  await expect(page.getByLabel('Character 1 of 6')).toHaveValue(code[0]!);
  await expect(page.getByLabel('Character 6 of 6')).toHaveValue(code.at(-1)!);
  await page.getByLabel('Name it').fill('Gallery');
  const claim = page.waitForRequest((r) => r.url().endsWith('/api/tools/claim_screen'));
  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  expect((await claim).postDataJSON()).toMatchObject({ code, name: 'Gallery', token: TOKEN });
  await expect(page).toHaveURL(/\/screens\/scr_/);

  // The address held the token only as the redirect carried the fragment over, before the head script ran; no query,
  // request or Referer ever did.
  expect(addresses.filter((a) => new URL(a).search.includes(TOKEN))).toEqual([]);
  expect(page.url()).not.toContain(TOKEN);
  expect(sent.filter((r) => r.url.includes(TOKEN) || r.referer?.includes(TOKEN))).toEqual([]);
  // Spent: the tab no longer keeps it.
  expect(await page.evaluate(() => sessionStorage.getItem('sf-pair-link'))).toBeNull();
});

/** Codes the router once read as JSON numbers, and wrote back as another code (`234E56`) or quoted (`234567`). */
const NUMBER_SHAPED = ['234E56', '234567'];
const NUMBER_ADDRESS = '192.0.2.28';

test('a number-shaped code goes through sign-in and into the claim exactly as the link has it', async ({ page }) => {
  const email = `e2e-pair-link-number-${Date.now()}@example.com`;
  await signInAs(page, email, NUMBER_ADDRESS);
  await createOrg(page, 'Pair Link Numbers', NUMBER_ADDRESS);
  for (const code of NUMBER_SHAPED) {
    await page.context().clearCookies();
    await page.goto(`/screens?code=${code}#token=${TOKEN}`);
    await expect(page).toHaveURL(new URL(`/sign-in?redirect=${encodeURIComponent(`/screens?code=${code}`)}`, page.url()).href);
    expect(await page.evaluate(() => sessionStorage.getItem('sf-pair-link'))).toContain(code);

    await signIn(page, email);
    await expect(page).toHaveURL(new RegExp(`/screens\\?code=${code}$`));
    await expect(page.getByLabel('Character 1 of 6')).toHaveValue(code[0]!);
    await expect(page.getByLabel('Character 4 of 6')).toHaveValue(code[3]!);
    await expect(page.getByLabel('Character 6 of 6')).toHaveValue(code.at(-1)!);
    await page.getByLabel('Name it').fill('Numbers');
    // No screen showed this code, so the server has none open: what matters is what the claim names.
    const claim = page.waitForRequest((r) => r.url().endsWith('/api/tools/claim_screen'));
    await page.getByRole('button', { name: 'Pair', exact: true }).click();
    expect((await claim).postDataJSON()).toMatchObject({ code, token: TOKEN });
  }
});
