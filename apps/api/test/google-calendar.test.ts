// Google Calendar (#87): the real adapter against a fake Google (test/fake-google.ts), through the
// real routes and the poller: connect with read-only scopes, pick calendars, poll a calendar into
// a CalendarFeed, private events as "Booked" with nothing else of them kept, shown or logged,
// declined and cancelled events skipped, recurring ones expanded within the horizon.
import { testScope } from '@signforge/db/testing';
import { env } from 'cloudflare:workers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GOOGLE_CALENDAR_SCOPES } from '../src/connectors/google-calendar';
import { pollDataSources } from '../src/data/poller';
import { Client, email, testApp } from './client';
import { type FakeEvent, fakeGoogle } from './fake-google';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ROOM = 'c_room4b@resource.calendar.google.com';
const google = fakeGoogle();
const connectors = { adapters: [google.adapter], fetch: google.fetch };
const owner = new Client(testApp({ connectors }));
let orgId: string;
let connectionId: string;
/** The poll's clock: half an hour before the access token runs out, so no refresh. */
let now: number;
const org = () => testScope(env.DB, orgId);

/** What a private event holds that must never leave the server. */
const SECRET = {
  summary: 'Disciplinary hearing: J. Smith',
  description: 'Bring the written warning',
  location: 'HR office, 3rd floor',
  organizer: { displayName: 'Head of People', email: 'people-head@northside.test' },
};
const console_: string[] = [];

const json = async (res: Response) => {
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return JSON.parse(text);
};

/** Through Google's consent page (the fake's) and back to the callback; returns where the browser lands. */
async function connect(scope?: string) {
  const { authorizeUrl } = await json(await owner.tool('start_connection', { provider: 'google-calendar' }));
  const back = google.consent(authorizeUrl, { account: 'facilities@northside.test', ...(scope ? { scope } : {}) });
  const res = await owner.get(`${back.pathname}${back.search}`);
  expect(res.status).toBe(303);
  return new URL(res.headers.get('location') ?? '', 'https://api.test');
}

beforeAll(async () => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args) => {
      console_.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : (JSON.stringify(a) ?? String(a)))).join(' '));
    });
  await owner.signIn(email('gcal-owner'));
  orgId = (await owner.createOrg('Northside Market')).id;
});

afterAll(() => vi.restoreAllMocks());

