// Version moves (#451): the Spots list badges a spot whose template has a newer approved version and moves every
// spot on one version that fits, listing the one that does not with the field it needs; its editor's banner picks
// the version, says what the move drops and asks for before anything is saved, and Use version saves it. The card
// fixture's 2.0.0 drops its note and shortens its headline (e2e/fixtures/version-card-2). Cancel asks before it
// discards edits made during a move, and Change version… in ⋯ moves a spot on the newest version back to an older one (#667).
import { expect, test, type Page } from '@playwright/test';
import { axe, choose, createOrg, hydrated, shots, signInAs, tool } from './helpers';

/** This spec's own client address, so its sign-in has its own rate limit and leaves the other specs theirs. */
const ADDRESS = '192.0.2.101';

test.describe.configure({ mode: 'serial' });

let page: Page;
let v1: string;
let v2: string;
const ids: Record<string, string> = {};

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  await signInAs(page, `e2e-version-move-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Harbor Cafe', ADDRESS);
  const { templates } = await tool(page, 'list_templates', { status: 'approved' });
  const card = templates.find((t: { name: string }) => t.name === 'Version card (test)');
  v1 = card.versions.find((v: { version: string }) => v.version === '1.0.0').id;
  v2 = card.versions.find((v: { version: string }) => v.version === '2.0.0').id;
  for (const [name, headline] of [
    ['Breakfast', 'Eggs'],
    ['Lunch', 'Soup and a sandwich'],
    ['Dinner', 'Pasta'],
  ] as const)
    ids[name] = (await tool(page, 'save_spot', { name, kind: 'template', templateVersionId: v1, data: { headline, note: `${name} note` } })).spot.id;
});

test.afterAll(() => page.context().close());

const spot = async (name: string) => (await tool(page, 'get_spot', { spotId: ids[name] })).spot;

test('the Spots list badges each spot with an update, and moves those that fit, listing the one that needs a field', async () => {
  await page.goto('/spots');
  await hydrated(page);
  const list = page.getByRole('main').getByRole('list').last();
  await expect(list.getByRole('link').filter({ hasText: 'Update available' })).toHaveCount(3);
  const updates = page.getByRole('region', { name: 'Template updates' });
  const move = updates.getByRole('button', { name: 'Use version 2.0.0 for the 3 spots on 1.0.0' });
  await expect(move).toBeVisible();
  await axe(page);
  await shots(page, '451-spots-update-available');

  await move.click();
  const result = updates.getByRole('status');
  await expect(result).toContainText('2 spots move to 2.0.0 in the draft');
  await expect(result).toContainText('1 could not move');
  await expect(result.getByRole('listitem')).toHaveText('Lunch needs Headline');
  expect((await spot('Breakfast')).templateVersionId).toBe(v2);
  expect((await spot('Dinner')).templateVersionId).toBe(v2);
  expect(await spot('Lunch')).toMatchObject({ templateVersionId: v1, data: { headline: 'Soup and a sandwich' } });
  // Only Lunch is left with an update.
  await expect(list.getByRole('link').filter({ hasText: 'Update available' })).toHaveCount(1);
  await axe(page);
  await shots(page, '451-spots-bulk-move');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // The row's words keep the row's width, the button below them, not a word a line beside it.
  const words = updates.getByText(/is available for the/);
  const [text, row] = await Promise.all([words.boundingBox(), words.locator('xpath=..').boundingBox()]);
  expect(text?.width).toBeGreaterThan((row?.width ?? 0) * 0.9);
  expect((await updates.getByRole('button', { name: /^Use version 2\.0\.0 for/ }).boundingBox())?.y).toBeGreaterThan((text?.y ?? 0) + (text?.height ?? 0) - 1);
  await shots(page, '451-spots-bulk-move-phone');
  await page.setViewportSize({ width: 1280, height: 720 });

  await result.getByRole('link', { name: 'Lunch' }).click();
  await expect(page.getByRole('heading', { name: 'Lunch', level: 1 })).toBeVisible();
});

test('the editor’s banner picks a version, says what the move drops and asks for before saving, and Use version saves it', async () => {
  await page.goto(`/spots/${ids.Lunch}`);
  await hydrated(page);
  const banner = page.getByRole('region', { name: 'Version 2.0.0 of Version card (test) is available' });
  await expect(banner).toContainText('This spot is on 1.0.0');
  const picker = banner.getByRole('combobox', { name: 'Version' });
  await picker.click();
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['2.0.0 · new major', '1.0.0 (this spot’s)']);
  await page.keyboard.press('Escape');

  await choose(picker, '2.0.0 · new major');
  const notice = banner.getByRole('status');
  await expect(notice).toContainText('Note is not in 2.0.0: its value goes.');
  await expect(notice).toContainText('2.0.0 still needs Headline');
  const use = banner.getByRole('button', { name: 'Use version 2.0.0' });
  await expect(use).toBeDisabled();
  // The form is 2.0.0's: its badge, no note.
  await expect(page.getByRole('textbox', { name: 'Badge' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Note' })).toHaveCount(0);
  // The stage shows no frame of 1.0.0 while 2.0.0 cannot be drawn: it says why.
  await expect(page.getByRole('region', { name: 'Live preview' }).getByRole('status')).toContainText('Not shown yet. Headline');
  await axe(page);
  await shots(page, '451-editor-version-move');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shots(page, '451-editor-version-move-phone');
  await page.setViewportSize({ width: 1280, height: 720 });
  // Nothing is saved while it is being chosen.
  expect((await spot('Lunch')).templateVersionId).toBe(v1);

  await page.getByRole('textbox', { name: 'Headline' }).fill('Soup');
  await expect(notice).not.toContainText('still needs');
  await use.click();
  await expect(banner).toBeHidden();
  await expect.poll(async () => (await spot('Lunch')).templateVersionId).toBe(v2);
  expect((await spot('Lunch')).data).toEqual({ headline: 'Soup', badge: '' });
});

test('Cancel puts the form back on the spot’s version and saves nothing', async () => {
  const before = await tool(page, 'save_spot', { name: 'Supper', kind: 'template', templateVersionId: v1, data: { headline: 'Stew', note: 'Late' } });
  await page.goto(`/spots/${before.spot.id}`);
  await hydrated(page);
  const banner = page.getByRole('region', { name: /is available$/ });
  await choose(banner.getByRole('combobox', { name: 'Version' }), '2.0.0 · new major');
  await expect(page.getByRole('textbox', { name: 'Note' })).toHaveCount(0);
  await banner.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('textbox', { name: 'Note' })).toHaveValue('Late');
  expect((await tool(page, 'get_spot', { spotId: before.spot.id })).spot).toMatchObject({ templateVersionId: v1, version: before.spot.version });
});

test('Cancel asks before it discards edits made during the move: Keep editing keeps them (#667)', async () => {
  const before = await tool(page, 'save_spot', { name: 'Brunch', kind: 'template', templateVersionId: v1, data: { headline: 'Waffles', note: 'Sundays' } });
  await page.goto(`/spots/${before.spot.id}`);
  await hydrated(page);
  const banner = page.getByRole('region', { name: /is available$/ });
  await choose(banner.getByRole('combobox', { name: 'Version' }), '2.0.0 · new major');
  await page.getByRole('textbox', { name: 'Headline' }).fill('Toast');
  await banner.getByRole('button', { name: 'Cancel' }).click();
  const question = page.getByRole('alertdialog', { name: 'Discard your edits?' });
  await expect(question).toContainText('the draft stays as it was, on 1.0.0');
  await axe(page);
  await shots(page, '667-editor-cancel-question');
  await page.setViewportSize({ width: 390, height: 844 });
  await shots(page, '667-editor-cancel-question-phone');
  await page.setViewportSize({ width: 1280, height: 720 });

  await question.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.getByRole('textbox', { name: 'Headline' })).toHaveValue('Toast');
  await banner.getByRole('button', { name: 'Cancel' }).click();
  await question.getByRole('button', { name: 'Discard edits' }).click();
  await expect(question).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Headline' })).toHaveValue('Waffles');
  await expect(banner.getByRole('combobox', { name: 'Version' })).toBeFocused();
  expect((await tool(page, 'get_spot', { spotId: before.spot.id })).spot).toMatchObject({ templateVersionId: v1, version: before.spot.version });
});

test('a spot on the newest version shows no banner, and Change version… in ⋯ moves it back to an older approved one (#667)', async () => {
  await page.goto(`/spots/${ids.Breakfast}`);
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'Breakfast', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: /Version card \(test\)/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions: change version, delete' }).click();
  await page.getByRole('menuitem', { name: 'Change version…' }).click();
  const banner = page.getByRole('region', { name: 'Another version of Version card (test)' });
  const picker = banner.getByRole('combobox', { name: 'Version' });
  await expect(picker).toBeFocused();
  await picker.press('Enter');
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['2.0.0 (this spot’s)', '1.0.0']);
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await axe(page);
  await shots(page, '667-editor-change-version');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shots(page, '667-editor-change-version-phone');
  await page.setViewportSize({ width: 1280, height: 720 });
  // Cancel before a version is picked closes it.
  await banner.getByRole('button', { name: 'Cancel' }).click();
  await expect(banner).toHaveCount(0);

  await page.getByRole('button', { name: 'More actions: change version, delete' }).click();
  await page.getByRole('menuitem', { name: 'Change version…' }).click();
  await choose(picker, '1.0.0');
  await banner.getByRole('button', { name: 'Use version 1.0.0' }).click();
  await expect.poll(async () => (await spot('Breakfast')).templateVersionId).toBe(v1);
});
