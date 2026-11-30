import { expect, test, type Page } from '@playwright/test';
import { createOrg, hydrated, signInAs, tool } from './helpers';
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
    const sync = await page.request.post(`${DEVICE}/sync`, {
      headers: { authorization: `Bearer ${credential}` },
      data: {
        seq: 0,
        epoch: 'e2e',
        player: { version: '0.0.0-e2e', manifestSchemas: [2], protocols: [1, 2] },
        manifest: { filesMissing: 0 },
        display: { on: true },
        deviceTime: new Date().toISOString(),
        clock: { offsetMs: 0, trusted: true },
        playCounts: [],
        snapshots: {},
      },
    });
    expect(sync.status()).toBe(200);
  }
});

test.afterAll(() => page.context().close());

/** The right edge of `name`'s box. */
const rightOf = async (page: Page, name: string) => (await page.getByRole('button', { name, exact: true }).boundingBox())!;

test("the sidebar's search and agent buttons stay inside its padding, as its links do (B1)", async () => {
  await page.goto('/screens');
  await hydrated(page);
  const link = (await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Screens/ }).boundingBox())!;
  const agent = await rightOf(page, 'Ask the agent');
  expect(agent.x + agent.width).toBeLessThanOrEqual(link.x + link.width + 0.5);
});
