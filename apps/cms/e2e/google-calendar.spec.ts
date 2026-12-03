// Google Calendar's setup (#87, canvas board IntegrationGCal). The run's API offers the connector
// (global-setup.ts gives it a client id) but cannot reach Google: the account is put in the run's
// D1 as a callback would leave it, and the two reads that ask Google (the calendar list and a
// test read) are answered here as the API would answer them. The sources Finish makes are real.
import { expect, test, type Page } from '@playwright/test';
import { axe, createOrg, d1, hydrated, shots, signInAs, tool } from './helpers';

/** This spec's own client address, so its sign-ins have their own rate limits. */
const ADDRESS = '198.51.100.87';
const ROOM = 'c_room4b@resource.calendar.google.com';
const BREAK = 'c_break@resource.calendar.google.com';

const CALENDARS = [
  { id: 'facilities@northside.example', name: 'Facilities', kind: 'Your calendar' },
  { id: ROOM, name: 'Room 4B', kind: 'Room' },
  { id: BREAK, name: 'Break room', kind: 'Room' },
];

/** A test read as the API answers it: private events already Booked, the declined one already gone. */
const read = (titles: string[], counts: Record<string, number>) => ({
  format: 'ical',
  data: {
    events: titles.map((title, i) => ({
      title,
      start: `2026-12-02T${String(10 + i).padStart(2, '0')}:30:00-05:00`,
      end: `2026-12-02T${String(11 + i).padStart(2, '0')}:15:00-05:00`,
      allDay: false,
      location: title === 'Booked' ? '' : 'Room 4B',
      organizer: '',
    })),
  },
  counts,
});

test.describe.configure({ mode: 'serial' });

let owner: Page;
let orgId: string;

test.beforeAll(async ({ browser }) => {
  owner = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  await signInAs(owner, `e2e-gcal-${Date.now()}@example.com`, ADDRESS);
  await createOrg(owner, 'Northside Calendars', ADDRESS);
  orgId = (await (await owner.request.get('/api/session')).json()).organization.id;
});

test.afterAll(() => owner.context().close());

test('signing in asks Google for read-only calendar access, offline, with PKCE', async () => {
  await owner.goto('/integrations');
  await hydrated(owner);
  await shots(owner, 'gcal-0-integrations');
  await owner.getByRole('link', { name: 'Set up Google Calendar' }).click();
  await expect(owner.getByRole('heading', { name: 'Google Calendar', level: 1 })).toBeVisible();
  // The scope covers every calendar the account sees; only the picked ones are read.
  await expect(owner.getByText('See the events on all the calendars the account can see')).toBeVisible();
  await expect(owner.getByText('SignForge reads only the ones you choose next.', { exact: false })).toBeVisible();
  await hydrated(owner);
  await axe(owner);
  await shots(owner, 'gcal-1-sign-in');
  // Google's page is not reached in the run: where the browser is sent is what counts.
  const google = owner.waitForRequest((r) => r.url().startsWith('https://accounts.google.com/'));
  await owner.route('https://accounts.google.com/**', (route) => route.fulfill({ status: 200, body: 'Google' }));
  // A nickname given here is what everyone sees the account as (#726).
  await owner.getByLabel('Name for this account (optional)').fill('Front desk calendar');
  const started = owner.waitForRequest('**/api/tools/start_connection');
  await owner.getByRole('button', { name: 'Sign in with Google' }).click();
  expect((await started).postDataJSON()).toMatchObject({ provider: 'google-calendar', nickname: 'Front desk calendar' });
  const asked = new URL((await google).url()).searchParams;
  expect(Object.fromEntries(asked)).toMatchObject({
    scope: 'https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly',
    access_type: 'offline',
    prompt: 'consent',
    code_challenge_method: 'S256',
  });
  await owner.unroute('https://accounts.google.com/**');
});

