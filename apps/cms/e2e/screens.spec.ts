import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  axe,
  choose,
  createOrg,
  d1,
  disabledOnServer,
  hydrated,
  innerCorner,
  joinAsEditor,
  publishImage,
  shots,
  signInAs,
  sync,
  tool,
  toolResponse,
} from './helpers';
import { API_PORT } from './servers';

/** This spec's own client address, so its sign-in has its own rate limit and leaves the other specs theirs. */
const ADDRESS = '192.0.2.11';

const DEVICE = `http://127.0.0.1:${API_PORT}/v1/device`;

/** A screen asking to pair, as the player does: its code, and how it collects its credential. */
async function startPairing(request: APIRequestContext) {
  const start = await request.post(`${DEVICE}/pair/start`, { headers: { 'cf-connecting-ip': '192.0.2.12' } });
  expect(start.status()).toBe(200);
  const { code, pollToken } = (await start.json()) as { code: string; pollToken: string };
  return {
    code,
    async credential() {
      const poll = await request.post(`${DEVICE}/pair/poll`, { data: { pollToken }, headers: { 'cf-connecting-ip': '192.0.2.12' } });
      const body = (await poll.json()) as { status: string; credential?: string };
      expect(body.status).toBe('paired');
      return body.credential!;
    },
  };
}

/** Signed in from `address` to an org of its own, with a screen named Lobby paired to it and synced once, nothing published. */
async function pairedLobby(page: Page, request: APIRequestContext, address: string) {
  await signInAs(page, `e2e-screens-${Date.now()}@example.com`, address);
  await createOrg(page, 'Northside Arcade', address);
  const pairing = await startPairing(request);
  const { screen } = await tool(page, 'claim_screen', { code: pairing.code, name: 'Lobby', timezone: 'UTC', orientation: 'landscape' });
  const credential = await pairing.credential();
  await sync(request, credential);
  return { id: screen.id, credential };
}

/** Chooses `name` from the screen page's Screen menu (UX audit B3). */
async function screenAction(page: Page, name: string) {
  await page.getByRole('button', { name: 'Screen', exact: true }).click();
  await page.getByRole('menuitem', { name }).click();
}

/**
 * As if the screen stopped syncing `minutes` ago: its last sync moved back in the run's local D1,
 * which the dev API reads (`e2e/global-setup.ts`). Waiting out the org's 5-minute minimum would do the same, slowly.
 */
