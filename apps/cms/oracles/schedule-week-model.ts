/**
 * What a screen plays, as the documents state the rule, written from them and not from `src/` or player-core: the
 * schedule rule of docs/architecture.md (Schedule rules) and the contract's `ScheduleEntry` and `TimeWindow`, with the
 * window rules #801 writes down (owner, 2026-12-03) and a window's span across a clock change (owner, 2026-12-04, #808); which entries reach a screen and in what order, from
 * packages/tools/README.md (Schedule), the contract's `ScreenManifest.schedule` and the CMS README's rules (Draft ties). The CMS's week view, its entry preview
 * and the player are all judged against this. It reads only what it is given: no clock, no randomness, and no
 * time-zone database.
 *
 * Local time comes from the table below, the 2026 offsets of a few zones, written out by hand (checked once against the
 * tz database while writing it). A zone with a clock change in it is in the table so the week of a change can be
 * generated; nothing outside 2026 is.
 */

const MINUTE = 60_000;
const DAY = 86_400_000;

/** Minutes east of UTC from the start of 2026, and each change in 2026: the instant it happens and the new offset. */
export const ZONES: Readonly<Record<string, { offset: number; changes: readonly (readonly [at: number, offset: number])[] }>> = {
  UTC: { offset: 0, changes: [] },
  'Asia/Kolkata': { offset: 330, changes: [] },
  'Asia/Kathmandu': { offset: 345, changes: [] },
  'America/New_York': {
    offset: -300,
    changes: [
      [Date.UTC(2026, 2, 8, 7), -240],
      [Date.UTC(2026, 10, 1, 6), -300],
    ],
  },
  'America/St_Johns': {
    offset: -210,
    changes: [
      [Date.UTC(2026, 2, 8, 5, 30), -150],
      [Date.UTC(2026, 10, 1, 4, 30), -210],
    ],
  },
  // Lord Howe Island moves its clocks by half an hour.
  'Australia/Lord_Howe': {
    offset: 660,
    changes: [
      [Date.UTC(2026, 3, 4, 15), 630],
      [Date.UTC(2026, 9, 3, 15, 30), 660],
    ],
  },
};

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

/** A local minute: its date, weekday (0 = Sunday) and whole minutes since local midnight. */
export interface Local {
  date: string;
  weekday: number;
  minute: number;
}

