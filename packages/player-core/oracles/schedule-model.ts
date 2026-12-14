/**
 * The schedule rule as `ScheduleEntry` and docs/architecture.md (Schedule rules, Player > Clock) state it,
 * written from those documents and not from `src/`. The oracles compare the player's answer with
 * this one. It reads only the instant it is given: no clock and no randomness.
 *
 * Local time comes from the table below, written out by hand, so the model needs no time-zone database: three
 * fixed-offset zones, and New York's and Lord Howe Island's 2026 clock changes (#808), checked once against the tz
 * database while writing it.
 */
import type { ScheduleEntry, ScreenManifest } from '@signforge/contract';

/**
 * Minutes east of UTC from the start of 2026, and each change in 2026: the instant it happens and the new offset.
 * `Etc/GMT-3` is three hours ahead of UTC: the sign in IANA's `Etc` names is reversed.
 */
export const ZONES: Readonly<Record<string, { offset: number; changes: readonly (readonly [at: number, offset: number])[] }>> = {
  UTC: { offset: 0, changes: [] },
  'Etc/GMT-3': { offset: 180, changes: [] },
  'Etc/GMT+5': { offset: -300, changes: [] },
  // 02:00 EST jumps to 03:00 EDT; 02:00 EDT goes back to 01:00 EST, so 01:00–02:00 is read twice.
  'America/New_York': {
    offset: -300,
    changes: [
      [Date.UTC(2026, 2, 8, 7), -240],
      [Date.UTC(2026, 10, 1, 6), -300],
    ],
  },
  // Half-hour changes: 02:00 goes back to 01:30 in April, and 02:00 jumps to 02:30 in October.
  'Australia/Lord_Howe': {
    offset: 660,
    changes: [
      [Date.UTC(2026, 3, 4, 15), 630],
      [Date.UTC(2026, 9, 3, 15, 30), 660],
    ],
  },
};

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const DAY_MINUTES = 1440;

/** A local calendar day: its date and its weekday (0 = Sunday). */
interface LocalDay {
  date: string;
  weekday: number;
}

interface LocalTime extends LocalDay {
  /** Whole minutes since local midnight. */
  minute: number;
}

const hhmm = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));

function zoneOf(timezone: string) {
  const zone = ZONES[timezone];
  if (!zone) throw new Error(`the model has no offsets for ${timezone}`);
  return zone;
}

/** The zone's offset at `instant`, in minutes east of UTC. */
export function offsetAt(timezone: string, instant: number): number {
  const zone = zoneOf(timezone);
  let offset = zone.offset;
  for (const [at, next] of zone.changes) if (instant >= at) offset = next;
  return offset;
}

export function localTime(instant: number, timezone: string): LocalTime {
  const shifted = instant + offsetAt(timezone, instant) * MINUTE_MS;
  const midnight = Math.floor(shifted / DAY_MS) * DAY_MS;
  const day = new Date(midnight);
  return { date: day.toISOString().slice(0, 10), weekday: day.getUTCDay(), minute: Math.floor((shifted - midnight) / MINUTE_MS) };
}

const dayOf = (date: string, days: number): LocalDay => {
  const day = new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS);
  return { date: day.toISOString().slice(0, 10), weekday: day.getUTCDay() };
};

/**
 * The first instant at or after `after` at which the clock reads `wall` or later, `wall` being a local date and time
 * written as if it were UTC. Between changes the clock runs on one offset; each stretch is tried in order.
 */
