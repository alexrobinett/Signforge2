// Square (#89) in the CMS: an owner adds a connected seller's location as a source from the Integrations page, a
// Menu Board's items are bound to its bakery, and a real test screen draws the item Square has sold out with its mark.
// Square is offered here (e2e/global-setup.ts) but never reached: the seller's connection is put in the run's D1, the
// locations Square would list are answered in the browser, and the snapshot a poll would store is put in D1 too.
// The API's tests run the connector itself against a fake Square (apps/api/test/square.test.ts).
import { expect, test } from '@playwright/test';
import { axe, createOrg, d1, hydrated, shots, signInAs, stageShows, testScreenToPair, tool } from './helpers';

/** This spec's own client address, so its sign-in has its own rate limit and leaves the other specs theirs. */
const ADDRESS = '192.0.2.89';

/** What a poll of the location stores (`squareMenu` in @signforge/feeds). */
const MENU = {
  columns: ['Name', 'Item', 'Variation', 'Description', 'Category', 'Price', 'Sold out', 'Variation id'],
  rows: [
    ['Latte', 'Latte', 'Regular', 'Double shot', 'Coffee', '$4.50', 'no', 'LATTE-R'],
    ['Croissant', 'Croissant', 'Regular', 'Butter, laminated daily', 'Bakery', '$3.25', 'yes', 'CROISSANT-R'],
    ['Scone', 'Scone', 'Regular', 'Cream and jam', 'Bakery', '$3.50', 'no', 'SCONE-R'],
  ],
  prices: { 'LATTE-R': '$4.50', 'CROISSANT-R': '$3.25', 'SCONE-R': '$3.50' },
};

test('a Square location feeds a Menu Board, and a screen marks what Square has sold out', async ({ page, browser }) => {
  // Sign-in, pairing and a publish, each bounded by its own wait.
  test.setTimeout(240_000);
  await signInAs(page, `e2e-square-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Square Bakery', ADDRESS);
  const orgId: string = (await (await page.request.get('/api/session')).json()).organization.id;
  const at = Date.now();
  const connection = `con_e2e_sq_${at}`;
  await d1(
    'INSERT INTO connections (id, org_id, provider, nickname, account, scopes_json, status, created_by, external_id, created_at, updated_at) ' +
      `VALUES ('${connection}', '${orgId}', 'square', 'Square 1', 'Corner Café', '[]', 'active', 'e2e', 'MERCHANT1', ${at}, ${at})`,
  );
  await page.route('**/api/tools/find_connection_resources', (route) =>
    route.fulfill({
      json: {
        resources: [
          { id: 'L1MAIN', name: 'Main St', kind: 'Location' },
          { id: 'L2UPTOWN', name: 'Uptown', kind: 'Location' },
        ],
      },
    }),
  );

  await page.goto('/integrations');
  await hydrated(page);
  const accounts = page.getByRole('region', { name: 'Connected accounts' });
  await expect(accounts.getByText('Square · Square 1 · Corner Café')).toBeVisible();
  await accounts.getByRole('button', { name: 'Add a location from Square 1' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a location from Square 1' });
  await expect(dialog.getByRole('button', { name: 'Uptown' })).toBeVisible();
  await axe(page);
  await shots(page, '89-square-locations');
  await page.setViewportSize({ width: 390, height: 844 });
  await shots(page, '89-square-locations-phone');
  await page.setViewportSize({ width: 1280, height: 720 });
  await dialog.getByRole('button', { name: 'Main St' }).click();
  await expect(dialog).toBeHidden();
  const { dataSources } = await tool(page, 'list_data_sources', {});
  const source = dataSources.find((d: { name: string }) => d.name === 'Main St');
  expect(source).toMatchObject({ format: 'json-table', connectionId: connection });
  await d1(
    'INSERT INTO data_snapshots (org_id, data_source_id, version, fetched_at, checked_at, data_json) ' +
      `VALUES ('${orgId}', '${source.id}', 'e2e', ${at}, ${at}, '${JSON.stringify(MENU)}')`,
  );

  // A Menu Board of the location's bakery, its sold-out items marked, the one spot on a paired test screen.
  const { templates } = await tool(page, 'list_templates', { status: 'approved' });
  const menuBoard = templates.find((t: { key: string }) => t.key === 'menu-board' || t.key.endsWith('/menu-board')).versions.at(-1).id;
  const table = {
    columns: { name: 'Name', description: 'Description', price: 'Price', soldOut: 'Sold out' },
    filter: { column: 'Category', equals: 'Bakery' },
  };
  const { spot } = await tool(page, 'save_spot', {
    name: 'Bakery',
    kind: 'template',
    templateVersionId: menuBoard,
    data: { title: 'Bakery', soldOut: 'mark', items: [{ name: 'Ask at the counter', price: '-' }] },
    bindings: { items: { dataSourceId: source.id, path: 'rows', table } },
  });
  const { playlist } = await tool(page, 'save_playlist', { name: 'Counter', transition: { type: 'cut' }, spotIds: [spot.id] });
  await tool(page, 'set_default_playlist', { playlistId: playlist.id });
  const pairing = await testScreenToPair(browser);
  const screen = pairing.screen;
  await tool(page, 'claim_screen', { code: pairing.code, name: 'Counter', timezone: 'UTC', orientation: 'landscape' });
  await tool(page, 'publish', {});
  await expect.poll(() => stageShows(screen, 'Sold out'), { timeout: 45_000 }).toBe(true);
  expect(await stageShows(screen, 'Scone')).toBe(true);
  expect(await stageShows(screen, 'Latte')).toBe(false);
  // As it plays: finishing its animations, as `screenshot` does, would run the board's exit to its end.
  if (process.env.E2E_SCREENSHOTS) await screen.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/89-square-menu-board-screen.png` });

  // The spot editor offers the location as its table.
  await page.goto(`/spots/${spot.id}`);
  await hydrated(page);
  await expect(page.getByText('Main St').first()).toBeVisible();
  await expect(page.getByText('Drawing…')).toHaveCount(0, { timeout: 30_000 });
  await shots(page, '89-square-spot-editor');
  await screen.context().close();
});