test('pair a screen from the empty Screens page, watch it come online, its fix, and its last-heard seconds', async ({ page, request }) => {
  await page.goto('/sign-in');
  await hydrated(page);
  await axe(page);
  await shots(page, '10-sign-in');
  await signInAs(page, `e2e-screens-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Northside Arcade', ADDRESS);

  // Empty: one path, pairing, with the code input on the page.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Screens' }).click();
  await expect(page.getByRole('heading', { name: 'See your first spot on a screen' })).toBeVisible();
  // The pairing picture is the screen and where it shows the code: no window dots, no drop shadow (#384).
  const picture = page.getByRole('img', { name: 'Example: a screen showing its pairing code' }).locator('xpath=..');
  expect(await picture.evaluate((f) => getComputedStyle(f).boxShadow)).toBe('none');
  await expect(picture.locator('.rounded-full')).toHaveCount(0);
  await axe(page);
  await shots(page, '11-screens-empty');

  const screen = await startPairing(request);
  // The whole code typed into the first box fills them all; case and the gap do not matter.
  await expect(async () => {
    await page.getByLabel('Character 1 of 6').fill(screen.code.toLowerCase());
    await expect(page.getByLabel('Character 6 of 6')).toHaveValue(screen.code.at(-1)!, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.getByLabel('Name it').fill('Lobby');
  await page.getByRole('button', { name: 'Pair', exact: true }).click();

  // Paired: the screen's page, before it has synced.
  await expect(page.getByRole('heading', { name: 'Lobby', level: 1 })).toBeVisible();
  await expect(page.getByText('Not heard from yet').first()).toBeVisible();

  // The screen collects its credential and syncs: heard from, with nothing published to it.
  const credential = await screen.credential();
  await sync(request, credential);
  await page.reload();
  await hydrated(page);
  await expect(page.getByText('Needs you').first()).toBeVisible();
  await expect(page.getByRole('img', { name: 'Nothing published yet' })).toBeVisible();
  // Why, said once beside its state, with its fix as the page's one filled button (#367). With no playlist to play,
  // the fix is to make one: Playlists, whose own first step this org with no spot yet is (review of #458).
  await expect(page.getByText('Nothing is published to it yet.', { exact: true })).toHaveCount(1);
  const fix = page.getByRole('main').locator('[data-slot="button"][data-variant="default"]');
  await expect(fix).toHaveAccessibleName('Make a playlist…');
  const screenPage = page.url();
  await fix.click();
  await expect(page).toHaveURL(/\/playlists$/);
  await expect(page.getByRole('heading', { name: 'Make a spot first, then a playlist' })).toBeVisible();
  // Nothing is left asked for: with a spot made since, in the app as a person makes one (so what the page holds is
  // kept), a later visit to Playlists opens no dialog by itself.
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('link', { name: 'Spots' }).click();
  await expect(page.getByRole('heading', { name: 'Spots', level: 1 })).toBeVisible();
  await hydrated(page);
  await page.getByRole('button', { name: 'New spot' }).first().click();
  const newSpot = page.getByRole('dialog', { name: 'New spot' });
  await newSpot.getByRole('radio', { name: 'Clock', exact: true }).check();
  await newSpot.getByLabel('Name').fill('Arcade clock');
  await newSpot.getByRole('button', { name: 'Create spot' }).click();
  await expect(page.getByRole('heading', { name: 'Arcade clock', level: 1 })).toBeVisible();
  await nav.getByRole('link', { name: 'Playlists' }).click();
  await expect(page.getByRole('heading', { name: 'Playlists', level: 1 })).toBeVisible();
  await hydrated(page);
  await expect(page.getByRole('button', { name: 'New playlist' }).first()).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'New playlist' })).toHaveCount(0);
  // With one, it is to play it here.
  await tool(page, 'save_playlist', { name: 'Arcade loop', spotIds: [] });
  await page.goto(screenPage);
  await hydrated(page);
  await expect(fix).toHaveAccessibleName('Play on this screen…');
  await fix.click();
  await expect(page.getByRole('dialog', { name: 'Schedule a playlist' })).toBeVisible();
  await page.keyboard.press('Escape');
  // What it plays apart from what is done to the screen now, in its menu (UX audit B3), Play not drawn there again
  // while it is the fix; Take over said to cut in at once.
  await expect(page.getByRole('button', { name: 'Play on this screen…' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Take over this screen…' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Take over this screen…' })).toHaveAccessibleDescription('Cuts in at once over whatever the screen plays.');
  // The thumbnail's corner fits the stage around it: the stage's radius less its padding (#383).
  const stageCorner = await innerCorner(page.getByRole('img', { name: 'Nothing published yet' }));
  expect(stageCorner.radius).toBe(stageCorner.fits);
  // And a menu's item, its highlight, inside the menu (ui/dropdown-menu.tsx).
  await page.getByRole('button', { name: 'Screen', exact: true }).click();
  const itemCorner = await innerCorner(page.getByRole('menuitem', { name: 'Identify (10 s)' }), page.getByRole('menu'));
  expect(itemCorner.radius).toBe(itemCorner.fits);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByText('Nothing to cache yet: nothing is published to it.')).toBeVisible();
  // Nothing published is said by the thumbnail alone: no caption under it (#374).
  await expect(page.locator('figcaption')).toHaveCount(0);

  // Live seconds do not move the page (#375): heard 1 s, then 8 s ago, at phone width. The page shows the later
  // of the server's read time and its clock, fixed an hour ahead: the server's can't pass it before the test times out.
  const lobbyId = new URL(page.url()).pathname.split('/').at(-1);
  const ahead = 3_600_000;
  expect(test.info().timeout).toBeLessThan(ahead);
  const step = Math.ceil(Date.now() / 10_000) * 10_000 + ahead;
  await page.clock.setFixedTime(step);
  await page.setViewportSize({ width: 390, height: 844 });
  const heardLine = page.getByText(/^last heard \d+ s ago$/);
  const boxes = () => Promise.all([heardLine.boundingBox(), page.getByRole('button', { name: 'Screen', exact: true }).boundingBox()]);
  const heardAgo = async (seconds: number) => {
    await d1(`UPDATE screens SET last_seen_at = ${step - seconds * 1000} WHERE id = '${lobbyId}'`);
    await page.reload();
    await hydrated(page);
    await expect(heardLine).toHaveText(`last heard ${seconds} s ago`);
    return boxes();
  };
  expect(await heardAgo(8)).toEqual(await heardAgo(1));
  await page.setViewportSize({ width: 1280, height: 720 });
  // Its tile says nothing published once, in the thumbnail, not again under it (#374).
  await page.goto('/screens');
  await hydrated(page);
  const lobbyTile = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Lobby' }) });
  await expect(lobbyTile.getByRole('img', { name: 'Nothing published yet' })).toBeVisible();
  await expect(lobbyTile).not.toContainText('Nothing is published to it yet');
  await shots(page, '13-screens-tile-nothing-published');
  await page.getByRole('link', { name: 'Lobby' }).click();
  await expect(page.getByRole('heading', { name: 'Lobby', level: 1 })).toBeVisible();
});

test('a paired screen sleeps and wakes, identifies, and keeps the display hours set for it', async ({ page, request }) => {
  const { id, credential } = await pairedLobby(page, request, '192.0.2.24');
  await page.goto(`/screens/${id}`);
  await hydrated(page);

  // Sleep now: stored, and carried by the next sync to the screen.
  await screenAction(page, 'Sleep now');
  await expect(page.getByRole('status').filter({ hasText: 'Sleeping it until' })).toBeVisible();
  await expect(page.getByText(/Put to sleep from the CMS until/)).toBeVisible();
  expect((await sync(request, credential)).commands).toEqual([{ type: 'display', override: { state: 'off', until: expect.any(String) } }]);
  await screenAction(page, 'Back to display hours');
  await page.getByRole('button', { name: 'Screen', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Sleep now' })).toBeVisible();
  await page.keyboard.press('Escape');

  await screenAction(page, 'Identify (10 s)');
  await expect(page.getByRole('status').filter({ hasText: 'shows its name for 10 seconds' })).toBeVisible();

  // Display hours, checked as the player checks them.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const hours = page.getByRole('dialog', { name: 'Display hours for Lobby' });
  await hours.getByText('Set hours', { exact: true }).click();
  // Each window is a named group, so its times say whose they are (#377).
  await expect(hours.getByRole('group', { name: 'Window 1' }).getByLabel('On at')).toBeVisible();
  // Always on or Set hours is the one segmented control (#672).
  await expect(hours.getByRole('radiogroup', { name: 'When it is on' }).getByRole('radio', { name: 'Set hours' })).toBeChecked();
  await hours.getByRole('button', { name: 'Sunday' }).click();
  await hours.getByRole('button', { name: 'Saturday' }).click();
  await hours.getByLabel('On at').fill('07:00');
  await hours.getByLabel('Off at').fill('19:00');
  await axe(page);
  await shots(page, '12-display-hours');
  await hours.getByRole('button', { name: 'Save' }).click();
  await expect(hours).toBeHidden();
  await expect(page.getByText('Mon–Fri 07:00–19:00').first()).toBeVisible();
  await expect(page.getByText('Display hours changed').first()).toBeVisible();
  await axe(page);
  await shots(page, '13-screen-detail');

  // A date with morning and evening hours keeps both through a save, and through an edit of one.
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await hours.getByRole('button', { name: 'Add a date' }).click();
  await hours.getByLabel('Date', { exact: true }).fill('2026-12-24');
  await hours.getByLabel('Off all day').uncheck();
  const eve = hours.getByRole('group', { name: 'Hours on 2026-12-24' });
  await eve.getByLabel('On at').fill('08:00');
  await eve.getByLabel('Off at').fill('12:00');
  await eve.getByRole('button', { name: 'Add hours on this date' }).click();
  // Each window on the date is its own named group, as the weekly ones are (#377).
  const second = eve.getByRole('group', { name: 'Window 2 on 2026-12-24' });
  await second.getByLabel('On at').fill('17:00');
  await second.getByLabel('Off at').fill('21:00');
  await expect(eve.getByRole('group', { name: 'Window 1 on 2026-12-24' }).getByLabel('On at')).toHaveValue('08:00');
  await hours.getByRole('button', { name: 'Save' }).click();
  await expect(hours).toBeHidden();
  const reopen = async () => {
    await page.reload();
    await hydrated(page);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const values = async (label: string) => Promise.all((await eve.getByLabel(label).all()).map((f) => f.inputValue()));
    return [await values('On at'), await values('Off at')];
  };
  expect(await reopen()).toEqual([
    ['08:00', '17:00'],
    ['12:00', '21:00'],
  ]);
  await eve.getByLabel('Off at').first().fill('12:30');
  await hours.getByRole('button', { name: 'Save' }).click();
  await expect(hours).toBeHidden();
  expect(await reopen()).toEqual([
    ['08:00', '17:00'],
    ['12:30', '21:00'],
  ]);
  await hours.getByRole('button', { name: 'Cancel' }).click();
});

test('the Screens wall and table at desktop and phone width, then revoke a screen', async ({ page, request }) => {
  const { credential } = await pairedLobby(page, request, '192.0.2.25');
  await tool(page, 'save_playlist', { name: 'Arcade loop', spotIds: [] });

  // The wall, and the table.
  await page.goto('/screens');
  await hydrated(page);
  await expect(page.getByRole('link', { name: 'Lobby' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '1 screen' })).toBeVisible();
  await axe(page);
  await shots(page, '14-screens-tiles');
  // A toolbar's select names itself inside its closed control, within its edge, and its menu opens below it (#672, #675).
  const nameInside = await page.getByRole('combobox', { name: 'Status' }).evaluate((trigger) => {
    const box = trigger.getBoundingClientRect();
    const name = document.getElementById(trigger.getAttribute('aria-labelledby') ?? '')?.getBoundingClientRect();
    return Boolean(name && name.left >= box.left && name.right <= box.right && name.top >= box.top && name.bottom <= box.bottom);
  });
  expect(nameInside).toBe(true);
  // A landscape tile does not say 16:9: only a portrait one says its ratio (#374).
  await expect(page.getByRole('main').getByText('16:9', { exact: true })).toHaveCount(0);
  // The view is the one segmented control (#672): a radio group saying which is chosen, 40 px tall as the buttons
  // beside it, its segments' corners inside its frame and its 1 px edge, at a 20 px text size too (#454).
  const views = page.getByRole('radiogroup', { name: 'View' });
  const tiles = views.getByRole('radio', { name: 'Tiles' });
  const table = views.getByRole('radio', { name: 'Table' });
  await expect(tiles).toBeChecked();
  await expect(table).not.toBeChecked();
  expect((await views.boundingBox())?.height).toBe(40);
  for (const size of ['', '20px']) {
    await page.evaluate((s) => void (document.documentElement.style.fontSize = s), size);
    const segment = await innerCorner(tiles);
    expect(segment.radius, size).toBeCloseTo(segment.fits - 1, 5);
  }
  await page.evaluate(() => void (document.documentElement.style.fontSize = ''));
  // An arrow key moves along it and chooses, as in any radio group (#674). Held as a person holds it: Radix chooses the
  // segment focus moves to while the key is down.
  await tiles.focus();
  await page.keyboard.down('ArrowRight');
  await expect(table).toBeFocused();
  await page.keyboard.up('ArrowRight');
  await expect(page).toHaveURL(/view=table/);
  await expect(table).toBeChecked();
  await expect(tiles).not.toBeChecked();
  await expect(page.getByRole('rowheader', { name: /Lobby/ })).toBeVisible();
  // At 1440 px, the commonest laptop's width, with the sidebar open, the table fits: its last column, whether the
  // screen is alive, on screen, and nothing to scroll sideways (UX audit A4, #672).
  await page.setViewportSize({ width: 1440, height: 900 });
  const frame = page.getByRole('table').locator('xpath=..');
  await expect.poll(() => frame.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await expect(page.getByRole('columnheader', { name: 'Last heard' })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 720 });
  // By name unless a column says otherwise; a column's header sorts by it, and again the other way (#180).
  const heard = page.getByRole('columnheader', { name: 'Last heard' });
  await expect(page.getByRole('columnheader', { name: 'Screen', exact: true })).toHaveAttribute('aria-sort', 'ascending');
  await heard.getByRole('link').click();
  await expect(page).toHaveURL(/sort=heard/);
  await expect(heard).toHaveAttribute('aria-sort', 'ascending');
  await heard.getByRole('link').click();
  await expect(page).toHaveURL(/sort=-heard/);
  await expect(heard).toHaveAttribute('aria-sort', 'descending');
  await expect(page.getByRole('columnheader', { name: 'Screen', exact: true })).not.toHaveAttribute('aria-sort');
  // A row's menu plays a playlist on its screen, in the schedule's entry dialog aimed at it (#181).
  await page.getByRole('button', { name: 'Actions for Lobby' }).click();
  await page.getByRole('menuitem', { name: 'Play on this screen…' }).click();
  const entry = page.getByRole('dialog', { name: 'Schedule a playlist' });
  await expect(entry.getByRole('combobox', { name: 'Plays on' })).toHaveText('Lobby');
  await entry.getByRole('button', { name: 'Done' }).click();
  await expect(entry).toBeHidden();
  await axe(page);
  await shots(page, '15-screens-table');

  await page.setViewportSize({ width: 412, height: 915 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // On a phone the view is in the Filters sheet (#672).
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await page.getByRole('dialog', { name: 'Filters' }).getByRole('radio', { name: 'Tiles' }).click();
  await page.keyboard.press('Escape');
  await axe(page);
  await shots(page, '16-phone-screens');
  await page.getByRole('link', { name: 'Lobby' }).click();
  await expect(page.getByRole('heading', { name: 'Lobby', level: 1 })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await axe(page);
  await shots(page, '17-phone-screen-detail');
  await page.setViewportSize({ width: 1280, height: 720 });

  // Revoke, behind a confirmation: the screen is refused from then on.
  await page.getByRole('button', { name: 'Screen', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Revoke…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText(/credential was revoked/)).toBeVisible();
  // Its thumbnail does not say it plays anything (#362).
  await expect(page.getByRole('img', { name: 'Revoked: plays nothing' })).toBeVisible();
  // Its fix beside why: pair it again, on the Screens page's pairing form (#367).
  await expect(page.getByRole('link', { name: 'Pair it again…' })).toHaveAttribute('href', '/screens?pair=true');
  const refused = await request.post(`${DEVICE}/sync`, { headers: { authorization: `Bearer ${credential}` }, data: {} });
  expect(refused.status()).toBe(401);
});

test('an edit keeps a change someone else made while the form was open, and refuses one it would overwrite', async ({ page, request }) => {
  await page.goto('/sign-in');
  await hydrated(page);
  await signInAs(page, `e2e-versions-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Eastside Deli', ADDRESS);

  // The page's own session stands in for an agent: what matters is that its changes land in between.
  const tool = async (name: string, input: unknown) => {
    const res = await toolResponse(page, name, input);
    expect(res.status(), `${name}: ${await res.text()}`).toBe(200);
    return (await res.json()) as { screen?: { id: string }; group?: { id: string; screenIds: string[] } };
  };
  const pair = async (name: string) =>
    (await tool('claim_screen', { code: (await startPairing(request)).code, name, timezone: 'UTC', orientation: 'landscape' })).screen!.id;
  const lobby = await pair('Lobby');
  const hall = await pair('Hall');
  // A portrait screen's tile says its ratio; a landscape one's says none (#374).
  await tool('claim_screen', { code: (await startPairing(request)).code, name: 'Kiosk', timezone: 'UTC', orientation: 'portrait' });
  await page.goto('/screens');
  await hydrated(page);
  await expect(page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Kiosk' }) })).toContainText('9:16');
  await expect(page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Hall' }) })).not.toContainText('16:9');
  const group = (await tool('save_group', { name: 'Windows' })).group!;

  await page.goto(`/screens/${lobby}`);
  await hydrated(page);
  await page.getByRole('button', { name: 'Screen', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings and groups…' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByLabel('Windows').check();

  // An agent puts Hall in the group while the form is open; saving the form keeps it there.
  await tool('save_group', { membership: 'add', groupId: group.id, screenIds: [hall] });
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(settings).toBeHidden();
  const { groups } = (await (await toolResponse(page, 'list_groups', {})).json()) as { groups: { id: string; screenIds: string[] }[] };
  expect(groups.find((g) => g.id === group.id)?.screenIds).toEqual([hall, lobby].sort());

  // An agent renames the screen while the form is open; the person's rename is refused, not written over it.
  await page.getByRole('button', { name: 'Screen', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings and groups…' }).click();
  await tool('update_screen', { screenId: lobby, name: 'Front lobby' });
  await settings.getByLabel('Name').fill('Main lobby');
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(settings.getByText('This changed since you opened it.')).toBeVisible();
  await settings.getByRole('button', { name: 'Reload' }).click();
  await expect(settings).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Front lobby', level: 1 })).toBeVisible();

  // A long one-word name wraps at phone width instead of widening the page (#372).
  // Wide letters, so the breadcrumb's copy of the name is wider than the screen too.
  const long = `Frontlobby${'W'.repeat(30)}`;
  await tool('update_screen', { screenId: lobby, name: long });
  await page.reload();
  await hydrated(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: long, level: 1 })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('a screen that stops syncing turns unreachable on the open Screens page, without a reload', async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.goto('/sign-in');
  await hydrated(page);
  await signInAs(page, `e2e-fleet-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Westside Bakery', ADDRESS);

  // A screen paired, published to and playing it.
  const pairing = await startPairing(request);
  const claimed = await toolResponse(page, 'claim_screen', { code: pairing.code, name: 'Window', timezone: 'UTC', orientation: 'landscape' });
  expect(claimed.status(), await claimed.text()).toBe(200);
  const screenId = ((await claimed.json()) as { screen: { id: string } }).screen.id;
  const credential = await pairing.credential();
  await sync(request, credential, { on: true }, await publishImage(page, screenId));

  await page.goto('/screens');
  await hydrated(page);
  const tile = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Window' }) });
  await expect(tile.getByText('Online')).toBeVisible();
  // Nothing scheduled: it plays the default, said so, not "as scheduled" (#848).
  await expect(tile.getByText('Playing Welcome · the default playlist: nothing is scheduled now')).toBeVisible();
  await page.evaluate(() => Object.assign(window, { sfStayed: true }));

  // A publish to it, which it plays: the poll sees the new version and the page reads what it shows.
  await sync(request, credential, { on: true }, await publishImage(page, screenId, 'Specials'));
  await expect(tile.getByText('Playing Specials · the default playlist: nothing is scheduled now')).toBeVisible({ timeout: 30_000 });

  // It stops syncing: the page, left open, says so within a poll. The page shows the later of the server's time and
  // its own, fixed 30 minutes ahead, which the server's cannot reach: 50 minutes, however long this takes (#416).
  const ahead = 30 * 60_000;
  expect(test.info().timeout).toBeLessThan(ahead);
  // On a minute, as the page's clock ticks by them: its last sync 50 minutes before it.
  const shown = Math.ceil((Date.now() + ahead) / 60_000) * 60_000;
  await page.clock.setFixedTime(shown);
  await d1(`UPDATE screens SET last_seen_at = ${shown - 50 * 60_000} WHERE id = '${screenId}'`);
  await expect(tile.getByText('Unreachable 50 min · still playing Specials')).toBeVisible({ timeout: 30_000 });
  await expect(tile.getByText('Online')).toBeHidden();
  expect(await page.evaluate(() => 'sfStayed' in window)).toBe(true);
  await axe(page);
  await shots(page, '18-screens-went-unreachable');
  await page.setViewportSize({ width: 412, height: 915 });
  await axe(page);
  await shots(page, '19-phone-screens-went-unreachable');
});

test('the Screens page says when its poll fails, until a good one, and an expired session goes to sign-in', async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.goto('/sign-in');
  await hydrated(page);
  // Its own address: this spec's other tests use up ADDRESS's sign-in budget.
  await signInAs(page, `e2e-poll-${Date.now()}@example.com`, '192.0.2.15');
  await createOrg(page, 'Eastside Deli', '192.0.2.15');
  const pairing = await startPairing(request);
  const claimed = await toolResponse(page, 'claim_screen', { code: pairing.code, name: 'Counter', timezone: 'UTC', orientation: 'landscape' });
  expect(claimed.status(), await claimed.text()).toBe(200);
  await sync(request, await pairing.credential());

  // The API does not answer the page's polls (every server function, which only the poll calls
  // while the page sits open), from the first: the notice comes, and holds through the next tries.
  // Only the status poll's tries are counted: the latest publish's read retries on its own, sooner.
  let statusRefused = 0;
  const refuse = () =>
    page.route('**/_serverFn/**', (route) => {
      if (new URL(route.request().url()).pathname.startsWith('/_serverFn/getScreenStatus_')) statusRefused += 1;
      return route.abort('connectionrefused');
    });
  await refuse();
  await page.goto('/screens');
  await hydrated(page);
  // The page's own notice: the sidebar's counts, read by the same server functions, say theirs are not current too (#361).
  const notice = page.getByRole('main').getByRole('status').filter({ hasText: 'Status is not current.' });
  await expect(page.getByRole('link', { name: 'Counter' })).toBeVisible();
  await expect(notice).toBeVisible({ timeout: 20_000 });
  await expect(notice).toContainText(/SignForge has not answered since \d{1,2}\D\d{2}/);
  // Sampled in the page every 100 ms: each time the notice is missing, counted on the body.
  await page.evaluate(() => {
    let gone = 0;
    setInterval(() => {
      if (!document.body.textContent.includes('Status is not current.')) document.body.dataset.noticeGone = String(++gone);
    }, 100);
  });
  // Until the next status poll (every 15 s after the last try) and its retry are refused too.
  const before = statusRefused;
  await expect.poll(() => statusRefused, { timeout: 60_000 }).toBeGreaterThanOrEqual(before + 2);
  expect(await page.evaluate(() => document.body.dataset.noticeGone)).toBeUndefined();
  await axe(page);
  await shots(page, '20-screens-status-not-current');
  await page.setViewportSize({ width: 412, height: 915 });
  await axe(page);
  await shots(page, '21-phone-screens-status-not-current');
  await page.setViewportSize({ width: 1280, height: 720 });

  // It answers again: the next good poll clears the notice.
  await page.unroute('**/_serverFn/**');
  await expect(notice).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole('link', { name: 'Counter' })).toBeVisible();
  // Its live region stays in the accessibility tree while empty, beside the summary's, so the next notice is announced.
  await expect(page.getByRole('main').getByRole('status')).toHaveCount(2);

  // It stops answering after a good poll: the notice comes back, and goes with the next good one.
  await refuse();
  await expect(notice).toBeVisible({ timeout: 40_000 });
  await page.unroute('**/_serverFn/**');
  await expect(notice).toBeHidden({ timeout: 30_000 });

  // The session ends while the page is open: the next poll goes to sign-in, which comes back here after it.
  await page.context().clearCookies();
  await expect(page).toHaveURL(/\/sign-in\?redirect=%2Fscreens$/, { timeout: 40_000 });
});

test("a screen's actions are disabled in the server's HTML, until the page has hydrated (#136)", async ({ page, request }) => {
  // The page hydrates after the app (body[data-hydrated]): a click in between went nowhere.
  await signInAs(page, `e2e-screen-server-${Date.now()}@example.com`, '192.0.2.17');
  await createOrg(page, 'Northside Arcade', '192.0.2.17');
  const { code } = await startPairing(request);
  const { screen } = await tool(page, 'claim_screen', { code, name: 'Front window', timezone: 'UTC', orientation: 'landscape' });
  const path = `/screens/${screen.id}`;
  const names = ['Play on this screen…', 'Screen'];
  expect(await disabledOnServer(page, path, names)).toEqual(Object.fromEntries(names.map((n) => [n, [true]])));
  // Rendered by the server, they are enabled once the page has hydrated, and the menu's actions with them.
  await page.goto(path);
  await hydrated(page);
  await page.getByRole('button', { name: 'Screen', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Identify (10 s)' })).toBeEnabled();
  // But for Restart: a screen not heard from yet cannot be reached, so it stays off, and says why (#253).
  const restart = page.getByRole('menuitem', { name: 'Restart player' });
  await expect(restart).toBeDisabled();
  await expect(restart).toHaveAccessibleDescription('Restart is off: the screen cannot be reached now, and a restart only reaches a screen in touch.');
  // Heard from, with nothing published to it, it needs you: its fix is off in the server's HTML too (review of #458).
  await d1(`UPDATE screens SET last_seen_at = ${Date.now() + 3_600_000} WHERE id = '${screen.id}'`);
  expect(await disabledOnServer(page, path, ['Make a playlist…'])).toEqual({ 'Make a playlist…': [true] });
  // And a fix that is a link: Pair it again…, for a revoked screen, is off in the server's HTML too (review of #458).
  // Revoked, as its row says it: no player here ever took this pairing's credential.
  await d1(`UPDATE screens SET status = 'revoked' WHERE id = '${screen.id}'`);
  const html = await (await page.request.get(path)).text();
  const pairAgain = await page.evaluate((h) => {
    const link = [...new DOMParser().parseFromString(h, 'text/html').querySelectorAll('a')].find((a) => a.textContent.trim() === 'Pair it again…');
    return link ? { disabled: link.getAttribute('aria-disabled') } : null;
  }, html);
  expect(pairAgain).toEqual({ disabled: 'true' });
  await page.goto(path);
  await hydrated(page);
  await expect(page.getByRole('link', { name: 'Pair it again…' })).not.toHaveAttribute('aria-disabled');
});

test('an editor who may not publish, where Play is the fix, sees no empty What it plays group (#474)', async ({ page, browser, request }) => {
  const owner = await (await browser.newContext()).newPage();
  await signInAs(owner, `e2e-screen-editor-owner-${Date.now()}@example.com`, '192.0.2.22');
  await createOrg(owner, 'Northside Arcade Editors', '192.0.2.22');
  const pairing = await startPairing(request);
  const { screen } = await tool(owner, 'claim_screen', { code: pairing.code, name: 'Lobby', timezone: 'UTC', orientation: 'landscape' });
  // Heard from with nothing published, and a playlist to play: Play is the fix.
  await sync(request, await pairing.credential());
  await tool(owner, 'save_playlist', { name: 'Arcade loop', spotIds: [] });
  await tool(owner, 'update_org_settings', { editorsPublish: false });
  await joinAsEditor(owner, page, `e2e-screen-editor-${Date.now()}@example.com`, '192.0.2.23');
  await page.goto(`/screens/${screen.id}`);
  await hydrated(page);
  await expect(page.getByRole('main').locator('[data-slot="button"][data-variant="default"]')).toHaveAccessibleName('Play on this screen…');
  // Nor a Take over: the screen's menu alone, after the fix (UX audit B3).
  await expect(page.getByRole('button', { name: 'Take over this screen…' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Screen', exact: true })).toBeVisible();
  await axe(page);
  await shots(page, '28-screen-editor-play-fix');
  await page.setViewportSize({ width: 390, height: 844 });
  await shots(page, '28-screen-editor-play-fix-phone');
});

test("Take over's notice keeps a name with no break inside the dialog at a phone's width (review of #453)", async ({ page, request }) => {
  await signInAs(page, `e2e-screen-takeover-${Date.now()}@example.com`, '192.0.2.17');
  await createOrg(page, 'Northside Arcade Takeover', '192.0.2.17');
  const { code } = await startPairing(request);
  const { screen } = await tool(page, 'claim_screen', { code, name: 'Front window', timezone: 'UTC', orientation: 'landscape' });
  const unbroken = 'Q'.repeat(100);
  await tool(page, 'save_playlist', { name: unbroken, spotIds: [] });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/screens/${screen.id}`);
  await hydrated(page);
  // On a phone, Take over is in the screen's menu (UX audit B3).
  await screenAction(page, 'Take over this screen…');
  const dialog = page.getByRole('dialog', { name: 'Take over screens' });
  await choose(dialog.getByRole('combobox', { name: 'Playlist', exact: true }), unbroken);
  await choose(dialog.getByRole('combobox', { name: 'Default playlist', exact: true }), `${unbroken} (this entry's playlist)`);
  const notice = dialog.getByText('plays on every screen at every hour nothing else is scheduled', { exact: false });
  await expect(notice).toBeVisible();
  const [box, frame] = await Promise.all([notice.boundingBox(), dialog.boundingBox()]);
  expect(box!.x + box!.width).toBeLessThanOrEqual(frame!.x + frame!.width);
  expect(await notice.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  await axe(page);
});

test("the Screens page's pairing form, and its search and filters, are disabled in the server's HTML, until the page has hydrated (#140)", async ({
  page,
  request,
}) => {
  // The page hydrates after the app (body[data-hydrated]): a field changed in between was set back
  // by React, and a filter chosen in between went nowhere.
  await signInAs(page, `e2e-screens-server-${Date.now()}@example.com`, '192.0.2.18');
  await createOrg(page, 'Northside Arcade', '192.0.2.18');
  // No screens yet: the pairing form is on the page.
  const pairing = [...Array.from({ length: 6 }, (_, i) => `Character ${i + 1} of 6`), 'Name it', 'Time zone', 'Orientation', 'Pair'];
  expect(await disabledOnServer(page, '/screens', pairing)).toEqual(Object.fromEntries(pairing.map((n) => [n, [true]])));
  await page.goto('/screens');
  await hydrated(page);
  await expect(page.getByLabel('Name it')).toBeEnabled();

  const { code } = await startPairing(request);
  const { screen } = await tool(page, 'claim_screen', { code, name: 'Front window', timezone: 'UTC', orientation: 'landscape' });
  // In a group, so the Group filter has it.
  await tool(page, 'save_group', { name: 'Windows', screenIds: [screen.id] });
  const filters = ['Search screens', 'Status', 'Filter', 'Tiles', 'Table', 'Filters'];
  expect(await disabledOnServer(page, '/screens', filters)).toEqual(Object.fromEntries(filters.map((n) => [n, [true]])));
  await page.goto('/screens');
  await hydrated(page);
  await expect(page.getByRole('combobox', { name: 'Status' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Filter', exact: true })).toBeEnabled();
});

test("at a phone's width, a new org's pairing code takes all six characters in view, none clipped (review of #491)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, `e2e-screens-pair-phone-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Quayside Fudge', ADDRESS);
  await page.goto('/screens');
  await hydrated(page);
  const sixth = page.getByLabel('Character 6 of 6');
  const first = page.getByLabel('Character 1 of 6');
  await expect(sixth).toBeVisible();
  // Each box whole, inside the window, and wide enough for its character.
  const [a, b] = await Promise.all([first.boundingBox(), sixth.boundingBox()]);
  expect(b!.x + b!.width).toBeLessThanOrEqual(390 - 16);
  expect(a!.x).toBeGreaterThanOrEqual(16);
  expect(b!.width).toBeGreaterThanOrEqual(32);
  // And the card holding them does not clip the last: what is drawn at its middle is it.
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.getAttribute('aria-label'), [b!.x + b!.width / 2, b!.y + b!.height / 2]);
  expect(hit).toBe('Character 6 of 6');
});

/** With E2E_SCREENSHOTS: light and dark at the desktop's width, then at a phone's (390 px). */
async function shotsBoth(page: Page, name: string) {
  if (!process.env.E2E_SCREENSHOTS) return;
  const size = page.viewportSize()!;
  await shots(page, `${name}-desktop`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('region', { name: 'Versions' }).scrollIntoViewIfNeeded();
  await shots(page, `${name}-390`);
  await page.setViewportSize(size);
}

test("a screen's page says which player releases its device installs, and one its supervisor rolled back (#628)", async ({ page, request }) => {
  await signInAs(page, `e2e-player-channel-${Date.now()}@example.com`, '192.0.2.248');
  await createOrg(page, 'Release Deli', '192.0.2.248');
  const pairing = await startPairing(request);
  const { screen } = await tool(page, 'claim_screen', { code: pairing.code, name: 'Front window', timezone: 'UTC', orientation: 'landscape' });
  const credential = await pairing.credential();
  await sync(request, credential);
  await page.goto(`/screens/${screen.id}`);
  await hydrated(page);
  const versions = page.getByRole('region', { name: 'Versions' });
  await expect(versions).toContainText('UpdatesStable: player releases once promoted');
  await expect(versions).not.toContainText('Rolled back');

  // A canary, whose supervisor rolled release 42 back: the next sync carries it, as its /alive reply said.
  await d1(`UPDATE screens SET player_channel = 'canary' WHERE id = '${screen.id}'`);
  // Release 42, as CI would register it: a report counts only for a release the screen's channel was offered.
  await d1(
    `INSERT OR IGNORE INTO player_releases (version, sha256, size, manifest, signature, channel, created_at) VALUES (42, '${'4'.repeat(64)}', 1, '{}', 'c2ln', 'canary', 0)`,
  );
  const res = await request.post(`${DEVICE}/sync`, {
    headers: { authorization: `Bearer ${credential}` },
    data: {
      seq: 1,
      epoch: 'e2e',
      player: { version: '0.41.0', release: 41, manifestSchemas: [2], protocols: [1, 2] },
      manifest: { filesMissing: 0 },
      display: { on: true },
      deviceTime: new Date().toISOString(),
      clock: { offsetMs: 0, trusted: true },
      playCounts: [],
      snapshots: {},
      failedRelease: { version: 42, reason: 'not-alive' },
    },
  });
  expect(res.status()).toBe(200);
  await page.reload();
  await hydrated(page);
  await expect(versions).toContainText('Player0.41.0 · release 41');
  await expect(versions).toContainText('UpdatesCanary: each player release first');
  await expect(versions).toContainText('Rolled backRelease 42: it never came up, so the screen kept the one before');
  await axe(page);
  await versions.scrollIntoViewIfNeeded();
  await shotsBoth(page, '628-screen-player-channel');

  // A browser screen has no supervisor, so nothing to say about installing releases.
  await d1(`UPDATE screens SET kind = 'browser' WHERE id = '${screen.id}'`);
  await page.reload();
  await hydrated(page);
  await expect(versions).toContainText('Player0.41.0 · release 41');
  await expect(versions).not.toContainText('Updates');
});
