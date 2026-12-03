/**
 * Google Calendar (#87): a Google account's calendars and room calendars as `ical` sources, for
 * the Agenda and Room status templates. Read-only: the calendar list and events, nothing else.
 *
 * Checked against Google's documentation on 2026-12-02: Calendar API v3 (Events: list,
 * CalendarList: list and get, the Events resource, "Synchronize resources efficiently", "Manage
 * quotas"), "Choose Google Calendar API scopes", "Using OAuth 2.0 for Web Server Applications", and
 * the discovery document at accounts.google.com/.well-known/openid-configuration (client_secret_basic
 * and S256 PKCE supported). Each poll reads the window from now to the horizon whole: Events: list's
 * `syncToken` cannot be combined with `timeMin` or `timeMax`, so incremental sync would mean holding
 * every future instance of every series, and a calendar's snapshot changes with the time anyway.
 * One request a calendar a poll is far inside the quotas (600 a minute per user, 10,000 per project).
 */
import { GOOGLE_EVENT_FIELDS, googleCalendarFeed, LIMITS } from '@signforge/feeds';
import { type Grant, ProviderError, type ProviderAdapter, type ProviderFetch } from './adapter';
import { oauth2 } from './oauth';

const API = 'https://www.googleapis.com/calendar/v3';
/** The narrowest pair that lists the calendars and reads their events. */
export const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.readonly',
] as const;
const DAY_MS = 86_400_000;
/** The events a read asks for: ordered by start, more than a snapshot keeps (25) after the skipped ones. */
const PAGE = 250;
/** Calendar list pages read: 1,000 calendars. */
const MAX_LIST_PAGES = 4;
const ROOM = /@resource\.calendar\.google\.com$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

async function getJson(http: ProviderFetch, grant: Grant, url: string): Promise<Record<string, unknown>> {
  const res = await http(url, { headers: { authorization: `Bearer ${grant.accessToken}`, accept: 'application/json' } });
  if (res.status === 401) {
    await res.body?.cancel();
    throw new ProviderError('unauthorized', 'Google refused the access token');
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new ProviderError('http-status', `Google answered ${res.status}`);
  }
  const body: unknown = await res.json().catch(() => undefined);
  if (!isObject(body)) throw new ProviderError('malformed', 'Google did not answer with a JSON object');
  return body;
}

/** The adapter, or none where the deployment has no Google OAuth client for it. */
export function googleCalendar(env: Pick<Env, 'GOOGLE_CALENDAR_CLIENT_ID' | 'GOOGLE_CALENDAR_CLIENT_SECRET'>): ProviderAdapter | undefined {
  if (!env.GOOGLE_CALENDAR_CLIENT_ID || !env.GOOGLE_CALENDAR_CLIENT_SECRET) return undefined;
  const client = oauth2({
    authorizeEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    revokeEndpoint: 'https://oauth2.googleapis.com/revoke',
    clientId: env.GOOGLE_CALENDAR_CLIENT_ID,
    clientSecret: env.GOOGLE_CALENDAR_CLIENT_SECRET,
    scopes: GOOGLE_CALENDAR_SCOPES,
    // A refresh token, on every connect: Google issues one only with offline access, and again only when consent is asked again.
    authorizeParams: { access_type: 'offline', prompt: 'consent' },
  });
  return {
    provider: 'google-calendar',
    hosts: ['oauth2.googleapis.com', 'www.googleapis.com'],
    format: 'ical',
    authorizeUrl: client.authorizeUrl,
    refresh: client.refresh,
    revoke: client.revoke,

    async exchange(a, http, now) {
      const { grant, scopes } = await client.exchange(a, http, now);
      // Google's consent screen lets a person untick a scope; without both, the setup could not list or read.
      if (!GOOGLE_CALENDAR_SCOPES.every((s) => scopes.includes(s))) {
        await client.revoke(grant, http).catch(() => undefined);
        throw new ProviderError('scope', 'the account did not grant both calendar scopes');
      }
      // The primary calendar's id is the account's address: the one thing shown of it. Google issued the grant already,
      // so a lookup that fails revokes it, as a missing scope does.
      try {
        const { id } = await getJson(http, grant, `${API}/users/me/calendarList/primary?fields=id`);
        if (typeof id !== 'string' || !id) throw new ProviderError('malformed', "Google's answer named no primary calendar");
        return { grant, scopes, account: id, externalId: null };
      } catch (e) {
        await client.revoke(grant, http).catch(() => undefined);
        throw e;
      }
    },

    async resources(grant, http) {
      const out = [];
      let pageToken: string | undefined;
      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const url = new URL(`${API}/users/me/calendarList`);
        // Free/busy only shows no events: a room shared that way needs reader access first.
        url.searchParams.set('minAccessRole', 'reader');
        url.searchParams.set('maxResults', '250');
        url.searchParams.set('fields', 'items(id,summary,summaryOverride,primary),nextPageToken');
        if (pageToken) url.searchParams.set('pageToken', pageToken);
        const body = await getJson(http, grant, url.href);
        for (const item of Array.isArray(body.items) ? body.items : []) {
          if (!isObject(item) || typeof item.id !== 'string') continue;
          const name = [item.summaryOverride, item.summary].find((n) => typeof n === 'string' && n.trim());
          out.push({
            id: item.id,
            name: typeof name === 'string' ? name.trim() : item.id,
            kind: item.primary === true ? 'Your calendar' : ROOM.test(item.id) ? 'Room' : 'Shared calendar',
          });
        }
        pageToken = typeof body.nextPageToken === 'string' ? body.nextPageToken : undefined;
        if (!pageToken) break;
      }
      return out;
    },

    async fetch(calendarId, grant, http, { now, horizonDays }) {
      const options = { now: new Date(now), ...(horizonDays ? { horizonDays } : {}) };
      const url = new URL(`${API}/calendars/${encodeURIComponent(calendarId)}/events`);
      url.searchParams.set('timeMin', new Date(now).toISOString());
      url.searchParams.set('timeMax', new Date(now + (horizonDays ?? LIMITS.horizonDays) * DAY_MS).toISOString());
      // Recurring events as their instances within the window, soonest first.
      url.searchParams.set('singleEvents', 'true');
      url.searchParams.set('orderBy', 'startTime');
      url.searchParams.set('maxResults', String(PAGE));
      // Meetings and bookings; not working locations, out-of-office, focus time or birthdays.
      url.searchParams.set('eventTypes', 'default');
      url.searchParams.set('fields', GOOGLE_EVENT_FIELDS);
      const body = await getJson(http, grant, url.href);
      const { feed, counts } = googleCalendarFeed(Array.isArray(body.items) ? body.items : [], options);
      return { data: feed, counts: { ...counts } };
    },
  };
}