function firstReading(timezone: string, wall: number, after: number): number {
  const zone = zoneOf(timezone);
  const stretches: (readonly [at: number, offset: number])[] = [[Number.NEGATIVE_INFINITY, zone.offset], ...zone.changes];
  for (const [i, [start, offset]] of stretches.entries()) {
    const t = Math.max(start, after, wall - offset * MINUTE_MS);
    if (t < (stretches[i + 1]?.[0] ?? Number.POSITIVE_INFINITY)) return t;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * An entry's span on a local date (`ScheduleEntry`'s `from`, #808): from the first moment the clock reads `from` or
 * later on that date to the first moment after that when it reads `to` or later. A missing `from` is 00:00 and a
 * missing `to` 24:00; a window with both whose `to` is at or before its `from` ends on the next date, so `from` equal
 * to `to` is a day of the clock (#801).
 */
function spanOn(e: ScheduleEntry, date: string, timezone: string): [start: number, end: number] {
  const midnight = Date.parse(`${date}T00:00:00Z`);
  const from = e.from === undefined ? 0 : hhmm(e.from);
  const to = e.to === undefined ? DAY_MINUTES : hhmm(e.to);
  const nextDay = e.from !== undefined && e.to !== undefined && to <= from;
  const start = firstReading(timezone, midnight + from * MINUTE_MS, Number.NEGATIVE_INFINITY);
  return [start, firstReading(timezone, midnight + ((nextDay ? DAY_MINUTES : 0) + to) * MINUTE_MS, start)];
}

/**
 * The local part of the rule: an instant within the entry's span on some local date, and that date within its dates
 * and days. A span starts no earlier than its date's midnight and ends by the next day's, so the dates a day either
 * side of the clock's reading are all a span holding `now` can be for.
 */
export function appliesLocally(e: ScheduleEntry, now: number, timezone: string): boolean {
  const read = localTime(now, timezone).date;
  return [-1, 0, 1].some((d) => {
    const day = dayOf(read, d);
    const [start, end] = spanOn(e, day.date, timezone);
    if (now < start || now >= end) return false;
    if (e.startDate !== undefined && day.date < e.startDate) return false;
    if (e.endDate !== undefined && day.date > e.endDate) return false;
    return e.days === undefined || e.days.includes(day.weekday);
  });
}

/** How far the screen trusts its clock, as `Clock.trust()` reports it. */
export type Trust = { kind: 'trusted' } | { kind: 'untrusted'; notBefore: number };

/** Whether a playlist plays nothing but base `alert` templates: at least one item, and every item's spot is one. */
function alertsOnly(manifest: ScreenManifest, playlistId: string): boolean {
  const items = manifest.playlists[playlistId]?.items ?? [];
  if (items.length === 0) return false;
  for (const item of items) {
    const spot = manifest.spots[item.spot];
    if (spot?.kind !== 'template' || !/^base\/alert@/.test(spot.template)) return false;
  }
  return true;
}

/**
 * Whether an entry applies. Without bounds: its local part. On a trusted clock, its local part and
 * its bounds, `startsAt` inclusive and `endsAt` exclusive. On an untrusted one, a bounded entry
 * applies only when it is a takeover (it has `endsAt`) of alerts alone and `notBefore` is at or after
 * its start and before its end, its local part unread: the local time is unknown.
 */
function applies(manifest: ScreenManifest, e: ScheduleEntry, now: number, trust: Trust): boolean {
  const local = () => appliesLocally(e, now, manifest.screen.timezone);
  const start = e.startsAt === undefined ? undefined : Date.parse(e.startsAt);
  const end = e.endsAt === undefined ? undefined : Date.parse(e.endsAt);
  if (start === undefined && end === undefined) return local();
  if (trust.kind === 'untrusted')
    return end !== undefined && alertsOnly(manifest, e.playlist) && (start ?? -Infinity) <= trust.notBefore && trust.notBefore < end;
  return (start === undefined || start <= now) && (end === undefined || now < end) && local();
}

const LEVEL = { org: 0, group: 1, screen: 2 } as const;

/** The ranking of an entry that applies: compared left to right, higher wins. */
const rank = (e: ScheduleEntry, position: number) => [
  e.priority,
  LEVEL[e.target],
  e.startsAt === undefined ? Number.NEGATIVE_INFINITY : Date.parse(e.startsAt),
  position,
];

function outranks(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** The entries that apply at `now`, each with its place in the schedule. */
export function applying(manifest: ScreenManifest, now: number, trust: Trust): { entry: ScheduleEntry; position: number }[] {
  return manifest.schedule
    .map((entry, position) => ({ entry, position }))
    .filter(({ entry }) => manifest.playlists[entry.playlist] !== undefined && applies(manifest, entry, now, trust));
}

/** The entry that plays: the highest ranked of those that apply, or undefined for the default playlist. */
function winner(manifest: ScreenManifest, now: number, trust: Trust): ScheduleEntry | undefined {
  let best: { entry: ScheduleEntry; key: number[] } | undefined;
  for (const { entry, position } of applying(manifest, now, trust)) {
    const key = rank(entry, position);
    if (!best || outranks(key, best.key)) best = { entry, key };
  }
  return best?.entry;
}

/** What the screen plays at `now`, the entry that wins (none when the default plays), and the takeover it names. */
export function expectedPlaying(
  manifest: ScreenManifest,
  now: number,
  trust: Trust,
): { playlist: string; entry: string | undefined; takeover: string | undefined } {
  const e = winner(manifest, now, trust);
  return { playlist: e?.playlist ?? manifest.defaultPlaylist, entry: e?.id, takeover: e?.endsAt === undefined ? undefined : e.id };
}