test('picks calendars, shows how they fill the agenda, tests them, and adds one source each', async () => {
  test.setTimeout(120_000);
  const at = Date.now();
  const connectionId = `con_gcal_${at}`;
  // As the callback leaves a connection; its credentials are never read here, since the reads that would use them are answered below.
  await d1(
    `INSERT INTO connections (id, org_id, provider, nickname, account, scopes_json, status, created_by, created_at, updated_at) ` +
      `VALUES ('${connectionId}', '${orgId}', 'google-calendar', 'Front desk calendar', 'facilities@northside.example', '[]', 'active', 'e2e', ${at}, ${at})`,
  );
  await owner.route('**/api/tools/find_connection_resources', (route) => route.fulfill({ json: { resources: CALENDARS } }));
  await owner.route('**/api/tools/read_connection_resource', async (route) => {
    const { resource } = route.request().postDataJSON();
    await route.fulfill({
      json:
        resource === ROOM
          ? read(['Vendor review: dairy', 'Booked', 'Quarterly vendor review: produce and dairy'], { read: 4, shown: 3, private: 1, skipped: 1 })
          : read([], { read: 0, shown: 0, private: 0, skipped: 0 }),
    });
  });

  // Back from Google's consent, Integrations says who connected and goes on to the calendars.
  await owner.goto(`/integrations?connected=${connectionId}`);
  await hydrated(owner);
  await expect(owner.getByRole('status').filter({ hasText: 'Connected Front desk calendar at Google Calendar.' })).toBeVisible();
  await owner.getByRole('link', { name: 'Pick its calendars' }).click();
  await hydrated(owner);
  await expect(owner.getByText('Connected as Front desk calendar (facilities@northside.example)')).toBeVisible();
  await shots(owner, '726-gcal-connected-as');
  await owner.setViewportSize({ width: 390, height: 844 });
  await shots(owner, '726-gcal-connected-as-phone');
  await owner.setViewportSize({ width: 1440, height: 1000 });
  await owner.getByRole('button', { name: 'Continue' }).click();

  await expect(owner.getByRole('heading', { name: 'Pick calendars', level: 2 })).toBeVisible();
  await owner.getByRole('checkbox', { name: /Room 4B/ }).check();
  await owner.getByRole('checkbox', { name: /Break room/ }).check();
  await expect(owner.getByRole('listitem').filter({ hasText: 'Pick calendars' })).toContainText('2 picked');
  await axe(owner);
  await shots(owner, 'gcal-2-pick');
  await owner.getByRole('button', { name: 'Continue with 2 calendars' }).click();

  await expect(owner.getByRole('heading', { name: 'Match calendar fields to the agenda', level: 2 })).toBeVisible();
  await expect(owner.getByRole('table')).toContainText('Organiser’s display name, never an address');
  await expect(owner.getByText('Private events show as “Booked”.')).toBeVisible();
  await owner.getByRole('radio', { name: /The next 7 days/ }).check();
  await axe(owner);
  await shots(owner, 'gcal-3-fields');
  const tested = owner.waitForRequest((r) => r.url().endsWith('/api/tools/read_connection_resource'));
  await owner.getByRole('button', { name: 'Test with live data' }).click();
  expect((await tested).postDataJSON()).toMatchObject({ connectionId, horizonDays: 7 });

  await expect(owner.getByRole('heading', { name: 'Test with live data', level: 2 })).toBeVisible();
  const room = owner.getByRole('listitem').filter({ hasText: 'Room 4B' }).filter({ hasText: 'events' });
  await expect(room).toContainText('4 events, 1 private shown as Booked, 1 declined or cancelled skipped, 3 shown.');
  await expect(room).toContainText('Longest title: “Quarterly vendor review: produce and dairy”');
  await expect(owner.getByRole('listitem').filter({ hasText: 'Break room' }).last()).toContainText('No events in this time.');
  await expect(owner.getByRole('status').filter({ hasText: 'Read 2 calendars' })).toHaveText('Read 2 calendars: ready to add.');
  await axe(owner);
  await shots(owner, 'gcal-4-test');
  await owner.getByRole('button', { name: 'Looks right' }).click();

  await expect(owner.getByRole('heading', { name: 'How often to refresh', level: 2 })).toBeVisible();
  await expect(owner.getByRole('radio', { name: /^5 minutes/ })).toBeChecked();
  await axe(owner);
  await shots(owner, 'gcal-5-refresh');

  // With 9 of the org's 10 sources taken, Finish makes none of the 2 and says how many fit; with one deleted, both.
  const fillers = Array.from({ length: 9 }, (_, i) => `filler-${i}`);
  for (const id of fillers) await tool(owner, 'save_data_source', { id, name: id, format: 'json', feedUrl: `https://example.com/${id}.json` });
  await owner.getByRole('button', { name: 'Finish and add 2 calendars' }).click();
  await expect(owner.getByText('There is room for 1 more source: pick fewer calendars, or delete a source in Integrations.')).toBeVisible();
  await axe(owner);
  await shots(owner, 'gcal-5-full');
  expect((await tool(owner, 'list_data_sources', {})).dataSources).toHaveLength(9);
  await tool(owner, 'delete', { type: 'data_source', id: fillers[0] });
  await owner.getByRole('button', { name: 'Finish and add 2 calendars' }).click();

  // Back on Integrations, the two calendars are sources read through the account, as calendars.
  await expect(owner).toHaveURL(/\/integrations\?show=connected/);
  const { dataSources } = await tool(owner, 'list_data_sources', {});
  expect(dataSources.filter((s: { connectionId: string | null }) => s.connectionId === connectionId)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'Room 4B', format: 'ical', horizonDays: 7, refreshS: 300 }),
      expect.objectContaining({ name: 'Break room', format: 'ical', horizonDays: 7, refreshS: 300 }),
    ]),
  );
  await expect(owner.getByRole('link', { name: 'Add calendars from Google Calendar' })).toBeVisible();
  await axe(owner);
  await shots(owner, 'gcal-6-added');
});

test('fits a phone', async ({ browser }) => {
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await owner.context().storageState() })).newPage();
  await phone.goto('/integrations/google-calendar');
  await hydrated(phone);
  await expect(phone.getByRole('heading', { name: 'Google Calendar', level: 1 })).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shots(phone, 'gcal-phone-1');
  await phone.route('**/api/tools/find_connection_resources', (route) => route.fulfill({ json: { resources: CALENDARS } }));
  await phone.getByRole('button', { name: 'Continue' }).click();
  await phone.getByRole('checkbox', { name: /Room 4B/ }).check();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shots(phone, 'gcal-phone-2');
  await phone.getByRole('button', { name: 'Continue with 1 calendar' }).click();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shots(phone, 'gcal-phone-3');
  await phone.context().close();
});
