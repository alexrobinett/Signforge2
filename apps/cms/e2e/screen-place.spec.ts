// A screen place (#241): set at pairing with its time zone offered, changed on the screen's page with the offer left
// alone, and a weather spot that starts on "Each screen's place", says who gets what, and goes back to one place.
// The geocoder is the run's stub (global-setup.ts): two Atlantas and Reykjavík.
import { expect, test, type Page } from '@playwright/test';
import { axe, createOrg, hydrated, newSpot, shots, signInAs, tool } from './helpers';
import { API_PORT } from './servers';

/** This spec's own client addresses: the person's, and the screen's that asks to pair. */
const ADDRESS = '192.0.2.249';
const SCREEN_ADDRESS = '192.0.2.250';

test.describe.configure({ mode: 'serial' });

let page: Page;
let screenId: string;

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await signInAs(page, `e2e-place-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Harbourside Weather Co', ADDRESS);
});

test.afterAll(() => page.context().close());

test('a screen paired with a place, its time zone switched only when asked, then moved on its page', async () => {
  const start = await page.request.post(`http://127.0.0.1:${API_PORT}/v1/device/pair/start`, { headers: { 'cf-connecting-ip': SCREEN_ADDRESS } });
  const { code } = (await start.json()) as { code: string };
  await page.goto('/screens');
  await hydrated(page);
  await expect(async () => {
    await page.getByLabel('Character 1 of 6').fill(code);
    await expect(page.getByLabel('Character 6 of 6')).toHaveValue(code.at(-1)!, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.getByLabel('Name it').fill('Front window');
  await page.getByLabel('Time zone').selectOption('Europe/London');
  await page.getByLabel('Place').fill('Reyk');
  await page.getByRole('list', { name: 'Places found' }).getByRole('button', { name: 'Reykjavík, Capital Region, Iceland' }).click();
  // Offered, not done: the zone stays as chosen until the offer is taken.
  await expect(page.getByLabel('Time zone')).toHaveValue('Europe/London');
  await expect(page.getByText("Reykjavík is in Atlantic/Reykjavik; this screen's time zone is Europe/London.")).toBeVisible();
  await axe(page);
  await shots(page, 'screen-place-pairing');
  await page.getByRole('button', { name: 'Use Atlantic/Reykjavik' }).click();
  await expect(page.getByLabel('Time zone')).toHaveValue('Atlantic/Reykjavik');
  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Front window', level: 1 })).toBeVisible();
  await expect(page.getByText('· in Reykjavík')).toBeVisible();
  screenId = new URL(page.url()).pathname.split('/').at(-1) ?? '';

  // Moved on its page: the offer left alone keeps the screen's zone.
  await page.getByRole('button', { name: 'More actions: settings, display hours, revoke' }).click();
  await page.getByRole('menuitem', { name: 'Settings and groups…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog.getByText('Reykjavík', { exact: true })).toBeVisible();
  await dialog.getByLabel('Place').fill('Atl');
  await dialog.getByRole('list', { name: 'Places found' }).getByRole('button', { name: 'Atlanta, Alabama, United States' }).click();
  await expect(dialog.getByRole('button', { name: 'Use America/Chicago' })).toBeVisible();
  await axe(page);
  await shots(page, 'screen-place-settings');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('· in Atlanta')).toBeVisible();
  const { screen } = await tool(page, 'get_screen', { screenId });
  expect(screen).toMatchObject({ timezone: 'Atlantic/Reykjavik', place: { name: 'Atlanta', latitude: 34.17, longitude: -86.06, timezone: 'America/Chicago' } });
});

test("a weather spot starts on each screen's place, says who gets what, and goes back to one place", async () => {
  const spotId = await newSpot(page, 'Weather Now', 'Window weather');
  const form = page.getByRole('form', { name: 'Spot fields' });
  await form.getByLabel('Place').fill('Atl');
  await form.getByRole('list', { name: 'Places found' }).getByRole('button', { name: 'Atlanta, Georgia, United States' }).click();
  const whose = form.getByRole('group', { name: 'Whose weather' });
  await expect(whose.getByRole('radio', { name: /Each screen's place/ })).toBeChecked();
  await expect(whose.getByText("1 screen shows its own place's weather · 0 screens use Atlanta (no place set)")).toBeVisible();
  await expect(page.getByText(/Saved \d/)).toBeVisible();
  const bound = async () => Object.values((await tool(page, 'get_spot', { spotId })).spot.bindings as Record<string, { place?: string }>);
  expect((await bound()).every((b) => b.place === 'screen')).toBe(true);
  await axe(page);
  await shots(page, 'screen-place-spot');

  await whose.getByRole('radio', { name: /Atlanta on every screen/ }).check();
  await expect(whose.getByText(/screens? use Atlanta/)).toBeHidden();
  await expect(async () => expect((await bound()).some((b) => b.place)).toBe(false)).toPass({ timeout: 10_000 });
});
