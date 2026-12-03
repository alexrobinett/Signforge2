import { expect, test, type Locator, type Page } from '@playwright/test';
import { createOrg, hydrated, newSpot, signInAs, sync, tool } from './helpers';
import { contrastRatio } from '@signforge/compiler';
import { API_PORT } from './servers';

// The UX audit's Screens and shared findings (docs/research/cms-ux-audit.md §3.2, #674): layouts checked in the page,
// on an org of screens with long names, as an operator's are. Its own client addresses, for its own rate limits.
const ADDRESS = '192.0.2.90';
const DEVICE = `http://127.0.0.1:${API_PORT}/v1/device`;

const NAMES = [
  'Harbour Front Entrance Lobby Display North',
  'Quayside Cafe Counter Menu Board Left Side',
  'Second Floor Conference Corridor Wayfinding',
  'Ferry Terminal Departures Hall Screen East',
  'Visitor Centre Reception Desk Welcome Panel',
  'Marina Car Park Pay Station Notice Display',
];

test.describe.configure({ mode: 'serial' });

let page: Page;
/** The first screen's id: it has synced once, so its page has a player version. */
let first = '';

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signInAs(page, `e2e-ux-audit-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Breakwater Signs', ADDRESS);
  for (const [i, name] of NAMES.entries()) {
    const start = await page.request.post(`${DEVICE}/pair/start`, { headers: { 'cf-connecting-ip': '192.0.2.91' } });
    expect(start.status()).toBe(200);
    const { code, pollToken } = (await start.json()) as { code: string; pollToken: string };
    const labels = { region: i % 2 ? 'south' : 'north', store: `01${i}2` };
    const { screen } = (await tool(page, 'claim_screen', { code, name, timezone: 'America/New_York', orientation: 'landscape', labels })) as {
      screen: { id: string };
    };
    if (i > 0) continue;
    first = screen.id;
    const poll = await page.request.post(`${DEVICE}/pair/poll`, { data: { pollToken }, headers: { 'cf-connecting-ip': '192.0.2.91' } });
    const { credential } = (await poll.json()) as { credential: string };
    await sync(page.request, credential);
  }
});

test.afterAll(() => page.context().close());

/** The right edge of `name`'s box. */
const rightOf = async (page: Page, name: string) => (await page.getByRole('button', { name, exact: true }).boundingBox())!;

test("the sidebar's search and agent buttons stay inside its padding, as its links do (B1)", async () => {
  await page.goto('/screens');
  await hydrated(page);
  const link = (await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: /^Screens/ })
    .boundingBox())!;
  const agent = await rightOf(page, 'Ask the agent');
  expect(agent.x + agent.width).toBeLessThanOrEqual(link.x + link.width + 0.5);
});

test("a screen's page: its title, state and facts, then why it needs you, then its actions in one row (B3)", async () => {
  await page.goto(`/screens/${first}`);
  await hydrated(page);
  const facts = (await page.getByText(/^Landscape · No group · America\/New York/).boundingBox())!;
  const why = (await page.getByText('Nothing is published to it yet.').boundingBox())!;
  const tops = async (names: string[]) => Promise.all(names.map(async (name) => (await page.getByRole('button', { name, exact: true }).boundingBox())!.y));
  // The facts under the title, before anything to press; the actions in one row under why.
  expect(facts.y + facts.height).toBeLessThanOrEqual(why.y);
  const row = await tops(['Play on this screen…', 'Take over this screen…', 'Screen']);
  expect(new Set(row).size).toBe(1);
  expect(row[0]).toBeGreaterThan(why.y + why.height);
  // On a phone: Play and the menu, one row, Take over in the menu.
  await page.setViewportSize({ width: 390, height: 844 });
  expect(new Set(await tops(['Play on this screen…', 'Screen'])).size).toBe(1);
  await expect(page.getByRole('button', { name: 'Take over this screen…' })).toBeHidden();
  await page.getByRole('button', { name: 'Screen', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Take over this screen…' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("the Screens toolbar's controls share one edge and one depth: none (B5)", async () => {
  await page.goto('/screens');
  await hydrated(page);
  const controls = [
    page.getByRole('searchbox', { name: 'Search screens' }),
    page.getByRole('combobox', { name: 'Status' }),
    page.getByRole('button', { name: 'Filter', exact: true }),
    page.getByRole('radiogroup', { name: 'View' }),
    page.getByRole('button', { name: 'More', exact: true }),
  ];
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.classList.toggle('dark', t === 'dark'), theme);
    const looks = await Promise.all(
      controls.map((c) => c.evaluate((el) => ({ edge: getComputedStyle(el).borderTopColor, depth: getComputedStyle(el).boxShadow }))),
    );
    expect(new Set(looks.map((l) => l.edge)).size, theme).toBe(1);
    expect(looks.map((l) => l.depth)).toEqual(looks.map(() => 'none'));
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
});

test("a spot's form gives every label one style, its name's, duration's and a list's rows' too, and its sections sentence-case headings (B7, #702)", async () => {
  await newSpot(page, 'Menu Board', 'Lunch specials');
  const labels = page.getByRole('form', { name: 'Spot fields' }).locator('label');
  // The form's own fields and a list row's.
  await page.getByRole('button', { name: 'Add a row' }).click();
  await expect(page.getByRole('button', { name: 'Remove row 1 of Items' })).toBeVisible();
  const styles = await labels.evaluateAll((els) => els.map((el) => `${getComputedStyle(el).fontSize} ${getComputedStyle(el).fontWeight}`));
  expect(styles.length).toBeGreaterThan(3);
  expect(new Set(styles)).toEqual(new Set([styles[0]]));
  const content = page.getByRole('group', { name: 'Content' });
  expect(
    await content
      .locator('legend')
      .first()
      .evaluate((l) => getComputedStyle(l).textTransform),
  ).toBe('none');
});

/** The colour of `el`'s edge as hex: its bottom border, else its own ring, else its ::after's, else none. */
const edgeOf = (el: Locator) =>
  el.evaluate((e) => {
    const hex = (rgb: string) =>
      `#${(rgb.match(/\d+/g) ?? [])
        .slice(0, 3)
        .map((n) => Number(n).toString(16).padStart(2, '0'))
        .join('')}`;
    const own = getComputedStyle(e);
    // Tailwind's ring is one layer of several, the others transparent.
    const ring = (shadow: string) => shadow.match(/rgba?\([^)]*\)/g)?.find((c) => !/,\s*0\)$/.test(c));
    const edge = own.borderBottomWidth !== '0px' ? own.borderBottomColor : (ring(own.boxShadow) ?? ring(getComputedStyle(e, '::after').boxShadow));
    return edge ? hex(edge) : 'none';
  });

test("in the dark theme a screen's thumbnail has an edge against its card, on a tile, a row and its page (B9)", async () => {
  await page.goto('/screens');
  await hydrated(page);
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const card = await page
    .getByRole('main')
    .getByRole('listitem')
    .first()
    .evaluate((li) => getComputedStyle(li).backgroundColor);
  const cardHex = `#${(card.match(/\d+/g) ?? [])
    .slice(0, 3)
    .map((n) => Number(n).toString(16).padStart(2, '0'))
    .join('')}`;
  const tile = page.getByRole('main').getByRole('img', { name: 'Nothing published yet' }).first();
  await page.goto('/screens?view=table');
  await hydrated(page);
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const rowEdge = await edgeOf(page.getByRole('table').getByRole('img').first());
  await page.goto(`/screens/${first}`);
  await hydrated(page);
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const pageEdge = await edgeOf(page.getByRole('img', { name: 'Nothing published yet' }).locator('..'));
  await page.goto('/screens');
  await hydrated(page);
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const tileEdge = await edgeOf(tile);
  for (const [where, edge] of Object.entries({ tile: tileEdge, row: rowEdge, page: pageEdge })) {
    expect(edge, where).not.toBe('none');
    expect(contrastRatio(edge, cardHex), where).toBeGreaterThanOrEqual(1.5);
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
});

test('Settings, General: two cards, not one per field, and how changes save said by the title, above them (B10)', async () => {
  await page.goto('/settings/general');
  await hydrated(page);
  const cards = page.getByRole('main').locator('form').getByRole('region');
  await expect(cards).toHaveText([/^Organization/, /^New screens/]);
  const note = (await page.getByText('Changes save as you make them.').boundingBox())!;
  expect(note.y + note.height).toBeLessThanOrEqual((await cards.first().boundingBox())!.y);
});

test("a screen's Versions: every value at its name's size, words in sans and the version alone in mono (C4)", async () => {
  await page.goto(`/screens/${first}`);
  await hydrated(page);
  const versions = page.getByRole('region', { name: 'Versions' });
  const look = (el: Element) => ({ size: getComputedStyle(el).fontSize, mono: /mono/i.test(getComputedStyle(el).fontFamily) });
  const names = await versions.locator('dt').evaluateAll((els) => els.map((el) => getComputedStyle(el).fontSize));
  const values = await versions.locator('dd').evaluateAll((els) => els.map((el) => getComputedStyle(el).fontSize));
  expect(new Set([...names, ...values]).size).toBe(1);
  expect(await versions.locator('dd').first().evaluate(look)).toEqual({ size: names[0], mono: false });
  await expect(versions.locator('dd').first()).toHaveText('none');
  expect(await versions.getByText('0.0.0-e2e', { exact: true }).evaluate(look)).toEqual({ size: names[0], mono: true });
});

test('at 1440 px with the sidebar open, the Screens table fits long names, each on two lines at most (#674, review of #687)', async () => {
  await page.goto('/screens?view=table');
  await hydrated(page);
  const frame = page.getByRole('table').locator('xpath=..');
  await expect.poll(() => frame.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await expect(page.getByRole('columnheader', { name: 'Last heard' })).toBeInViewport({ ratio: 1 });
  const lines = await page
    .getByRole('rowheader')
    .getByRole('link')
    .evaluateAll((links) => links.map((a) => Math.round(a.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(a).lineHeight))));
  expect(lines).toHaveLength(NAMES.length);
  for (const n of lines) expect(n).toBeLessThanOrEqual(2);
});

// Follow-ups from #700's review (#702), on an org of ten screens whose names differ only at the end, and a label with ten
// values, so the Filter menu's values have a search.
test.describe('ten screens that start alike', () => {
  let ferry: Page;
  const FERRY = Array.from({ length: 10 }, (_, i) => `Ferry Terminal Departures Hall Screen East Wing Number ${i + 1}`);

  test.beforeAll(async ({ browser }) => {
    ferry = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    await signInAs(ferry, `e2e-ux-audit-ferry-${Date.now()}@example.com`, '192.0.2.92');
    await createOrg(ferry, 'Breakwater Ferries', '192.0.2.92');
    for (const [i, name] of FERRY.entries()) {
      const start = await ferry.request.post(`${DEVICE}/pair/start`, { headers: { 'cf-connecting-ip': '192.0.2.93' } });
      expect(start.status()).toBe(200);
      const { code } = (await start.json()) as { code: string };
      const labels = { region: i % 2 ? 'south' : 'north', aisle: `A${i + 1}` };
      await tool(ferry, 'claim_screen', { code, name, timezone: 'America/New_York', orientation: 'landscape', labels });
    }
  });

  test.afterAll(() => ferry.context().close());

  test("the Screens table keeps each name's last word in sight, and still fits at 1440 px with the sidebar open", async () => {
    await ferry.goto('/screens?view=table');
    await hydrated(ferry);
    const frame = ferry.getByRole('table').locator('xpath=..');
    await expect.poll(() => frame.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
    await expect(ferry.getByRole('columnheader', { name: 'Last heard' })).toBeInViewport({ ratio: 1 });
    for (const name of FERRY) await expect(ferry.getByRole('rowheader').getByRole('link', { name, exact: true })).toBeVisible();
    // Where each name's last word is drawn: inside its link's box, not on a line the cut hides.
    const ends = await ferry
      .getByRole('rowheader')
      .getByRole('link')
      .evaluateAll((links) =>
        links.map((a) => {
          const walker = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
          let last: Text | null = null;
          while (walker.nextNode()) if (walker.currentNode instanceof Text && walker.currentNode.data.trim()) last = walker.currentNode;
          const text = last!.data.trimEnd();
          const range = document.createRange();
          range.setStart(last!, text.lastIndexOf(' ') + 1);
          range.setEnd(last!, text.length);
          const word = range.getBoundingClientRect();
          const box = a.getBoundingClientRect();
          return { word: range.toString(), inside: word.bottom <= box.bottom + 0.5 && word.right <= box.right + 0.5 && word.width > 0 };
        }),
      );
    expect(ends).toEqual(FERRY.toSorted((x, y) => x.localeCompare(y, undefined, { numeric: true })).map((n) => ({ word: n.split(' ').at(-1), inside: true })));
  });

  test("unticking a chip's last value in its own menu moves focus to the next chip, as its × does, else to the search", async () => {
    await ferry.goto('/screens?l=region:north;aisle:A1');
    await hydrated(ferry);
    const chips = ferry.getByRole('list', { name: 'Filters' });
    await chips.getByRole('button', { name: 'region: north' }).click();
    await ferry.getByRole('menuitemcheckbox', { name: /^north/ }).click();
    await expect(chips.getByText('region: north')).toHaveCount(0);
    await expect(chips.getByRole('button', { name: 'Remove filter aisle' })).toBeFocused();
    await chips.getByRole('button', { name: 'aisle: A1' }).click();
    await ferry.getByRole('menuitemcheckbox', { name: /^A1 / }).click();
    await expect(ferry.getByRole('list', { name: 'Filters' })).toHaveCount(0);
    await expect(ferry.getByRole('searchbox', { name: 'Search screens' })).toBeFocused();
  });

  test("at 390 px a key's values open in the Filters sheet, under the key, on the screen, with a search over ten values", async () => {
    // Each layer once the one above it has gone: the menu while it fades still takes an Escape.
    const closeSheet = async () => {
      await ferry.keyboard.press('Escape');
      await expect(ferry.getByRole('menu')).toHaveCount(0);
      await ferry.keyboard.press('Escape');
      await expect(ferry.getByRole('dialog')).toHaveCount(0);
    };
    await ferry.setViewportSize({ width: 390, height: 844 });
    await ferry.goto('/screens');
    await hydrated(ferry);
    await ferry.getByRole('button', { name: 'Filters', exact: true }).click();
    await ferry.getByRole('dialog', { name: 'Filters' }).getByRole('button', { name: 'Filter', exact: true }).click();
    await ferry.getByRole('menuitem', { name: 'aisle' }).click();
    await expect(ferry.getByRole('menuitem', { name: 'aisle' })).toHaveAttribute('aria-expanded', 'true');
    const values = ferry.getByRole('menuitemcheckbox');
    await expect(values).toHaveCount(10);
    // Under the key and inside the screen: a menu beside it ran 16 px off the left edge.
    const key = (await ferry.getByRole('menuitem', { name: 'aisle' }).boundingBox())!;
    const boxes = await values.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
    for (const box of boxes) expect([box.top >= key.y + key.height, box.left >= key.x, box.right <= 390], JSON.stringify(box)).toEqual([true, true, true]);
    // Ten values have a search; ticking from it keeps one chip per key, a value added to it.
    await ferry.getByRole('searchbox', { name: 'Search aisle values' }).fill('1');
    await expect(values).toHaveText([/^A1 /, /^A10 /]);
    await values.first().click();
    await values.last().click();
    await expect(values.last()).toBeChecked();
    await closeSheet();
    await expect(ferry.getByRole('list', { name: 'Filters' }).getByRole('listitem')).toHaveText([/^aisle: A1, A10/]);
    // A key with two values has none.
    await ferry.getByRole('button', { name: 'Filters', exact: true }).click();
    await ferry.getByRole('dialog', { name: 'Filters' }).getByRole('button', { name: 'Filter', exact: true }).click();
    await ferry.getByRole('menuitem', { name: 'region' }).click();
    await expect(values).toHaveCount(2);
    await expect(ferry.getByRole('searchbox', { name: 'Search region values' })).toHaveCount(0);
    await closeSheet();
    await ferry.setViewportSize({ width: 1440, height: 900 });
  });

  test("on a desktop a key's menu of ten values has the search too, and a letter typed on a value goes to it", async () => {
    await ferry.goto('/screens');
    await hydrated(ferry);
    await ferry.getByRole('button', { name: 'Filter', exact: true }).click();
    await ferry.getByRole('menuitem', { name: 'aisle' }).press('ArrowRight');
    const values = ferry.getByRole('menuitemcheckbox');
    await expect(values.first()).toBeFocused();
    await ferry.keyboard.press('9');
    const search = ferry.getByRole('searchbox', { name: 'Search aisle values' });
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('9');
    await expect(values).toHaveText([/^A9 /]);
    await ferry.keyboard.press('Escape');
    await expect(ferry.getByRole('menu')).toHaveCount(0);
  });
});
