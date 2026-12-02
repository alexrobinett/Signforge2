/**
 * A fake Google Calendar for the connector's tests (#87): Google's OAuth endpoints and the parts of
 * Calendar API v3 the adapter reads (CalendarList: get and list, Events: list), answered in memory on
 * Google's own hosts, with the real adapter (src/connectors/google-calendar.ts) pointed at it. Events:
 * list expands a recurring event into its instances only with `singleEvents`, keeps those ending
 * after `timeMin` and starting before `timeMax`, and answers every field whatever the `fields` mask
 * asks (descriptions, addresses), so the tests show what SignForge keeps, not what Google trims.
 */
import { GOOGLE_CALENDAR_SCOPES, googleCalendar } from '../src/connectors/google-calendar';
import { FAKE_CLIENT, fakeProvider } from './fake-provider';

const DAY_MS = 86_400_000;

export interface FakeEvent {
  id: string;
  summary: string;
  description?: string;
  location?: string;
  visibility?: 'default' | 'public' | 'private' | 'confidential';
  status?: 'confirmed' | 'tentative' | 'cancelled';
  start: number;
  end: number;
  organizer?: { displayName?: string; email: string };
  attendees?: { email: string; self?: boolean; responseStatus: 'accepted' | 'declined' | 'needsAction' | 'tentative'; resource?: boolean }[];
  /** A weekly series from `start`, with no end. */
  weekly?: boolean;
}

export interface FakeCalendar {
  id: string;
  summary: string;
  accessRole: 'freeBusyReader' | 'reader' | 'writer' | 'owner';
  primary?: boolean;
  events: FakeEvent[];
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const dateTime = (ms: number) => ({ dateTime: new Date(ms).toISOString(), timeZone: 'UTC' });
const ROLES = ['freeBusyReader', 'reader', 'writer', 'owner'];

export function fakeGoogle() {
  const calendars = new Map<string, FakeCalendar>();
  /** Every Events: list request's query, for the tests to look at. */
  const eventReads: URLSearchParams[] = [];
  const listReads: URLSearchParams[] = [];

  const api = (url: URL, account: string): Response | undefined => {
    const p = url.searchParams;
    // An empty account stands for an answer with no id, and `unavailable` for Google failing the lookup.
    if (url.pathname === '/calendar/v3/users/me/calendarList/primary')
      return account === 'unavailable' ? json({ error: { code: 503 } }, 503) : json(account ? { id: account } : {});
    if (url.pathname === '/calendar/v3/users/me/calendarList') {
      listReads.push(p);
      const min = ROLES.indexOf(p.get('minAccessRole') ?? 'freeBusyReader');
      const items = [...calendars.values()].filter((c) => ROLES.indexOf(c.accessRole) >= min);
      return json({ items: items.map(({ id, summary, accessRole, primary }) => ({ id, summary, accessRole, ...(primary ? { primary } : {}) })) });
    }
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(url.pathname);
    const calendar = m?.[1] ? calendars.get(decodeURIComponent(m[1])) : undefined;
    if (!calendar) return undefined;
    eventReads.push(p);
    if (p.has('orderBy') && p.get('singleEvents') !== 'true') return json({ error: { code: 400, message: 'orderBy startTime needs singleEvents' } }, 400);
    const min = p.has('timeMin') ? Date.parse(p.get('timeMin') ?? '') : -Infinity;
    const max = p.has('timeMax') ? Date.parse(p.get('timeMax') ?? '') : Infinity;
    const instances = calendar.events.flatMap((e) => {
      if (!e.weekly || p.get('singleEvents') !== 'true') return [e];
      const out: FakeEvent[] = [];
      for (let k = 0, s = e.start; s < max; k++, s += 7 * DAY_MS)
        out.push({ ...e, id: `${e.id}_${k}`, weekly: undefined, start: s, end: e.end + k * 7 * DAY_MS });
      return out;
    });
    const items = instances
      .filter((e) => e.end > min && e.start < max && (e.status !== 'cancelled' || p.get('showDeleted') === 'true'))
      .sort((a, b) => a.start - b.start)
      .map(({ start, end, weekly, ...e }) => ({ ...e, start: dateTime(start), end: dateTime(end), ...(weekly ? { recurrence: ['RRULE:FREQ=WEEKLY'] } : {}) }));
    return json({ kind: 'calendar#events', items });
  };

  const provider = fakeProvider({
    hosts: { authorize: 'accounts.google.com', auth: 'oauth2.googleapis.com', api: 'www.googleapis.com' },
    scope: GOOGLE_CALENDAR_SCOPES.join(' '),
    api,
  });
  const adapter = googleCalendar({ GOOGLE_CALENDAR_CLIENT_ID: FAKE_CLIENT.id, GOOGLE_CALENDAR_CLIENT_SECRET: FAKE_CLIENT.secret });
  if (!adapter) throw new Error('the Google Calendar adapter needs a client id and secret');
  return { ...provider, adapter, calendars, eventReads, listReads };
}
