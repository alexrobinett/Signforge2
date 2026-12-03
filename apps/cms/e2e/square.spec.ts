// Square (#89) in the CMS: an owner adds a connected seller's location as a source from the Integrations page, a
// Menu Board's items are bound to its bakery in the spot editor, with the mapping it guesses, and a real test screen
// draws every item: the one Square has sold out with its mark, and a long name and description cut to fit (#732).
// Square is offered here (e2e/global-setup.ts) but never reached: the seller's connection is put in the run's D1, the
// locations Square would list are answered in the browser, and the snapshot a poll would store is put in D1 too.
// The API's tests run the connector itself against a fake Square (apps/api/test/square.test.ts).
import { expect, test } from '@playwright/test';
import { axe, choose, createOrg, d1, hydrated, shots, signInAs, stageShows, testScreenToPair, tool } from './helpers';

/** This spec's own client address, so its sign-in has its own rate limit and leaves the other specs theirs. */
const ADDRESS = '192.0.2.89';

/** What a poll of the location stores (`squareMenu` in @signforge/feeds). */
const MENU = {
  columns: ['Name', 'Item', 'Variation', 'Description', 'Category', 'Price', 'Sold out', 'Variation id'],
  rows: [
    ['Latte', 'Latte', 'Regular', 'Double shot', 'Coffee', '$4.50', 'no', 'LATTE-R'],
    ['Croissant', 'Croissant', 'Regular', 'Butter, laminated daily', 'Bakery', '$3.25', 'yes', 'CROISSANT-R'],
    ['Scone', 'Scone', 'Regular', 'Cream and jam', 'Bakery', '$3.50', 'no', 'SCONE-R'],
    // Written for online ordering: a name with its variation over Menu board's 36 characters, a description over its 70.
    [
      'Chocolate Hazelnut Morning Bun (Family Size)',
      'Chocolate Hazelnut Morning Bun',
      'Family Size',
      'Laminated dough rolled with orange zest and cardamom sugar, then baked until golden and glazed',
      'Bakery',
      '$14.00',
      'no',
      'BUN-F',
    ],
  ],
  prices: { 'LATTE-R': '$4.50', 'CROISSANT-R': '$3.25', 'SCONE-R': '$3.50', 'BUN-F': '$14.00' },
};

test('a Square location feeds a Menu Board through the mapping the editor guesses, and a screen shows every item, marking what Square has sold out', async ({
  page,
  browser,
}) => {
  // Sign-in, pairing and a publish, each bounded by its own wait.
  test.setTimeout(240_000);
  await signInAs(page, `e2e-square-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Square Bakery', ADDRESS);
  const orgId: string = (await (await page.request.get('/api/session')).json()).organization.id;
  const at = Date.now();
  const connection = `con_e2e_sq_${at}`;
  await d1(
    'INSERT INTO connections (id, org_id, provider, account, scopes_json, status, created_by, external_id, created_at, updated_at) ' +
      `VALUES ('${connection}', '${orgId}', 'square', 'Corner Café', '[]', 'active', 'e2e', 'MERCHANT1', ${at}, ${at})`,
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
  await expect(accounts.getByText('Square · Corner Café')).toBeVisible();
  await accounts.getByRole('button', { name: 'Add a location from Corner Café' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a location from Corner Café' });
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

  // A Menu Board of the location's bakery, bound in the spot editor with the mapping it guesses, its sold-out items marked.
  const { templates } = await tool(page, 'list_templates', { status: 'approved' });
  const menuBoard = templates.find((t: { key: string }) => t.key === 'menu-board' || t.key.endsWith('/menu-board')).versions.at(-1).id;
  const { spot } = await tool(page, 'save_spot', {
    name: 'Bakery',
    kind: 'template',
    templateVersionId: menuBoard,
    data: { title: 'Bakery', soldOut: 'mark', items: [{ name: 'Ask at the counter', price: '-' }] },
  });
  await page.goto(`/spots/${spot.id}`);
  await hydrated(page);
  const form = page.getByRole('form', { name: 'Spot fields' });
  await choose(form.getByRole('combobox', { name: 'Table' }), 'Main St');
  await form.getByRole('button', { name: 'Use this table' }).click();
  await expect(form.getByRole('combobox', { name: 'Price' })).toHaveText('Price');
  await choose(form.getByRole('combobox', { name: 'Only rows where' }), 'Category');
  await form.getByLabel('is', { exact: true }).fill('Bakery');
  await expect(form.getByRole('list', { name: 'First items' }).getByRole('listitem')).toHaveText(['Croissant', 'Scone', 'Chocolate Hazelnut Morning Bun…']);
  await expect(page.getByText(/Saved \d/)).toBeVisible({ timeout: 15_000 });
  expect((await tool(page, 'get_spot', { spotId: spot.id })).spot.bindings.items).toEqual({
    dataSourceId: source.id,
    path: 'rows',
    table: {
      columns: { name: 'Name', description: 'Description', price: 'Price', soldOut: 'Sold out' },
      filter: { column: 'Category', equals: 'Bakery' },
      cut: ['name', 'description'],
    },
  });
  await expect(page.getByText('Drawing…')).toHaveCount(0, { timeout: 30_000 });
  await shots(page, '89-square-spot-editor');

  // The one spot on a paired test screen.
  const { playlist } = await tool(page, 'save_playlist', { name: 'Counter', transition: { type: 'cut' }, spotIds: [spot.id] });
  await tool(page, 'set_default_playlist', { playlistId: playlist.id });
  const pairing = await testScreenToPair(browser);
  const screen = pairing.screen;
  await tool(page, 'claim_screen', { code: pairing.code, name: 'Counter', timezone: 'UTC', orientation: 'landscape' });
  await tool(page, 'publish', {});
  await expect.poll(() => stageShows(screen, 'Sold out'), { timeout: 45_000 }).toBe(true);
  expect(await stageShows(screen, 'Scone')).toBe(true);
  expect(await stageShows(screen, 'Chocolate Hazelnut Morning Bun…')).toBe(true);
  expect(await stageShows(screen, 'Laminated dough rolled with orange zest and cardamom sugar, then…')).toBe(true);
  expect(await stageShows(screen, 'Latte')).toBe(false);
  // As it plays: finishing its animations, as `screenshot` does, would run the board's exit to its end.
  if (process.env.E2E_SCREENSHOTS) await screen.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/89-square-menu-board-screen.png` });
  await screen.context().close();
});
