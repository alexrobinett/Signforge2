import type { CalendarFeed } from '@signforge/contract';
import { LIMITS } from './errors';
import { isIanaZone, isoInstant, wallToInstant } from './time';

type CalendarEvent = CalendarFeed['events'][number];

/**
 * The fields of a Google Calendar event (Calendar API v3, Events resource) the conversion reads,
 * and the only ones the API asks Google for (its `fields` mask): never a description, an
 * attendee's address or the organiser's.
 */
export const GOOGLE_EVENT_FIELDS = 'items(status,visibility,summary,location,start,end,organizer/displayName,attendees(self,responseStatus)),nextPageToken';

export interface GoogleCalendarOptions {
  /** The moment the events are read at. Events that have ended by then are dropped. */
  now: Date;
  horizonDays?: number;
  maxEvents?: number;
}

/** What one read came to, for the setup's test: the events Google gave, those shown, the private ones among them, and those skipped. */
export interface GoogleCalendarCounts {
  read: number;
  shown: number;
  private: number;
  /** Declined by the calendar's own account, or cancelled. */
  skipped: number;
}

/** The text a private event shows instead of its title. */
export const PRIVATE_TITLE = 'Booked';

const DAY_MS = 86_400_000;
/** An all-day event lasts until its end date begins in the last time zone to reach it, UTC-12 (as ./ical.ts). */
const LAST_ZONE_MS = 12 * 3_600_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const text = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;

type When = { allDay: true; date: string; ms: number } | { allDay: false; ms: number; offsetMs: number };

/** An event's `start` or `end`: a date for an all-day event, else a date-time with its offset or, failing one, its IANA zone. */
function when(v: unknown): When | undefined {
  if (!isObject(v)) return undefined;
  if (typeof v.date === 'string') {
    const d = DATE.exec(v.date);
    return d ? { allDay: true, date: v.date, ms: Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3])) } : undefined;
  }
  const t = typeof v.dateTime === 'string' ? DATE_TIME.exec(v.dateTime) : null;
  if (!t) return undefined;
  const [, year, month, day, hour, minute, second, offset] = t;
  const wall = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  if (offset) {
    const offsetMs = offset === 'Z' ? 0 : (offset[0] === '-' ? -1 : 1) * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6))) * 60_000;
    return { allDay: false, ms: wall - offsetMs, offsetMs };
  }
  const zone = typeof v.timeZone === 'string' && isIanaZone(v.timeZone) ? v.timeZone : undefined;
  if (!zone) return undefined;
  const ms = wallToInstant(
    { year: Number(year), month: Number(month), day: Number(day), hour: Number(hour), minute: Number(minute), second: Number(second) },
    zone,
  );
  return { allDay: false, ms, offsetMs: wall - ms };
}

/** The organiser's display name, never an address: a name holding an `@` is `''` (the contract's rule, as ./ical.ts keeps it). */
function organizerOf(v: unknown): string {
  const name = isObject(v) ? text(v.displayName) : '';
  return name.normalize('NFKC').includes('@') ? '' : name;
}

/**
 * A Google calendar's events (the `items` of Events: list, read with `singleEvents`, so a recurring
 * event comes as its instances) as a CalendarFeed: those not over by `now` that start within the
 * horizon, soonest first. A cancelled event, and one the calendar's own account declined, is
 * skipped. An event that is not `default` or `public` (private, confidential) shows as "Booked" with its time alone: its title,
 * place and organiser are dropped here, before anything is stored or sent.
 */
export function googleCalendarFeed(items: readonly unknown[], options: GoogleCalendarOptions): { feed: CalendarFeed; counts: GoogleCalendarCounts } {
  const { horizonDays, maxEvents } = { ...LIMITS, ...options };
  const nowMs = options.now.getTime();
  const endMs = nowMs + horizonDays * DAY_MS;
  const counts: GoogleCalendarCounts = { read: items.length, shown: 0, private: 0, skipped: 0 };
  const out: (CalendarEvent & { sortMs: number })[] = [];
  for (const item of items) {
    if (!isObject(item)) continue;
    const declined = Array.isArray(item.attendees) && item.attendees.some((a) => isObject(a) && a.self === true && a.responseStatus === 'declined');
    if (item.status === 'cancelled' || declined) {
      counts.skipped++;
      continue;
    }
    const start = when(item.start);
    const end = when(item.end);
    // One broken event does not lose the rest of the calendar.
    if (!start || !end || start.allDay !== end.allDay) continue;
    const overMs = end.allDay ? end.ms + LAST_ZONE_MS : Math.max(end.ms, start.ms);
    if (overMs <= nowMs || start.ms >= endMs) continue;
    // An allow-list: a visibility Google adds later hides, not shows. Absent is `default`, which Google may leave out.
    const hidden = !(item.visibility === undefined || item.visibility === 'default' || item.visibility === 'public');
    if (hidden) counts.private++;
    out.push({
      title: hidden ? PRIVATE_TITLE : text(item.summary) || 'Untitled',
      start: start.allDay ? start.date : isoInstant(start.ms, start.offsetMs),
      end: end.allDay ? end.date : isoInstant(Math.max(end.ms, start.ms), end.offsetMs),
      allDay: start.allDay,
      location: hidden ? '' : text(item.location),
      organizer: hidden ? '' : organizerOf(item.organizer),
      sortMs: start.ms,
    });
  }
  out.sort((a, b) => a.sortMs - b.sortMs || a.title.localeCompare(b.title));
  const events = out.slice(0, maxEvents).map(({ sortMs: _s, ...e }) => e);
  counts.shown = events.length;
  return { feed: { events }, counts };
}
