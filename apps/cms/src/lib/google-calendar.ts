/**
 * Google Calendar's setup (#87, canvas board IntegrationGCal): its steps, what each choice means,
 * and a calendar's test read in words. The API's connector reads the calendars; this page picks
 * them and makes one `ical` source of each, which the Agenda and Room status templates bind as
 * they bind an iCal link.
 */
import type { ToolOutput } from '@signforge/tools/outputs';

export const GOOGLE_CALENDAR = 'google-calendar';

/** A calendar the account can read, as `find_connection_resources` finds it. */
export type CalendarChoice = ToolOutput<'find_connection_resources'>['resources'][number];

/** What a test read gave: a calendar's events as its source would hold them, and its counts. */
export type CalendarRead = ToolOutput<'read_connection_resource'>;

/** Each step: its number, its name in the list of steps (`short` on a phone), and its heading. */
export const STEPS = [
  { n: 1, title: 'Sign in with Google', short: 'Account', heading: 'Sign in with Google' },
  { n: 2, title: 'Pick calendars', short: 'Calendars', heading: 'Pick calendars' },
  { n: 3, title: 'Match fields', short: 'Fields', heading: 'Match calendar fields to the agenda' },
  { n: 4, title: 'Test', short: 'Test', heading: 'Test with live data' },
  { n: 5, title: 'Refresh', short: 'Refresh', heading: 'How often to refresh' },
] as const;
export type Step = (typeof STEPS)[number]['n'];

/** How far ahead a calendar's events reach: its source's `horizonDays`. */
export const HORIZONS = [
  { days: 1, label: 'The next 24 hours', hint: 'For a room’s door: what is on now and next' },
  { days: 7, label: 'The next 7 days', hint: 'For a lobby agenda' },
  { days: 30, label: 'The next 30 days', hint: 'For events further ahead' },
] as const;
export type HorizonDays = (typeof HORIZONS)[number]['days'];

/**
 * How often the server reads the calendars: a source's `refreshS`. Five minutes is the poller's
 * floor (`MIN_REFRESH_S`), so the board's one-minute choice is not offered.
 */
export const REFRESHES = [
  { seconds: 300, label: '5 minutes', hint: 'Recommended' },
  { seconds: 900, label: '15 minutes', hint: 'For calendars that rarely change' },
] as const;
export type RefreshS = (typeof REFRESHES)[number]['seconds'];

/** Where each Agenda and Room status field comes from in Google Calendar, as the connector maps it. */
export const FIELD_MAP = [
  { field: 'Title', from: 'Event title', private: 'Booked' },
  { field: 'Starts / ends', from: 'Start and end time', private: 'Start and end time' },
  { field: 'Room', from: 'Event location', private: 'Nothing' },
  { field: 'Host', from: 'Organiser’s display name, never an address', private: 'Nothing' },
] as const;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The most data sources an organization has, as `save_data_source` holds it (packages/tools/src/data-sources.ts). */
const MAX_DATA_SOURCES = 10;

/**
 * Why `adding` more sources would not fit beside the `existing` ones, or undefined if they fit: Finish says so before
 * it makes any, rather than failing partway.
 */
export function overSourceCap(adding: number, existing: number): string | undefined {
  const free = Math.max(0, MAX_DATA_SOURCES - existing);
  if (adding <= free) return undefined;
  const room = free ? `There is room for ${plural(free, 'more source')}` : 'There is no room for another source';
  return `An organization has at most ${MAX_DATA_SOURCES} data sources. ${room}: pick fewer calendars, or delete a source in Integrations.`;
}

/** A test read in words: "7 events, 1 private shown as Booked, 1 declined or cancelled skipped, 6 shown." */
export function readWords({ counts }: Pick<CalendarRead, 'counts'>): string {
  const read = counts.read ?? 0;
  const shown = counts.shown ?? 0;
  const hidden = counts.private ?? 0;
  const skipped = counts.skipped ?? 0;
  if (!read) return 'No events in this time.';
  const parts = [plural(read, 'event')];
  if (hidden) parts.push(`${hidden} private shown as Booked`);
  if (skipped) parts.push(`${skipped} declined or cancelled skipped`);
  parts.push(`${shown} shown`);
  return `${parts.join(', ')}.`;
}

/** The test read's events, as a CalendarFeed holds them. The connector wrote the data, so only its shape is checked. */
export function eventsOf(read: Pick<CalendarRead, 'data'>): { title: string; start: string; allDay: boolean }[] {
  const data = read.data;
  if (typeof data !== 'object' || data === null || !('events' in data) || !Array.isArray(data.events)) return [];
  return data.events.flatMap((e: unknown) =>
    typeof e === 'object' && e !== null && 'title' in e && typeof e.title === 'string' && 'start' in e && typeof e.start === 'string'
      ? [{ title: e.title, start: e.start, allDay: 'allDay' in e && e.allDay === true }]
      : [],
  );
}

/** The longest title of the events, which the templates must fit; undefined for none. */
export function longestTitle(events: readonly { title: string }[]): string | undefined {
  const length = (t: string) => Array.from(t).length;
  let longest: string | undefined;
  for (const { title } of events) if (longest === undefined || length(title) > length(longest)) longest = title;
  return longest;
}
