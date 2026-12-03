// Webhook push (#86): an owner adds a push source on the Integrations page and copies its keys, shown once; a Menu
// Board spot binds its rows and plays on a real test screen; a system's signed push reaches that screen within
// seconds, through the nudge socket (the screen's own sync is 5 minutes away), and an unsigned one is refused and shown so.
// The push is signed with the clock of this machine, which the dev API shares: the replay window is 5 minutes.
import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { axe, createOrg, hydrated, shots, signInAs, stageShows, testScreenToPair, tool } from './helpers';

/** This spec's own client address, so its sign-in has its own rate limit and leaves the other specs theirs. */
const ADDRESS = '192.0.2.100';

const sign = (secret: string, timestamp: string, body: string) => createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

/** The keys panel's value for `name`. */
const keyValue = async (dialog: ReturnType<Page['getByRole']>, name: string) =>
  (await dialog.getByText(name, { exact: true }).locator('xpath=following-sibling::div[1]/code').textContent()) ?? '';

test('a push source takes a signed push to a screen in seconds, and refuses an unsigned one', async ({ page, browser }) => {
  // Sign-in, pairing, a publish and the push, each bounded by its own wait.
  test.setTimeout(240_000);
  await signInAs(page, `e2e-push-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Corner Cafe', ADDRESS);

  await page.goto('/integrations');
  await hydrated(page);
  await page.getByRole('button', { name: 'Connect Webhook push' }).click();
  const dialog = page.getByRole('dialog', { name: 'Webhook push' });
  await dialog.getByLabel('Name').fill('Till');
  await dialog.getByLabel(/A list of objects/).check();
  await dialog.getByRole('button', { name: 'Add push source' }).click();
  await expect(dialog.getByText('Copy them now: they are not shown again.')).toBeVisible();
  const token = await keyValue(dialog, 'INGEST_TOKEN');
  const secret = await keyValue(dialog, 'SIGNING_SECRET');
  expect(token).toMatch(/^sfpush_[A-Za-z0-9_-]{43}$/);
  expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
  await expect(dialog.getByText('no push yet')).toBeVisible();
  await dialog.getByText('Example with curl').click();
  await expect(dialog.getByRole('region', { name: 'Example push to Till' })).toContainText('SignForge-Signature: v1=$SIG');
  await axe(page);
  await shots(page, '86-push-source-keys');
  // The open example scrolls inside its box: the dialog keeps its width, at a phone's too.
  const fits = () => dialog.evaluate((d) => d.scrollWidth <= d.clientWidth);
  expect(await fits()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(fits).toBe(true);
  await shots(page, '86-push-source-keys-phone');
  await page.setViewportSize({ width: 1280, height: 720 });
  await dialog.getByRole('button', { name: 'I have saved them' }).click();
  await expect(dialog.getByText('INGEST_TOKEN', { exact: true })).toHaveCount(0);
  // Nothing the tools answer holds them.
  const { dataSources } = await tool(page, 'list_data_sources', {});
  expect(JSON.stringify(dataSources)).not.toContain(secret);
  expect(JSON.stringify(dataSources)).not.toContain(token);
  const sourceId: string = dataSources.find((d: { name: string }) => d.name === 'Till').id;
  await page.keyboard.press('Escape');

  // A Menu Board whose items are the source's rows, the one spot on a paired test screen.
  const { templates } = await tool(page, 'list_templates', { status: 'approved' });
  const menuBoard = templates.find((t: { key: string }) => t.key === 'menu-board' || t.key.endsWith('/menu-board')).versions.at(-1).id;
  const items = { dataSourceId: sourceId, path: 'rows', table: { columns: { name: 'Item', price: 'Price' } } };
  const { spot } = await tool(page, 'save_spot', {
    name: 'Specials',
    kind: 'template',
    templateVersionId: menuBoard,
    // Short: a spot takes new data when it next plays.
    durationMs: 10_000,
    data: { title: 'Specials', items: [{ name: 'Soup of the day', price: '$5' }] },
    bindings: { items },
  });
  const { playlist } = await tool(page, 'save_playlist', { name: 'Counter', transition: { type: 'cut' }, spotIds: [spot.id] });
  await tool(page, 'set_default_playlist', { playlistId: playlist.id });
  const pairing = await testScreenToPair(browser);
  const screen = pairing.screen;
  await tool(page, 'claim_screen', { code: pairing.code, name: 'Counter', timezone: 'UTC', orientation: 'landscape' });
  await tool(page, 'publish', {});
  await expect.poll(() => stageShows(screen, 'Soup of the day'), { timeout: 45_000 }).toBe(true);
  // The screen's socket is up: a nudge reaches it.
  await expect.poll(() => screen.evaluate(() => (window as Window & { __sf?: { socket: boolean } }).__sf?.socket ?? false), { timeout: 30_000 }).toBe(true);

  const push = (body: string, headers: Record<string, string>) =>
    page.request.post(`/v1/ingest/${sourceId}`, { data: body, headers: { 'content-type': 'application/json', ...headers } });
  const body = JSON.stringify([{ Item: 'Pho special', Price: '12.50' }]);
  // Stamped now, so the signature is what it lacks.
  const unsigned = await push(body, { authorization: `Bearer ${token}`, 'signforge-timestamp': String(Math.floor(Date.now() / 1000)) });
  expect(unsigned.status()).toBe(401);
  // Its token matched, so the source shows it refused, and when (#724), with the fix a bad signature needs.
  const desktopAndPhone = async (name: string) => {
    await shots(page, name);
    await page.setViewportSize({ width: 390, height: 844 });
    await shots(page, `${name}-phone`);
    await page.setViewportSize({ width: 1280, height: 720 });
  };
  await page.reload();
  await hydrated(page);
  const banner = page.getByRole('alert').filter({ hasText: 'Till' });
  await expect(banner).toContainText('sent a push whose signature does not match its signing secret');
  await expect(banner).toContainText("someone else has this source's token: make new keys");
  await banner.scrollIntoViewIfNeeded();
  await desktopAndPhone('724-push-refused-banner');
  await page.getByRole('button', { name: 'Manage Webhook push' }).click();
  const refused = page.getByRole('dialog', { name: 'Webhook push' });
  await expect(refused.getByText(/^refused 1×, last /)).toBeVisible();
  await desktopAndPhone('724-push-refused');
  await refused.getByText('Example with curl').click();
  const bounds = refused.getByText("more than 5 minutes behind the server's clock or 30 s ahead of it is refused");
  await bounds.scrollIntoViewIfNeeded();
  await expect(bounds).toBeVisible();
  await desktopAndPhone('724-push-bounds');
  await page.keyboard.press('Escape');
  // The spot editor says why in words too.
  await page.goto(`/spots/${spot.id}`);
  await hydrated(page);
  const why = page.getByText("The first check failed: a push's signature did not match the source's signing secret.", { exact: false });
  await why.scrollIntoViewIfNeeded();
  await expect(why).toBeVisible();
  await desktopAndPhone('724-spot-push-refused');
  await page.goto('/integrations');

  const timestamp = String(Math.floor(Date.now() / 1000));
  const pushed = await push(body, {
    authorization: `Bearer ${token}`,
    'signforge-timestamp': timestamp,
    'signforge-signature': `v1=${sign(secret, timestamp, body)}`,
  });
  expect(pushed.status(), await pushed.text()).toBe(202);
  const started = Date.now();
  // The screen's next sync is 5 minutes away while its socket is up: only the nudge brings the snapshot this soon.
  const held = () => screen.evaluate((id) => (window as Window & { __sf?: { data: Record<string, string> } }).__sf?.data[id] ?? '', sourceId);
  await expect.poll(held, { timeout: 30_000 }).not.toBe('');
  console.info(`push: held by the screen ${((Date.now() - started) / 1000).toFixed(1)} s after the 202`);
  // And the spot shows it at its next play.
  await expect.poll(() => stageShows(screen, 'Pho special'), { timeout: 30_000 }).toBe(true);

  await page.reload();
  await hydrated(page);
  await page.getByRole('button', { name: 'Manage Webhook push' }).click();
  await expect(page.getByRole('dialog', { name: 'Webhook push' }).getByText(/^last push /)).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Webhook push' }).getByText('Used by Specials.')).toBeVisible();
  await axe(page);
  await shots(page, '86-push-source-pushed');
  await screen.context().close();
});
