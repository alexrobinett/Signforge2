import { expect, type APIRequestContext, type Page, test } from '@playwright/test';
import { axe, createOrg, hydrated, shots, signInAs, tool } from './helpers';
import { API_PORT } from './servers';

// A select is a menu in the page with a fine pointer and the native select on touch, drawn both and shown by CSS (#675).

/** This spec's own client addresses, so its sign-ins and pairing have their own rate limits. */
const ADDRESS = '192.0.2.251';
const SCREEN_ADDRESS = '192.0.2.252';

/** Signed in to an org of one screen, on Screens, whose toolbar's Status is a select with its label inside. */
async function screensOfOne(page: Page, request: APIRequestContext, org: string) {
  await signInAs(page, `e2e-selects-${org.split(' ').at(-1)!.toLowerCase()}-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, org, ADDRESS);
  const start = await request.post(`http://127.0.0.1:${API_PORT}/v1/device/pair/start`, { headers: { 'cf-connecting-ip': SCREEN_ADDRESS } });
  const { code } = (await start.json()) as { code: string };
  await tool(page, 'claim_screen', { code, name: 'Lobby', timezone: 'UTC', orientation: 'landscape' });
  await page.goto('/screens');
  await hydrated(page);
}

/**
 * Each rendering takes its name from the same source: Audit's Who from a `<Label htmlFor>`, a member's role from its
 * `aria-label`. Each is one control by that name, the one shown, and a click on the visible label focuses it.
 */
async function namedOnce(page: Page, org: string, address: string, shown: 'BUTTON' | 'SELECT') {
  await signInAs(page, `e2e-selects-named-${shown.toLowerCase()}-${Date.now()}@example.com`, address);
  await createOrg(page, org, address);
  await page.goto('/audit');
  await hydrated(page);
  const who = page.getByRole('combobox', { name: 'Who', exact: true });
  await expect(who).toHaveCount(1);
  await expect(who).toHaveJSProperty('tagName', shown);
  await page.locator('label', { hasText: /^Who$/ }).click();
  await expect(who).toBeFocused();

  await page.goto('/settings/members');
  await hydrated(page);
  const role = page.getByRole('combobox', { name: /^Role for / });
  await expect(role).toHaveCount(1);
  await expect(role).toHaveJSProperty('tagName', shown);
}

test.describe('with a fine pointer at 1440 px', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a select opens its menu below the control, chooses by keyboard, and its native select takes no focus', async ({ page, request }) => {
    await screensOfOne(page, request, 'Harbourside Selects Desk');
    const status = page.getByRole('combobox', { name: 'Status' });
    await expect(status).toHaveJSProperty('tagName', 'BUTTON');
    await expect(page.locator('select:visible')).toHaveCount(0);

    // The native select sits after the trigger in the page, and Tab passes it by, both ways.
    await status.focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('SELECT');
    await page.keyboard.press('Shift+Tab');
    await expect(status).toBeFocused();

    // Below the control, its left edge on the control's, so the label inside stays in sight. Measured first: an open
    // menu hides the rest of the page from the accessibility tree, as a modal does.
    const control = await status.boundingBox();
    await status.click();
    const menu = page.getByRole('listbox');
    await expect(menu).toBeVisible();
    await menu.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    const open = await menu.boundingBox();
    expect(open!.y).toBeGreaterThanOrEqual(control!.y + control!.height);
    expect(Math.abs(open!.x - control!.x)).toBeLessThan(1);
    await shots(page, '675-select-open');

    // Escape closes it, focus back on the control; by keys, End then Enter chooses the last.
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(status).toBeFocused();
    // Checked closed: open, Radix's menu hides the page behind it from assistive tech, which axe reads as hidden focus.
    await axe(page);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option', { name: 'Any' })).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByRole('option', { name: 'Retired' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/status=retired/);
    await expect(status).toHaveText(/Retired$/);
    await expect(status).toBeFocused();

    // A letter typed in the open menu goes to the option it starts. One letter: Radix's buffer of letters, which a
    // 1 s timer empties, starts empty, so no clock decides what it matches.
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option', { name: 'Retired' })).toBeFocused();
    await page.keyboard.press('n');
    await expect(page.getByRole('option', { name: 'Needs you' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/status=needs_you/);
    await expect(status).toHaveText(/Needs you$/);
  });

  test('a select named by a label or aria-label is the menu by that name, and the label focuses it', async ({ page }) => {
    await namedOnce(page, 'Harbourside Named Desk', '192.0.2.253', 'BUTTON');
  });
});

test.describe('with touch at 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a select named by a label or aria-label is the native one by that name, and the label focuses it', async ({ page }) => {
    await namedOnce(page, 'Harbourside Named Phone', '192.0.2.254', 'SELECT');
  });

  test('the native select is the one shown, and choosing on it makes the same change', async ({ page, request }) => {
    await screensOfOne(page, request, 'Harbourside Selects Phone');
    // At a phone's width the toolbar's controls are behind Filters.
    await page.getByRole('button', { name: 'Filters' }).click();
    const status = page.getByRole('combobox', { name: 'Status' });
    await expect(status).toHaveJSProperty('tagName', 'SELECT');
    await expect(page.locator('[data-slot="select-trigger"]:visible')).toHaveCount(0);
    await shots(page, '675-select-closed-phone');
    await status.selectOption({ label: 'Retired' });
    await expect(page).toHaveURL(/status=retired/);
    await expect(status).toHaveValue('retired');
  });
});
