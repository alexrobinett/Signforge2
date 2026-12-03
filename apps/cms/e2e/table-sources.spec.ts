// A menu board fed by a CSV link (issue #84): read the file, pick its columns, see the stage play
// its rows; the real poller (the dev API's Cron Trigger, run with GET /__scheduled) reads the file
// from the run's file server (global-setup.ts, FEED_STUB_URL), and an edit to the file reaches the
// stage after the next poll. How a screen's sync carries it is apps/api/test/table-sources.test.ts.
import { copyFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { axe, choose, createOrg, d1, disabledOnServer, hydrated, newSpot, orgOf, shots, signInAs, stageShows, tool } from './helpers';
import { API_PORT, FEEDS_DIR } from './servers';

/** This spec's own client address, so its sign-in has its own rate limit. */
const ADDRESS = '192.0.2.34';
const LINK = 'https://menu.example.com/lunch.csv';

/** 24 dishes, twice what the menu board shows; odd rows are mains. */
function writeMenu({ second = 'Dish 2', item = 'Item' } = {}) {
  const rows = Array.from({ length: 24 }, (_, i) => [
    i === 1 ? second : `Dish ${i + 1}`,
    (4 + i / 4).toFixed(2),
    `Plate ${i + 1}`,
    i % 2 ? 'Mains' : 'Starters',
  ]);
  writeFileSync(`${FEEDS_DIR}lunch.csv`, [`${item},Price,Description,Section`, ...rows.map((r) => r.join(','))].join('\r\n'));
}

/**
 * Runs the poller now on this spot's source alone: other specs' sources wait, so their states stay theirs. Its lease is
 * cleared too, as the gap after its last poll would hold it otherwise (#89).
 */
async function pollNow(spotId: string, sourceId: string) {
  await d1(
    `UPDATE data_sources SET next_poll_at = CASE WHEN org_id = ${orgOf(spotId)} AND id = '${sourceId}' THEN 0 ELSE 9007199254740991 END, leased_until = NULL, etag = NULL, last_modified = NULL`,
  );
  const res = await fetch(`http://127.0.0.1:${API_PORT}/__scheduled?cron=${encodeURIComponent('* * * * *')}`);
  expect(res.status).toBe(200);
  // The job runs in the background of that request (waitUntil): wait for its write.
  await expect.poll(async () => (await tool(page, 'get_data_source', { dataSourceId: sourceId })).dataSource.nextPollAt, { timeout: 15_000 }).not.toBeNull();
}

/** In the open spot's Source section: the link form, filled, and read. */
async function readLink(on: Page) {
  const form = on.getByRole('form', { name: 'Spot fields' });
  await form.getByRole('button', { name: 'From a CSV or JSON link' }).click();
  await form.getByLabel('Address').fill(LINK);
  await form.getByRole('button', { name: 'Read the file' }).click();
}

/**
 * Whether menu-board on the stage is between its intro and its outro: every intro animation
 * (`rise-in`, `fade-in`) has finished and no outro (`fade-out`, delayed to the spot's end) has begun,
 * so axe sees the template's own colours rather than a fade half done.
 */
async function stageBetweenFades(on: Page): Promise<boolean> {
  let seen = false;
  // The stage's frames only: the CMS's own page may animate (a spinner) without end.
  for (const frame of on.frames()) {
    if (frame === on.mainFrame()) continue;
    const state = await frame
      .evaluate(() =>
        document.getAnimations().map((a) => ({
          name: a instanceof CSSAnimation ? a.animationName : '',
          done: (a.currentTime ?? 0) >= (a.effect?.getComputedTiming().endTime ?? 0),
          idle: a.effect?.getComputedTiming().progress === null,
        })),
      )
      // A frame that went away while the stage redrew.
      .catch(() => []);
    for (const a of state) {
      seen = true;
      if (a.name === 'fade-out' ? !a.idle : !a.done) return false;
    }
  }
  return seen;
}

/** The stage is playing the spot, past its intro (`stageBetweenFades`): drawn, its status says Preview ready. */
async function stageSettled(on: Page) {
  await expect(on.getByRole('region', { name: 'Live preview' }).getByRole('status')).toHaveText('Preview ready');
  await expect.poll(() => stageBetweenFades(on), { timeout: 15_000 }).toBe(true);
}

test.describe.configure({ mode: 'serial' });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ viewport: { width: 1920, height: 1200 } })).newPage();
  await signInAs(page, `e2e-tables-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Harbour Kitchen', ADDRESS);
});

test.afterAll(() => page.context().close());

test('a menu board fed by a CSV link: read it, map its columns, see its rows; the edited file after the next poll', async () => {
  writeMenu();
  const spotId = await newSpot(page, 'Menu Board', 'Lunch menu');
  const form = page.getByRole('form', { name: 'Spot fields' });
  // Until a file feeds them, the items are typed.
  await expect(form.getByRole('button', { name: 'Add a row' })).toBeVisible();

  await readLink(page);
  const first = form.getByRole('table', { name: 'First rows of the file' });
  await expect(first.getByRole('columnheader')).toHaveText(['Item', 'Price', 'Description', 'Section']);
  await expect(first.getByRole('row')).toHaveCount(6);
  await expect(form.getByRole('status').filter({ hasText: '24 rows, 4 columns.' })).toBeVisible();
  await form.locator('[id="source.table-name"]').fill('Lunch menu file');
  // The stage has drawn the spot's typed (empty) menu, past its intro animation.
  await expect.poll(() => stageShows(page, 'Menu'), { timeout: 15_000 }).toBe(true);
  await stageSettled(page);
  await axe(page);
  await shots(page, '41-spot-source-table-read');
  await form.getByRole('button', { name: 'Use this file' }).click();

  // Bound, with the columns guessed by name: 12 of its 24 rows, on the stage before the first poll.
  await expect(form.getByText('24 rows in the file; screens show 12 items, at most 12.')).toBeVisible();
  await expect(form.getByText('Read just now. Screens get it after the first check, within a minute.')).toBeVisible();
  await expect(form.getByRole('combobox', { name: 'Price' })).toHaveText('Price');
  await expect(form.getByRole('button', { name: 'Add a row' })).toBeHidden();
  await expect.poll(() => stageShows(page, 'Dish 12'), { timeout: 15_000 }).toBe(true);
  expect(await stageShows(page, 'Dish 13')).toBe(false);

  // Mains only, dearest first.
  await choose(form.getByRole('combobox', { name: 'Only rows where' }), 'Section');
  await form.getByLabel('is', { exact: true }).fill('mains');
  await choose(form.getByRole('combobox', { name: 'Order' }), 'By Price');
  await form.getByLabel('Highest or last first').check();
  await expect(form.getByRole('list', { name: 'First items' }).getByRole('listitem')).toHaveText(['Dish 24', 'Dish 22', 'Dish 20']);
  await expect.poll(() => stageShows(page, 'Dish 24'), { timeout: 15_000 }).toBe(true);
  expect(await stageShows(page, 'Dish 23')).toBe(false);
  await expect(page.getByText(/Saved \d/)).toBeVisible({ timeout: 15_000 });
  const { spot } = await tool(page, 'get_spot', { spotId });
  const sourceId: string = spot.bindings.items.dataSourceId;
  expect(spot.bindings.items).toEqual({
    dataSourceId: sourceId,
    path: 'rows',
    table: {
      columns: { name: 'Item', price: 'Price', description: 'Description' },
      filter: { column: 'Section', equals: 'mains' },
      sort: { column: 'Price', descending: true },
      cut: ['name', 'description'],
    },
  });
  await stageSettled(page);
  await axe(page);
  await shots(page, '42-spot-source-table-mapped');

  // The poller reads the file; then the file changes, and the next poll brings the change.
  await pollNow(spotId, sourceId);
  await page.reload();
  await hydrated(page);
  await expect(form.getByText('Checked just now.')).toBeVisible();
  writeMenu({ second: 'Harvest bowl' });
  await pollNow(spotId, sourceId);
  await page.reload();
  await hydrated(page);
  await expect(form.getByRole('list', { name: 'First items' }).getByRole('listitem').last()).toHaveText('Dish 20');
  // Waits for the editor to hydrate, after the page: until then the fields are disabled, as a change there would be lost.
  await choose(form.getByRole('combobox', { name: 'Order' }), 'As in the file');
  await expect(form.getByRole('list', { name: 'First items' }).getByRole('listitem').first()).toHaveText('Harvest bowl');
  await expect.poll(() => stageShows(page, 'Harvest bowl'), { timeout: 15_000 }).toBe(true);
  // Saved before the next reload: the file's order again.
  await expect.poll(async () => (await tool(page, 'get_spot', { spotId })).spot.bindings.items.table.sort ?? null, { timeout: 15_000 }).toBeNull();

  // A column renamed in the file: the editor says so, and the stage shows the typed items.
  writeMenu({ item: 'Dish' });
  await pollNow(spotId, sourceId);
  await page.reload();
  await hydrated(page);
  await expect(form.getByText('No items: the table has no column "Item"')).toBeVisible();
  await expect(form.getByRole('combobox', { name: 'Name' })).toHaveText('Item (not in the file)');
  await choose(form.getByRole('combobox', { name: 'Name' }), 'Dish');
  await expect(form.getByRole('list', { name: 'First items' }).getByRole('listitem').first()).toHaveText('Dish 2');

  // Typed again: the link the person added stays, for this spot or another to use.
  await form.getByRole('button', { name: 'Type the items instead' }).click();
  await expect(form.getByRole('button', { name: 'Add a row' })).toBeVisible();
  await expect(page.getByText(/Saved \d/)).toBeVisible({ timeout: 15_000 });
  expect((await tool(page, 'get_spot', { spotId })).spot.bindings).toBeNull();
  expect((await tool(page, 'list_data_sources', {})).dataSources.map((d: { id: string }) => d.id)).toContain(sourceId);
  await expect(form.getByRole('combobox', { name: 'Table' })).toBeVisible();
});

test("the editor's fields and Publish are disabled in the server's HTML: a choice made before its code has hydrated would be lost", async () => {
  // The spot editor is a route chunk that hydrates after the page (body[data-hydrated]); a select changed in
  // between was set back by React to its value, and the choice dropped (CI run 44652707436).
  const spotId = await newSpot(page, 'Menu Board', 'Server menu');
  // The header's Publish and the ⋯ that holds Delete (#127, #242, #378) too: a click there before the editor hydrates would go nowhere.
  const names = ['Duration', 'Publish', 'More actions: delete'];
  expect(await disabledOnServer(page, `/spots/${spotId}`, names)).toEqual(Object.fromEntries(names.map((n) => [n, [true]])));
  // Loaded from the server, they are enabled once the editor has hydrated.
  await page.reload();
  await hydrated(page);
  await expect(page.getByRole('form', { name: 'Spot fields' }).getByLabel('Name', { exact: true }).first()).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled();
});

test('the table source on a phone: no sideways scroll, light and dark', async () => {
  writeMenu();
  const spotId = await newSpot(page, 'Menu Board', 'Phone menu');
  const { dataSources } = await tool(page, 'list_data_sources', {});
  const form = page.getByRole('form', { name: 'Spot fields' });
  await choose(form.getByRole('combobox', { name: 'Table' }), 'Lunch menu file');
  await form.getByRole('button', { name: 'Use this table' }).click();
  await expect(form.getByRole('combobox', { name: 'Price' })).toHaveText('Price');
  await page.setViewportSize({ width: 412, height: 915 });
  await form.getByRole('combobox', { name: 'Only rows where' }).scrollIntoViewIfNeeded();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await axe(page);
  await shots(page, '43-spot-source-table-phone');
  await form.getByRole('button', { name: 'Change source' }).click();
  await readLink(page);
  await expect(form.getByRole('table', { name: 'First rows of the file' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await axe(page);
  await shots(page, '44-spot-source-table-read-phone');
  await page.setViewportSize({ width: 1920, height: 1200 });
  expect(spotId).toBeTruthy();
  expect(dataSources).toHaveLength(1);
});

test("a Google Sheet's link: one published reads its tab; one not published says how to publish it and what that exposes (#85)", async () => {
  // A real answer to a published tab's CSV link, recorded 2026-12-02. The file server answers every host by the URL's last segment:
  // a published tab's CSV is `/pub?gid=…&output=csv`, and nothing answers a sheet's own `/export`, as Google refuses one not shared.
  copyFileSync(fileURLToPath(new URL('../../../packages/feeds/test/fixtures/google-sheet-published.csv', import.meta.url)), `${FEEDS_DIR}pub`);
  const spotId = await newSpot(page, 'Menu Board', 'Sheet menu');
  const form = page.getByRole('form', { name: 'Spot fields' });
  await form.getByRole('button', { name: 'From a CSV or JSON link' }).click();
  await form.getByLabel('Address').fill('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0');
  await form.getByRole('button', { name: 'Read the file' }).click();
  await expect(
    form.getByText(
      /^Could not read the table: Google will not share the sheet without a sign-in\. In Google Sheets choose File > Share > Publish to web, .*Anyone with that link can then read the tab, and it follows the sheet's changes until you stop publishing it/,
    ),
  ).toBeVisible();
  await axe(page);
  await shots(page, '45-spot-source-sheet-not-published');

  await form
    .getByLabel('Address')
    .fill(
      'https://docs.google.com/spreadsheets/d/e/2PACX-1vRKr_1kDne212LSVpRLgMAvQQtqItsktEXn-dgBDvCnjXCcoK_Uv4uHlIoZQ-5H_Wl9g-YBKO8cAhTO/pubhtml?gid=1310204758&single=true',
    );
  await form.getByRole('button', { name: 'Read the file' }).click();
  const first = form.getByRole('table', { name: 'First rows of the file' });
  await expect(first.getByRole('columnheader')).toHaveText(['First name', 'State', 'Join date']);
  await expect(form.getByRole('status').filter({ hasText: '7 rows, 3 columns.' })).toBeVisible();
  await axe(page);
  await shots(page, '46-spot-source-sheet-read');
  await form.getByRole('button', { name: 'Use this file' }).click();
  await choose(form.getByRole('combobox', { name: 'Name' }), 'First name');
  await choose(form.getByRole('combobox', { name: 'Price' }), 'State');
  await expect(form.getByRole('list', { name: 'First items' }).getByRole('listitem')).toHaveText(['Ann', 'Bob', 'Ardo']);
  await expect.poll(() => stageShows(page, 'Ardo'), { timeout: 15_000 }).toBe(true);
  await expect(page.getByText(/Saved \d/)).toBeVisible({ timeout: 15_000 });
  const sourceId: string = (await tool(page, 'get_spot', { spotId })).spot.bindings.items.dataSourceId;
  // Named for what it is, not docs.google.com; polled from the tab's CSV like any CSV link.
  expect((await tool(page, 'get_data_source', { dataSourceId: sourceId })).dataSource).toMatchObject({ name: 'Google Sheet', format: 'csv' });
  await pollNow(spotId, sourceId);
  await page.reload();
  await hydrated(page);
  await expect(form.getByText('Checked just now.')).toBeVisible();
  await stageSettled(page);
  await shots(page, '47-spot-source-sheet-mapped');

  // At a phone's width, the help and the refusal wrap: no sideways scroll.
  await page.setViewportSize({ width: 390, height: 844 });
  await form.getByRole('button', { name: 'Change source' }).click();
  await form.getByRole('button', { name: 'From a CSV or JSON link' }).click();
  await form.getByLabel('Address').fill('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0');
  await form.getByRole('button', { name: 'Read the file' }).click();
  await expect(form.getByText(/^Could not read the table: Google will not share the sheet/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await axe(page);
  await shots(page, '48-spot-source-sheet-not-published-phone');
  await page.setViewportSize({ width: 1920, height: 1200 });
});