describe('connecting a Google account', () => {
  it('asks Google for offline, read-only access to the calendar list and events, with PKCE', async () => {
    const { authorizeUrl } = await json(await owner.tool('start_connection', { provider: 'google-calendar' }));
    const u = new URL(authorizeUrl);
    expect(`${u.origin}${u.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      response_type: 'code',
      scope: GOOGLE_CALENDAR_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      code_challenge_method: 'S256',
      redirect_uri: 'https://api.test/api/connections/callback',
    });
  });

  it('connects as the account whose primary calendar it is', async () => {
    const back = await connect();
    connectionId = back.searchParams.get('connected') ?? '';
    const { connections } = await json(await owner.tool('list_connections', {}));
    expect(connections).toEqual([
      expect.objectContaining({ id: connectionId, provider: 'google-calendar', account: 'facilities@northside.test', scopes: [...GOOGLE_CALENDAR_SCOPES] }),
    ]);
    // On a whole minute: a CalendarFeed's times are to the second.
    now = Math.floor((((await org().connections.get(connectionId))?.expiresAt ?? 0) - 30 * 60_000) / 60_000) * 60_000;
  });

  it('refuses an account that granted only one of the two scopes, and revokes what it granted', async () => {
    const live = google.liveRefreshTokens().length;
    const back = await connect(GOOGLE_CALENDAR_SCOPES[1]);
    expect(back.searchParams.get('connectionError')).toBeTruthy();
    expect(google.liveRefreshTokens()).toHaveLength(live);
    expect((await json(await owner.tool('list_connections', {}))).connections).toHaveLength(1);
  });

  it.for([
    ['names no primary calendar, rather than an account with no name', ''],
    ['fails the primary calendar lookup', 'unavailable'],
  ])('refuses an account when Google %s, and revokes what it granted', async ([, account]) => {
    const live = google.liveRefreshTokens().length;
    const { authorizeUrl } = await json(await owner.tool('start_connection', { provider: 'google-calendar' }));
    const back = google.consent(authorizeUrl, { account });
    const res = await owner.get(`${back.pathname}${back.search}`);
    expect(new URL(res.headers.get('location') ?? '', 'https://api.test').searchParams.get('connectionError')).toBeTruthy();
    expect(google.liveRefreshTokens()).toHaveLength(live);
    expect((await json(await owner.tool('list_connections', {}))).connections).toHaveLength(1);
  });
});

describe('a Google calendar as an agenda source', () => {
  const event = (id: string, startH: number, lengthH: number, over: Partial<FakeEvent> = {}): FakeEvent => ({
    id,
    summary: id,
    location: 'Room 4B',
    organizer: { displayName: 'Dev Patel', email: 'dev@northside.test' },
    start: now + startH * HOUR,
    end: now + (startH + lengthH) * HOUR,
    ...over,
  });

  beforeAll(() => {
    google.calendars.set('facilities@northside.test', {
      id: 'facilities@northside.test',
      summary: 'Facilities',
      accessRole: 'owner',
      primary: true,
      events: [],
    });
    google.calendars.set('c_lobby@resource.calendar.google.com', {
      id: 'c_lobby@resource.calendar.google.com',
      summary: 'Lobby',
      accessRole: 'freeBusyReader',
      events: [],
    });
    google.calendars.set(ROOM, {
      id: ROOM,
      summary: 'Room 4B',
      accessRole: 'reader',
      events: [
        event('Vendor review: dairy', 1, 1, { description: 'Agenda attached' }),
        event('private', 2, 1, { ...SECRET, visibility: 'private' }),
        event('Declined by the room', 3, 1, { attendees: [{ email: ROOM, self: true, resource: true, responseStatus: 'declined' }] }),
        event('Cancelled', 4, 1, { status: 'cancelled' }),
        // Began 10 weeks ago, weekly: its instances in the next 14 days only, the 5th hour of this week's and next week's.
        event('Weekly standup', 5 - 70 * 24, 0.5),
        event('Next month', 30 * 24, 1),
      ].map((e) => (e.id === 'Weekly standup' ? { ...e, weekly: true } : e)),
    });
  });

  it('lists the calendars the account can read events on, rooms named as rooms', async () => {
    const { resources } = await json(await owner.tool('find_connection_resources', { connectionId }));
    expect(resources).toEqual([
      { id: 'facilities@northside.test', name: 'Facilities', kind: 'Your calendar' },
      { id: ROOM, name: 'Room 4B', kind: 'Room' },
    ]);
    expect(google.listReads.at(-1)?.get('minAccessRole')).toBe('reader');
  });

  it('polls into a CalendarFeed: private as Booked, declined and cancelled skipped, a weekly series expanded within the horizon', async () => {
    await json(await owner.tool('save_data_source', { id: 'room-4b', name: 'Room 4B', format: 'ical', connectionId, resource: ROOM, horizonDays: 14 }));
    await pollDataSources(env, { now, connectors });
    expect(await org().dataSources.get('room-4b')).toMatchObject({ failures: 0, lastError: null });
    const feed = JSON.parse((await org().dataSources.snapshot('room-4b'))?.dataJson ?? 'null');
    const iso = (h: number) => new Date(now + h * HOUR).toISOString().replace('.000Z', '+00:00');
    expect(feed.events).toEqual([
      { title: 'Vendor review: dairy', start: iso(1), end: iso(2), allDay: false, location: 'Room 4B', organizer: 'Dev Patel' },
      { title: 'Booked', start: iso(2), end: iso(3), allDay: false, location: '', organizer: '' },
      { title: 'Weekly standup', start: iso(5), end: iso(5.5), allDay: false, location: 'Room 4B', organizer: 'Dev Patel' },
      { title: 'Weekly standup', start: iso(5 + 7 * 24), end: iso(5.5 + 7 * 24), allDay: false, location: 'Room 4B', organizer: 'Dev Patel' },
    ]);
    // Asked for the window as single instances, soonest first, and never for a description or an address.
    const asked = google.eventReads.at(-1);
    expect(Object.fromEntries(asked ?? [])).toMatchObject({
      singleEvents: 'true',
      orderBy: 'startTime',
      timeMin: new Date(now).toISOString(),
      timeMax: new Date(now + 14 * DAY).toISOString(),
      eventTypes: 'default',
    });
    expect(asked?.get('fields')).not.toMatch(/description|email|nextPageToken/);
  });

  it('refuses a resource of . or .., which would leave the calendar path', async () => {
    for (const resource of ['.', '..', ' .. ']) {
      const res = await owner.tool('read_connection_resource', { connectionId, resource });
      expect(res.status, resource).toBe(400);
    }
  });

  it('reads a calendar now for the setup, with what it skipped, storing nothing', async () => {
    const before = await org().dataSources.list();
    const read = await json(await owner.tool('read_connection_resource', { connectionId, resource: ROOM, horizonDays: 1 }));
    expect(read).toMatchObject({ format: 'ical', counts: { read: 4, shown: 3, private: 1, skipped: 1 } });
    expect(read.data.events.map((e: { title: string }) => e.title)).toEqual(['Vendor review: dairy', 'Booked', 'Weekly standup']);
    expect(await org().dataSources.list()).toEqual(before);
  });

  it("never stores, shows or logs a private event's title, description, place or organiser, nor a token", async () => {
    const shown = JSON.stringify([
      await org().dataSources.snapshot('room-4b'),
      await json(await owner.tool('list_data_sources', {})),
      await json(await owner.tool('get_data_source', { dataSourceId: 'room-4b' })),
      await json(await owner.tool('read_connection_resource', { connectionId, resource: ROOM })),
      await json(await owner.tool('list_connections', {})),
      await org().auditLog.list({ limit: 500 }),
      await org().connections.list(),
      console_,
    ]);
    for (const secret of [SECRET.summary, SECRET.description, SECRET.location, SECRET.organizer.displayName, SECRET.organizer.email, 'Agenda attached'])
      expect(shown, secret).not.toContain(secret);
    for (const token of google.issuedTokens()) expect(shown, 'a token leaked').not.toContain(token);
  });
});