const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const weekdayOf = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`)).getUTCDay();
export const addDays = (date: string, n: number) => dateOf(Date.parse(`${date}T00:00:00Z`) + n * DAY);

export function localTime(instant: number, timezone: string): Local {
  const shifted = instant + offsetAt(timezone, instant) * MINUTE;
  const midnight = Math.floor(shifted / DAY) * DAY;
  return { date: dateOf(midnight), weekday: new Date(midnight).getUTCDay(), minute: Math.floor((shifted - midnight) / MINUTE) };
}

/** Each instant, in order, the screen's clock reads `minute` on the date whose midnight UTC is `day`: none when a clock change skips it, two when one repeats it. */
function instantsOf(day: number, minute: number, timezone: string): number[] {
  const wall = day + minute * MINUTE;
  const zone = zoneOf(timezone);
  const readings = new Set<number>();
  for (const o of [zone.offset, ...zone.changes.map(([, next]) => next)]) {
    const t = wall - o * MINUTE;
    if (offsetAt(timezone, t) === o) readings.add(t);
  }
  return [...readings].sort((a, b) => a - b);
}

// ------------------------------------------------------------------------------------------------ the schedule rule

/** A schedule entry as the CMS lists it (`list_schedule_entries`), the fields the rule and the drafting read. */
export interface Entry {
  id: string;
  playlistId: string;
  priority: number;
  target: 'org' | 'group' | 'screen';
  groupId: string | null;
  screenId: string | null;
  startDate: string | null;
  endDate: string | null;
  days: number[] | null;
  from: string | null;
  to: string | null;
  startsAt: string | null;
  endsAt: string | null;
}

const hhmm = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));

/**
 * The first instant at or after `after` at which the clock reads the local time `wall` (a local date and time written
 * as if it were UTC) or later: each stretch of one offset in turn, the first that reaches it.
 */
function firstReading(timezone: string, wall: number, after: number): number {
  const zone = zoneOf(timezone);
  const stretches = [[Number.NEGATIVE_INFINITY, zone.offset] as const, ...zone.changes];
  for (const [i, [begins, offset]] of stretches.entries()) {
    const t = Math.max(begins, after, wall - offset * MINUTE);
    if (t < (stretches[i + 1]?.[0] ?? Number.POSITIVE_INFINITY)) return t;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * The local date whose span of `e`'s daily window holds the instant `at`, or undefined. A span starts the first moment
 * the clock reads `from` or later on its date and ends the first moment after that when it reads `to` or later
 * (#808): a missing `from` is 00:00 and a missing `to` 24:00, and a window with both whose `to` is at or before its
 * `from` ends on the next date, so `from` equal to `to` is a day of the clock; `from: 24:00` is the end of its day
 * (`TimeWindow`, `ScheduleEntry`; #801). A span lies within its date and the next, so the dates a day either side of
 * the clock's reading are all it can be.
 */
function spanDate(e: Entry, at: number, timezone: string): string | undefined {
  const from = e.from === null ? 0 : hhmm(e.from);
  const to = e.to === null ? 1440 : hhmm(e.to);
  const ends = (e.from !== null && e.to !== null && to <= from ? 1440 : 0) + to;
  // The dates as their midnights UTC, as localTime reads them: the rule asks this of every entry at every minute, and
  // writing each date out and parsing it back was a third of the oracle's time.
  const read = Math.floor((at + offsetAt(timezone, at) * MINUTE) / DAY) * DAY;
  const found = [read - DAY, read, read + DAY].find((midnight) => {
    const start = firstReading(timezone, midnight + from * MINUTE, Number.NEGATIVE_INFINITY);
    return start <= at && at < firstReading(timezone, midnight + ends * MINUTE, start);
  });
  return found === undefined ? undefined : dateOf(found);
}

/** Whether `e` applies at the instant `at`: its span, then its dates and days, then its bounds. */
function applies(e: Entry, bounds: { start: number; end: number }, at: number, timezone: string): boolean {
  const date = spanDate(e, at, timezone);
  if (date === undefined) return false;
  if (e.startDate !== null && date < e.startDate) return false;
  if (e.endDate !== null && date > e.endDate) return false;
  if (e.days !== null && !e.days.includes(weekdayOf(date))) return false;
  return bounds.start <= at && at < bounds.end;
}

const LEVEL = { org: 0, group: 1, screen: 2 } as const;

function outranks(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

/**
 * The rule over `schedule`, a screen's entries in the order they were added, in `timezone`: at an instant, the entry that plays, or
 * undefined for the default. Ranked left to right, higher wins: priority, target, the later `startsAt` (none is earliest), the
 * later in the list. Each entry's bounds are read once.
 */
export function ruleOver<E extends Entry>(schedule: readonly E[], timezone: string): (at: number) => E | undefined {
  const ranked = schedule.map((e, position) => {
    const start = e.startsAt === null ? Number.NEGATIVE_INFINITY : Date.parse(e.startsAt);
    const end = e.endsAt === null ? Number.POSITIVE_INFINITY : Date.parse(e.endsAt);
    return { e, bounds: { start, end }, key: [e.priority, LEVEL[e.target], start, position] };
  });
  return (at) => {
    let best: (typeof ranked)[number] | undefined;
    for (const r of ranked) if (applies(r.e, r.bounds, at, timezone) && (!best || outranks(r.key, best.key))) best = r;
    return best?.e;
  };
}

// ------------------------------------------------------------------------------------------------ which entries, in what order

/** The screen the CMS shows: its id, zone, and the groups it is in. */
export interface ModelScreen {
  id: string;
  timezone: string;
  groups: readonly string[];
}

/** Whether `e` reaches `screen`: every screen, one of its groups, or it (Screen group, Schedule). */
export const reaches = (e: Pick<Entry, 'target' | 'groupId' | 'screenId'>, screen: ModelScreen) =>
  e.target === 'org' ||
  (e.target === 'group' && e.groupId !== null && screen.groups.includes(e.groupId)) ||
  (e.target === 'screen' && e.screenId === screen.id);

/** Where an entry stands: published and unchanged, else a draft the next publish takes; and when it was added. */
export interface Drafted extends Entry {
  deleted: boolean;
  published: boolean;
  draftChanged: boolean;
  publishedAt: number | null;
  createdAt: number;
}

/**
 * The screen's entries as drafted, in the order a publish gives them: removed ones left out; the rest, drafts and
 * published alike, in the order they were added, and of those added at once, by id. A manifest lists a screen's
 * entries in the order they were added, and an edit or a publish keeps an entry's place (`ScreenManifest.schedule`,
 * README Draft ties, #811).
 */
export function asDrafted<E extends Drafted>(entries: readonly E[], screen: ModelScreen): E[] {
  return entries.filter((e) => !e.deleted && reaches(e, screen)).toSorted((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** What plays: the winner's playlist, else the default, and whether a takeover (an entry with `endsAt`) plays it. */
export function playsOver(schedule: readonly Entry[], defaultPlaylistId: string, timezone: string): (at: number) => { playlistId: string; takeover: boolean } {
  const winner = ruleOver(schedule, timezone);
  return (at) => {
    const e = winner(at);
    return { playlistId: e?.playlistId ?? defaultPlaylistId, takeover: e !== undefined && e.endsAt !== null };
  };
}

// ------------------------------------------------------------------------------------------------ the week

/** One reading of a local hour: its first instant, and each minute's local time and instant (undefined where it is not read). */
export interface ModelReading {
  first: number | undefined;
  minutes: ({ local: Local; at: number } | undefined)[];
}

/** One local hour of the week, as first read, and its second reading where the clocks go back to it. */
export interface ModelHour extends ModelReading {
  again: ModelReading | undefined;
}

/**
 * The local week holding `at` in the screen's zone, Monday first: seven dates, and for each its 24 hours, each with
 * the instants its minutes happen. A minute a clock change skips has none; one it repeats has its first, and its
 * second in the hour's `again`.
 */
export function weekHolding(at: number, timezone: string): { dates: string[]; hours: ModelHour[][] } {
  const now = localTime(at, timezone);
  const monday = addDays(now.date, -((now.weekday + 6) % 7));
  const dates = Array.from({ length: 7 }, (_, d) => addDays(monday, d));
  const hours = dates.map((date) => {
    const weekday = weekdayOf(date);
    const day = Date.parse(`${date}T00:00:00Z`);
    return Array.from({ length: 24 }, (_, h): ModelHour => {
      const readings = Array.from({ length: 60 }, (_, m) => instantsOf(day, h * 60 + m, timezone));
      const reading = (n: number): ModelReading => {
        const minutes = readings.map((r, m) => {
          const instant = r[n];
          return instant === undefined ? undefined : { local: { date, weekday, minute: h * 60 + m }, at: instant };
        });
        const first = minutes.reduce<number | undefined>((a, m) => (m && (a === undefined || m.at < a) ? m.at : a), undefined);
        return { first, minutes };
      };
      return { ...reading(0), again: readings.some((r) => r.length > 1) ? reading(1) : undefined };
    });
  });
  return { dates, hours };
}
