/**
 * This oracle owns what the Schedule page says a screen will play: the week view (`weekOf`), the schedule as screens
 * have it (`publishedEntries`), and the entry dialog's line "What this screen will play" (`entryPreview`). It owns
 * `src/lib/schedule.ts#weekOf`, `#publishedEntries` and `#entryPreview`.
 *
 * ```ts
 * weekOf({ screen, groups, entries, defaultPlaylistId, at })
 *   // → Monday to Sunday of the screen's local week holding `at`, 24 hours a day, null for an hour a clock change skips,
 *   //   and an hour it repeats read twice: its second reading in `again` (#821)
 *   // → at each minute, the playlist the schedule rule picks among the entries as drafted, marked when a takeover plays it
 * weekOf({ ..., groups: asAtThePublish, entries: publishedEntries(entries) })
 *   // → at each minute, what the player picks from the manifest that publish compiled
 * entryPreview({ ..., draft })
 *   // → "<name> does not play this week" when its own times miss the week, "<name> would not play" when something
 *   //   else wins all of them, else "Plays <name> …", with ", except …" when something wins some of them
 *   // → raise: one above the highest priority that beats it (no takeover), null when none does or that is 99
 * ```
 *
 * Does an entry for 03:00–04:00 play at 03:30? On Lord Howe Island, on the Sunday its clocks go forward by half an
 * hour, the hour cell labelled 2 holds only 02:30–03:00, and the cell labelled 3 runs 03:00–04:00 and plays it (#804).
 * In New York on the night the clocks go back, 01:00–01:30 plays once: the week view draws 01:00–02:00 twice, and
 * through the second the player keeps what it played at 01:59 (#808), unless a takeover cuts in there (#821).
 *
 * Three parts decide the answer. The draft order: which entries reach the screen (every screen, its groups, it) and in
 * what order a publish would list them, the order they were added, then id, and a new entry last (#811). The rule:
 * priority, then screen over group over org, then the later `startsAt`, then the later in that order; else the default.
 * The clock: each local minute of the week, in the screen's zone, which a clock change can skip or repeat; a window
 * is one span per local date, from the first reading of `from` to the first reading of `to` after it (#808).
 *
 * The laws, from docs/architecture.md (Schedule rules, Player), the contract's `ScheduleEntry` and `TimeWindow`,
 * packages/tools/README.md (Schedule), M3-19, #181, #801's window rules and the CMS README's Decided rules. Where a law's
 * detail has no source but the code, its authority says "new law, owner approves":
 *
 * - For every schedule, screen and instant, the week view's dates are the seven local dates, Monday first, of the week
 *   holding the instant; each hour is null exactly when no instant reads that local hour, and otherwise starts at the
 *   first instant that does; an hour the clock reads twice holds a second reading from the first instant it reads it
 *   again; each reading's segments run without gaps from its first minute read to minute 60.
 * - For every schedule as drafted (current entries, group membership and screen zone), each whole minute the week view
 *   draws, in either reading, plays what the rule picks at that instant, and is marked a takeover exactly when the winner is one.
 * - For every publish, given that publish's own snapshot (entries as published, and group membership and the screen's
 *   zone as they were then), each whole minute the week view draws, and the player at each instant the plan samples
 *   from the manifest that publish compiles, play what the rule picks.
 * - For every draft aimed at a screen, the preview says which of three cases holds over the minutes of the week the
 *   draft would play alone, and offers the raise above the highest priority that beats it.
 * - For every new entry or edit, the preview's case holds once it is saved, a new one whatever id it gets, and once it
 *   is published; its preview over the schedule as screens have it holds once it alone is published (Save and publish).
 *
 * Which claim each view makes: the week as drafted is about the current schedule, membership and settings, what the
 * next publish would send. The week over `publishedEntries` agrees with a screen only when it is given the membership
 * and settings of the screen's publish; the Schedule page gives it today's, so for a screen whose groups or zone
 * changed since, it shows what the published entries would do now (README, Which week a view shows).
 *
 * The model (`schedule-week-model.ts`) reads only the history: its zone table, the rule and the draft order, written from
 * those documents. Histories draw up to six entries around one screen in five 2026 weeks, three holding clock changes,
 * in zones with whole, half and three-quarter hour offsets and Lord Howe's half-hour change. Schedule entries and
 * takeovers are drawn apart, as the tools take them (packages/tools/src/schedule.ts): an entry has a priority of 0 to
 * 99, days that are never empty and dates in order; a takeover has both bounds, at most a day apart, no local window,
 * and priority 100. Windows are on a quarter-hour grid, `24:00` and a 24-hour `from` equal to `to` among them;
 * takeovers' bounds are on it or 30 seconds past it, or an end 30 seconds before it. A published entry's draft may
 * change anything, its target and timing too. The driver calls the production function once per history and records
 * its answer whole; the checks walk every minute.
 *
 * Limits. Zones are those in the model's table, in 2026 only. The player is asked at instants the plan samples, not
 * every instant: each quarter hour, each minute what plays changes, and each takeover bound and the millisecond before
 * it. Not compared with a screen: a manifest a screen holds from an older publish, or its fallback (the law is about
 * the manifest a publish compiles), a screen on an untrusted clock (an alert takeover then ignores its local window,
 * #801), and drafts, which the next publish may promote differently from the current manifest.
 */
import { createHash } from 'node:crypto';
import { compileScreen } from '@signforge/compiler';
import { type TargetedEntry, targetIdOf } from '@signforge/compiler/schedule';
import { playing, scheduleOf } from '@signforge/player-core';
import { type ConstructedHistory, differs, type Observation, oracleProperty, pass, type Verdict, violation } from '@tanstack/oracles';
import fc from 'fast-check';
import { entryPreview, publishedEntries, type ScheduleEntryView, weekOf } from '../src/lib/schedule';
import { seen, stepper } from './checkpoints';
import {
  addDays,
  asDrafted,
  type Drafted,
  type Entry,
  localTime,
  type ModelReading,
  type ModelScreen,
  offsetAt,
  playsOver,
  reaches,
  ruleOver,
  weekHolding,
  ZONES,
} from './schedule-week-model';

// ------------------------------------------------------------------------------------------------ histories

/** Local Mondays of 2026: New York's and St John's spring forward, Lord Howe's two changes, New York's fall back, and a plain week. */
const WEEKS = ['2026-03-02', '2026-03-30', '2026-09-28', '2026-10-26', '2026-11-16'];
const ZONE_NAMES = Object.keys(ZONES);
const QUARTER = 15 * 60_000;
/** Quarter hours in a week. */
const SPAN = 7 * 96;
const PLAYLISTS = ['p0', 'p1', 'p2'];
const DEFAULT = 'pd';
/** Whom an entry is aimed at: every screen, each group, the screen, another screen. */
const AIMS = [
  { target: 'org', groupId: null, screenId: null },
  { target: 'group', groupId: 'grp_front', screenId: null },
  { target: 'group', groupId: 'grp_back', screenId: null },
  { target: 'screen', groupId: null, screenId: 'scr_s' },
  { target: 'screen', groupId: null, screenId: 'scr_x' },
] as const;
const SCREEN = { id: 'scr_s', name: 'Lobby' };
const GROUP_IDS = ['grp_front', 'grp_back'];
/** A nudge of the instant the week is asked for: on its quarter hour, a millisecond past, or a millisecond before the next minute. */
const AT_NUDGES = [0, 1, 59_999];

/** A schedule entry's content, as `save_schedule_entry` takes it. */
interface ScheduleVersion {
  kind: 'schedule';
  playlist: number;
  priority: number;
  aim: number;
  /** Quarter hours since local midnight; 96 is `24:00`. */
  from: number | null;
  to: number | null;
  days: number[] | null;
  /** Days after the week's Monday. */
  startDate: number | null;
  endDate: number | null;
}
/** A takeover's content, as `start_takeover` takes it: always priority 100 and no local window. */
interface TakeoverVersion {
  kind: 'takeover';
  playlist: number;
  aim: number;
  /** Quarter hours after the week's Monday 00:00 UTC. */
  startsAt: number;
  /** Quarter hours, at most a day. */
  length: number;
  /** Bounds 30 seconds past their quarter hour. */
  offMinute: boolean;
  /** Ends 30 seconds before its last quarter hour, inside the minute before it: the tools take any instant for a bound. */
  endsEarly?: boolean;
}
type Version = ScheduleVersion | TakeoverVersion;

interface EntryHistory {
  /** Sets the id's order apart from the list's. */
  idKey: number;
  /** When it was added: entries added at once go by id (#811). */
  createdAt: number;
  draft: Version;
  /** What screens have of it once published; the draft too unless the draft changed. */
  live: Version;
  /** Never published, published, or published with a changed draft. */
  state: number;
  publishedAt: number;
  /** Removed, waiting for a publish: only a published entry can be. */
  deleted: boolean;
}

const dates = { startDate: fc.option(fc.integer({ min: -2, max: 9 }), { freq: 2 }), endDate: fc.option(fc.integer({ min: -2, max: 9 }), { freq: 2 }) };
const windows = {
  from: fc.option(fc.integer({ min: 0, max: 96 }), { freq: 3 }),
  to: fc.option(fc.integer({ min: 0, max: 96 }), { freq: 3 }),
  days: fc.option(fc.subarray([0, 1, 2, 3, 4, 5, 6], { minLength: 1 }), { freq: 2 }),
  ...dates,
};
const scheduleArb: fc.Arbitrary<ScheduleVersion> = fc.record({
  kind: fc.constant('schedule' as const),
  playlist: fc.integer({ min: 0, max: 2 }),
  /** 99 is a schedule entry's highest (packages/tools/src/inputs.ts). */
  priority: fc.constantFrom(0, 1, 2, 99),
  aim: fc.integer({ min: 0, max: AIMS.length - 1 }),
  ...windows,
});
const takeoverFields = {
  kind: fc.constant('takeover' as const),
  playlist: fc.integer({ min: 0, max: 2 }),
  aim: fc.integer({ min: 0, max: AIMS.length - 1 }),
  startsAt: fc.integer({ min: -96, max: SPAN + 96 }),
  length: fc.integer({ min: 1, max: 96 }),
  offMinute: fc.boolean(),
};
const takeoverArb: fc.Arbitrary<TakeoverVersion> = fc.record(takeoverFields);
const TAKEOVER_KEYS: (keyof typeof takeoverFields)[] = ['kind', 'playlist', 'aim', 'startsAt', 'length', 'offMinute'];
const entryArbOf = (version: fc.Arbitrary<Version>): fc.Arbitrary<EntryHistory> =>
  fc.record({
    idKey: fc.integer({ min: 0, max: 5 }),
    createdAt: fc.integer({ min: 1, max: 3 }),
    draft: version,
    live: version,
    state: fc.integer({ min: 0, max: 2 }),
    publishedAt: fc.integer({ min: 1, max: 3 }),
    deleted: fc.boolean(),
  });
const entryArb = fc.oneof(entryArbOf(scheduleArb), entryArbOf(takeoverArb));

const weekFields = {
  zone: fc.integer({ min: 0, max: ZONE_NAMES.length - 1 }),
  week: fc.integer({ min: 0, max: WEEKS.length - 1 }),
  /** Quarter hours after the week's Monday 00:00 UTC, so a day either side in every zone. */
  at: fc.integer({ min: -64, max: SPAN + 64 }),
  nudge: fc.integer({ min: 0, max: AT_NUDGES.length - 1 }),
  entries: fc.array(entryArb, { maxLength: 6 }),
  /** The screen's groups now, and at the last publish. */
  groupsNow: fc.subarray(GROUP_IDS),
  groupsThen: fc.subarray(GROUP_IDS),
  /** The screen's zone at the last publish, by index, when it has moved since. */
  zoneThen: fc.option(fc.integer({ min: 0, max: ZONE_NAMES.length - 1 }), { freq: 4 }),
};
/**
 * A takeover that ends 30 seconds early in about 5 draws of 12, for the week laws. The key stays optional so the
 * constructed takeovers, built without it, can be taken back.
 */
const endingTakeoverArb: fc.Arbitrary<TakeoverVersion> = fc.record({ ...takeoverFields, endsEarly: fc.boolean() }, { requiredKeys: TAKEOVER_KEYS });
/** The week laws' histories. The preview's draw from `weekFields` as before, so a seed gives them the histories it did. */
const historyArb = fc.record({ ...weekFields, entries: fc.array(fc.oneof(entryArbOf(scheduleArb), entryArbOf(endingTakeoverArb)), { maxLength: 6 }) });
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;

const draftFields = { playlist: fc.integer({ min: 0, max: 2 }), priority: fc.integer({ min: 0, max: 2 }), ...windows };
const draftArb = fc.record({
  ...draftFields,
  /** The entry it changes, by its place in the list, or none for a new one. */
  replaces: fc.option(fc.integer({ min: 0, max: 5 }), { freq: 2 }),
});
const previewArb = fc.record({ ...weekFields, draft: draftArb });
type PreviewHistory = typeof previewArb extends fc.Arbitrary<infer H> ? H : never;

const clock = (q: number) => (q === 96 ? '24:00' : `${String(Math.floor(q / 4)).padStart(2, '0')}:${String((q % 4) * 15).padStart(2, '0')}`);
const mondayOf = (h: { week: number }) => WEEKS[h.week] ?? '2026-11-16';
const baseOf = (h: { week: number }) => Date.parse(`${mondayOf(h)}T00:00:00Z`);

/** A daily window and dates as an entry stores them; dates out of order are swapped, as the tools refuse them. */
function windowOf(h: Pick<ScheduleVersion, 'from' | 'to' | 'days' | 'startDate' | 'endDate'>, monday: string) {
  const [first, last] = h.startDate !== null && h.endDate !== null && h.endDate < h.startDate ? [h.endDate, h.startDate] : [h.startDate, h.endDate];
  return {
    from: h.from === null ? null : clock(h.from),
    to: h.to === null ? null : clock(h.to),
    days: h.days,
    startDate: first === null ? null : addDays(monday, first),
    endDate: last === null ? null : addDays(monday, last),
  };
}

/** A version's fields as `list_schedule_entries` lists them. */
function fieldsOf(v: Version, base: number, monday: string) {
  const aim = AIMS[v.aim] ?? AIMS[0];
  const playlistId = PLAYLISTS[v.playlist] ?? 'p0';
  if (v.kind === 'schedule') return { playlistId, priority: v.priority, ...aim, ...windowOf(v, monday), startsAt: null, endsAt: null, takeover: false };
  const start = base + v.startsAt * QUARTER + (v.offMinute ? 30_000 : 0);
  const none = { from: null, to: null, days: null, startDate: null, endDate: null };
  return {
    playlistId,
    priority: 100,
    ...aim,
    ...none,
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(start + v.length * QUARTER - (v.endsEarly ? 30_000 : 0)).toISOString(),
    takeover: true,
  };
}

/** One generated entry as `list_schedule_entries` lists it. */
function viewOf(h: EntryHistory, i: number, base: number, monday: string): ScheduleEntryView {
  const published = h.state !== 0;
  const draft = fieldsOf(h.draft, base, monday);
  return {
    id: `sch_${'abcdef'[h.idKey] ?? 'a'}${i}`,
    ...draft,
    deleted: published && h.deleted,
    live: !published ? null : h.state === 2 ? fieldsOf(h.live, base, monday) : draft,
    version: 1,
    published,
    draftChanged: h.state !== 1,
    publishedAt: published ? h.publishedAt : null,
    createdAt: h.createdAt,
    updatedAt: 0,
  };
}

/** The screen's zone and groups. */
interface Settings {
  timezone: string;
  groups: string[];
}

interface Plan {
  at: number;
  entries: ScheduleEntryView[];
  /** The screen as it is now, which the week as drafted reads. */
  now: Settings;
  /** The screen as it was at the last publish, which that publish compiled. */
  then: Settings;
  /** Where the player is asked: sampled from the plan, never from what the CMS answers. */
  asked: number[];
}

const modelScreen = (s: Settings): ModelScreen => ({ id: SCREEN.id, timezone: s.timezone, groups: s.groups });
/** The groups as `list_groups` lists them, with the screen in those of `s`; the other screen is in both. */
const cmsGroups = (s: Settings) =>
  GROUP_IDS.map((id) => ({ id, name: id === 'grp_front' ? 'Front' : 'Back', screenIds: s.groups.includes(id) ? [SCREEN.id, 'scr_x'] : ['scr_x'] }));

/** The schedule as screens have it, in the model's terms: each live version, never removed, never a draft, over `then`. */
const asPublished = (entries: readonly ScheduleEntryView[], then: Settings): Drafted[] =>
  asDrafted(
    entries.flatMap((e) => (e.live ? [{ ...e, ...e.live, deleted: false, published: true, draftChanged: false, publishedAt: e.publishedAt }] : [])),
    modelScreen(then),
  );

/**
 * Where the player is asked over the published week: each quarter hour (and an hour's first minute left), each minute
 * at which the rule's answer changes, in both readings of an hour the clock repeats (#808, #821), and each takeover
 * bound in the week and the millisecond before it.
 */
function askedAt(at: number, entries: readonly ScheduleEntryView[], then: Settings): number[] {
  const schedule = asPublished(entries, then);
  const plays = playsOver(schedule, DEFAULT, then.timezone);
  const { hours } = weekHolding(at, then.timezone);
  const out = new Set<number>();
  let before: string | undefined;
  for (const day of hours)
    for (const hour of day)
      for (const reading of [hour, hour.again])
        for (const [m, minute] of reading?.minutes.entries() ?? []) {
          if (!minute) continue;
          const p = plays(minute.at);
          const now = `${p.playlistId} ${p.takeover}`;
          if (m % 15 === 0 || minute.at === reading?.first || now !== before) out.add(minute.at);
          before = now;
        }
  const first = Math.min(...out);
  const last = Math.max(...out) + 60_000;
  for (const e of schedule)
    for (const b of [e.startsAt, e.endsAt]) {
      const t = b === null ? Number.NaN : Date.parse(b);
      if (t > first && t < last) out.add(t).add(t - 1);
    }
  return [...out].sort((a, b) => a - b);
}

function resolve(h: History): Plan {
  const base = baseOf(h);
  const now = { timezone: ZONE_NAMES[h.zone] ?? 'UTC', groups: h.groupsNow };
  const then = { timezone: h.zoneThen === null ? now.timezone : (ZONE_NAMES[h.zoneThen] ?? 'UTC'), groups: h.groupsThen };
  const at = base + h.at * QUARTER + (AT_NUDGES[h.nudge] ?? 0);
  const entries = h.entries.map((e, i) => viewOf(e, i, base, mondayOf(h)));
  return { at, entries, now, then, asked: askedAt(at, entries, then) };
}

// ------------------------------------------------------------------------------------------------ the week view

/** One reading of an hour as observed: its first instant and its segments, `[from, to, playlist, takeover]`. */
interface ObservedReading {
  at: number;
  segments: [number, number, string, boolean][];
}
/** The week as observed: each hour as first read, and its second reading where the clocks go back to it (#821). */
interface ObservedWeek {
  dates: string[];
  hours: ((ObservedReading & { again: ObservedReading | null }) | null)[][];
}

type WeekReading = NonNullable<ReturnType<typeof weekOf>[number]['hours'][number]>;
const observeReading = (h: WeekReading): ObservedReading => ({
  at: h.at.getTime(),
  segments: h.segments.map((g): [number, number, string, boolean] => [g.from, g.to, g.playlistId, g.takeover]),
});
const observeWeek = (week: ReturnType<typeof weekOf>): ObservedWeek => ({
  dates: week.map((d) => d.date),
  hours: week.map((d) => d.hours.map((h) => h && { ...observeReading(h), again: h.again ? observeReading(h.again) : null })),
});

const isWeek = (v: unknown): v is ObservedWeek => typeof v === 'object' && v !== null && 'dates' in v && 'hours' in v;
const weekIn = (trace: readonly Observation[], checkpoint: string): ObservedWeek | undefined => {
  const v = seen(trace, checkpoint);
  return isWeek(v) ? v : undefined;
};

/** The expected week in `timezone`: its dates and hours, and at each local minute what the rule says plays. */
function expectWeek(at: number, timezone: string, schedule: readonly Entry[]) {
  const shape = weekHolding(at, timezone);
  const plays = playsOver(schedule, DEFAULT, timezone);
  const read = (r: ModelReading) => ({ first: r.first, minutes: r.minutes.map((m) => m && plays(m.at)) });
  return {
    dates: shape.dates,
    hours: shape.hours.map((day) => day.map((h) => ({ ...read(h), again: h.again && read(h.again) }))),
  };
}
type ExpectedWeek = ReturnType<typeof expectWeek>;

type ExpectedReading = ExpectedWeek['hours'][number][number];

/** One reading's layout: where it starts, and segments that tile it from its first minute read. */
function checkReading(law: string, where: string, got: ObservedReading | null | undefined, owed: Pick<ExpectedReading, 'first' | 'minutes'> | undefined) {
  const at = differs(
    'week',
    law,
    got ? new Date(got.at).toISOString() : null,
    owed?.first === undefined ? null : new Date(owed.first).toISOString(),
    `${where} starts elsewhere`,
  );
  if (at || !got || !owed) return at;
  const s = got.segments;
  const first = owed.minutes.findIndex(Boolean);
  const tiles = s.length > 0 && s[0]?.[0] === first && s.at(-1)?.[1] === 60 && s.every((g, i) => g[0] < g[1] && (i === 0 || s[i - 1]?.[1] === g[0]));
  const maximal = s.every((g, i) => i === 0 || s[i - 1]?.[2] !== g[2] || s[i - 1]?.[3] !== g[3]);
  if (!tiles || !maximal)
    return violation('week', `${where}: segments ${JSON.stringify(s)} do not tile the hour from minute ${first} in runs of what plays`, law);
  return undefined;
}

/**
 * The layout law: the dates, which hours exist and where each starts, which have a second reading and where it starts,
 * and segments that tile each reading from its first minute.
 */
function checkLayout(law: string, observed: ObservedWeek | undefined, expected: ExpectedWeek): Verdict | undefined {
  if (!observed) return violation('week', 'the week view returned no week', law);
  const dates = differs('week', law, observed.dates, expected.dates);
  if (dates) return dates;
  for (const [d, day] of expected.hours.entries())
    for (const [h, hour] of day.entries()) {
      const got = observed.hours[d]?.[h];
      const where = `${expected.dates[d]} hour ${h}`;
      const v = checkReading(law, where, got, hour) ?? (got && checkReading(law, `${where}, read again`, got.again, hour.again));
      if (v) return v;
    }
  return undefined;
}

/** What the week view draws at minute `m` of an hour: the segment holding it. */
const drawnAt = (segments: readonly [number, number, string, boolean][], m: number) => segments.find(([from, to]) => from <= m && m < to);

/** The minute law: every local minute the view draws, in either reading of its hour, plays what the rule says. */
function checkMinutes(law: string, observed: ObservedWeek, expected: ExpectedWeek): Verdict | undefined {
  for (const [d, day] of expected.hours.entries())
    for (const [h, hour] of day.entries()) {
      const got = observed.hours[d]?.[h];
      const readings = [
        [got, hour, ''],
        [got?.again, hour.again, ', read again'],
      ] as const;
      for (const [drew, read, again] of readings) {
        if (!drew || !read) continue;
        for (const [m, owed] of read.minutes.entries()) {
          if (!owed) continue;
          const drawn = drawnAt(drew.segments, m);
          const minute = `${expected.dates[d]} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}${again}`;
          const v = differs(
            'week',
            law,
            drawn && { playlist: drawn[2], takeover: drawn[3] },
            { playlist: owed.playlistId, takeover: owed.takeover },
            `${minute} draws another playlist`,
          );
          if (v) return v;
        }
      }
    }
  return undefined;
}

// ------------------------------------------------------------------------------------------------ reach

const STATES = [
  'clock change in the week',
  'overnight window',
  'a 24-hour window',
  'a one-sided window',
  'bound inside an hour',
  'bound off the minute',
  'tie: target',
  'tie: later startsAt',
  'tie: takeovers alike',
  'tie: added later',
  'tie: added at once, by id',
  'tie: a draft added before a published entry',
  'removed entry',
  'entry for another screen',
  'last date in the week',
  'published version aimed or timed otherwise',
  'nothing scheduled',
  'groups changed since the publish',
  'zone changed since the publish',
  'an edge in a repeated hour',
  'an edge in a skipped hour',
  "a takeover in a repeated hour's second reading",
] as const;
type State = (typeof STATES)[number];

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * A clock change in the published week with a published entry's edge in the readings it changes: in the stretch it
 * repeats or at its end, or in the time it skips. Read in the screen's zone at the publish.
 */
function changeStates(plan: Plan, firstAt: number, lastAt: number): State[] {
  const zone = plan.then.timezone;
  const out: State[] = [];
  for (const [at, next] of ZONES[zone]?.changes ?? []) {
    if (at < firstAt || at >= lastAt) continue;
    const before = offsetAt(zone, at - 1);
    const midnight = Date.parse(`${localTime(at, zone).date}T00:00:00Z`);
    const [low, high] = [at + Math.min(before, next) * 60_000, at + Math.max(before, next) * 60_000];
    const edges = plan.entries.flatMap((e) => [e.live?.from, e.live?.to].flatMap((x) => (x ? [midnight + minutesOf(x) * 60_000] : [])));
    if (next < before && edges.some((w) => w >= low && w <= high)) out.push('an edge in a repeated hour');
    if (next > before && edges.some((w) => w >= low && w < high)) out.push('an edge in a skipped hour');
  }
  return out;
}

/** The model's entries for a plan's schedule as drafted. */
const drafted = (plan: Plan): Drafted[] => asDrafted(plan.entries, modelScreen(plan.now));
const isDraft = (e: Drafted) => !e.published || e.draftChanged;

/** Ties the rule breaks at some quarter hour of the week: read off the plan with the model's own parts. */
function ties(schedule: readonly Drafted[], at: number, timezone: string): State[] {
  const out = new Set<State>();
  const { hours } = weekHolding(at, timezone);
  const alone = schedule.map((e) => ({ e, applies: ruleOver([e], timezone) }));
  for (const day of hours)
    for (const hour of day)
      for (const q of [0, 15, 30, 45]) {
        const m = hour.minutes[q];
        if (!m) continue;
        const live = alone.filter((a) => a.applies(m.at)).map((a) => a.e);
        const top = Math.max(...live.map((e) => e.priority));
        const tied = live.filter((e) => e.priority === top);
        for (const a of tied)
          for (const b of tied) {
            if (a === b) continue;
            if (a.target !== b.target) out.add('tie: target');
            else if (a.startsAt !== b.startsAt) out.add('tie: later startsAt');
            else {
              if (a.startsAt !== null) out.add('tie: takeovers alike');
              if (a.createdAt === b.createdAt) out.add('tie: added at once, by id');
              else out.add('tie: added later');
              if (isDraft(a) && !isDraft(b) && a.createdAt < b.createdAt) out.add('tie: a draft added before a published entry');
            }
          }
      }
  return [...out];
}

const sameAim = (a: Pick<Entry, 'target' | 'groupId' | 'screenId'>, b: Pick<Entry, 'target' | 'groupId' | 'screenId'>) =>
  a.target === b.target && a.groupId === b.groupId && a.screenId === b.screenId;
const TIMING = ['from', 'to', 'startDate', 'endDate', 'startsAt', 'endsAt'] as const;
/** Whether a published entry's draft aims or times it otherwise than screens have it. */
const movedOn = (e: ScheduleEntryView) =>
  e.live !== null && e.draftChanged && (!sameAim(e, e.live) || e.days?.join() !== e.live.days?.join() || TIMING.some((k) => e[k] !== e.live?.[k]));

function reachedWeek(plan: Plan): State[] {
  const out = new Set<State>(ties(drafted(plan), plan.at, plan.now.timezone));
  const shape = weekHolding(plan.at, plan.now.timezone);
  const firstAt = shape.hours[0]?.[0]?.first ?? plan.at;
  const lastAt = firstAt + 7 * 86_400_000;
  if (offsetAt(plan.now.timezone, firstAt) !== offsetAt(plan.now.timezone, lastAt)) out.add('clock change in the week');
  for (const state of changeStates(plan, firstAt, lastAt)) out.add(state);
  const again = shape.hours.flat().flatMap((h) => h.again?.minutes.flatMap((m) => (m ? [m.at] : [])) ?? []);
  const takeovers = plan.entries.flatMap((e) =>
    [e, e.live].flatMap((v) => (v?.startsAt && v.endsAt ? [{ start: Date.parse(v.startsAt), end: Date.parse(v.endsAt) }] : [])),
  );
  if (takeovers.some(({ start, end }) => again.some((t) => start <= t && t < end))) out.add("a takeover in a repeated hour's second reading");
  const screen = modelScreen(plan.now);
  if (plan.entries.length === 0) out.add('nothing scheduled');
  if (plan.now.timezone !== plan.then.timezone) out.add('zone changed since the publish');
  const groupEntry = plan.entries.some((e) => e.live?.target === 'group');
  if (groupEntry && plan.now.groups.toSorted().join() !== plan.then.groups.toSorted().join()) out.add('groups changed since the publish');
  for (const e of plan.entries) {
    if (!reaches(e, screen)) out.add('entry for another screen');
    else if (e.deleted) out.add('removed entry');
    else if (e.endDate !== null && shape.dates.slice(0, 6).includes(e.endDate)) out.add('last date in the week');
    if (e.from !== null && e.to !== null && e.to < e.from) out.add('overnight window');
    if (e.from !== null && e.from === e.to) out.add('a 24-hour window');
    if ((e.from === null) !== (e.to === null)) out.add('a one-sided window');
    if (movedOn(e)) out.add('published version aimed or timed otherwise');
    for (const b of [e.startsAt, e.endsAt]) {
      if (b === null) continue;
      const t = Date.parse(b);
      if (t > firstAt && t < lastAt && (t - firstAt) % 3_600_000 !== 0) out.add(t % 60_000 ? 'bound off the minute' : 'bound inside an hour');
    }
  }
  return [...out];
}

const sched = (over: Partial<ScheduleVersion> = {}): ScheduleVersion => ({
  kind: 'schedule',
  playlist: 0,
  priority: 0,
  aim: 0,
  from: null,
  to: null,
  days: null,
  startDate: null,
  endDate: null,
  ...over,
});
/** A takeover on Wednesday 10:00–12:00 UTC, inside the week the Thursday `at` shows in every zone. */
const takeover = (over: Partial<TakeoverVersion> = {}): TakeoverVersion => ({
  kind: 'takeover',
  playlist: 2,
  aim: 0,
  startsAt: 2 * 96 + 40,
  length: 8,
  offMinute: false,
  ...over,
});
/** A published entry, its draft unchanged unless `over` says otherwise. */
const entry = (draft: Version, over: Partial<EntryHistory> = {}): EntryHistory => ({
  idKey: 0,
  createdAt: 1,
  draft,
  live: draft,
  state: 1,
  publishedAt: 1,
  deleted: false,
  ...over,
});
/** Thursday 00:00 UTC, so the week shown is the one named in every zone. */
const THURSDAY = 3 * 96;

/** The zones with a clock change in 2026, and the week holding one. */
const CHANGES: readonly (readonly [zone: string, week: number])[] = [
  ['America/New_York', 0],
  ['America/St_Johns', 3],
  ['Australia/Lord_Howe', 1],
  ['Australia/Lord_Howe', 2],
];

const NEW_YORK = ZONE_NAMES.indexOf('America/New_York');
const LORD_HOWE = ZONE_NAMES.indexOf('Australia/Lord_Howe');
/**
 * The cases #808 decides, each one published entry for every screen: the zone, the week of its change, and the window
 * in quarter hours. New York reads 01:00–02:00 twice on 2026-11-01 and skips 02:00–03:00 on 2026-03-08; Lord Howe
 * Island reads 01:30–02:00 twice on 2026-04-05 and skips 02:00–02:30 on 2026-10-04.
 */
const SPANS: readonly (readonly [name: string, zone: number, week: number, from: number, to: number, repeats: boolean])[] = [
  ['New York, clocks back: 01:00–01:30 plays once', NEW_YORK, 3, 4, 6, true],
  ['New York, clocks back: 00:00–01:30 ends at the first 01:30', NEW_YORK, 3, 0, 6, true],
  ['New York, clocks back: 01:30–03:00 plays through the repeated hour', NEW_YORK, 3, 6, 12, true],
  ['New York, clocks forward: 02:30–04:00 starts at the jump', NEW_YORK, 0, 10, 16, false],
  ['New York, clocks forward: 00:00–02:30 ends at the jump', NEW_YORK, 0, 0, 10, false],
  ['New York, clocks forward: 02:00–02:30 does not play', NEW_YORK, 0, 8, 10, false],
  ['Lord Howe Island, clocks back: 01:30–02:00 plays through the repeated half hour', LORD_HOWE, 1, 6, 8, true],
  ['Lord Howe Island, clocks forward: 02:00–02:30 does not play', LORD_HOWE, 2, 8, 10, false],
];

const constructed: ConstructedHistory<History>[] = [
  ...SPANS.map(
    ([name, zone, week, from, to, repeats]): ConstructedHistory<History> => ({
      name,
      enters: [repeats ? 'an edge in a repeated hour' : 'an edge in a skipped hour'],
      build: (h): History => ({ ...h, zone, zoneThen: null, week, at: THURSDAY + 48, entries: [entry(sched({ from, to, playlist: 1 }))] }),
    }),
  ),
  ...CHANGES.map(
    ([zone, week]): ConstructedHistory<History> => ({
      name: `${zone}'s clock change in the week of ${WEEKS[week]}`,
      enters: ['clock change in the week'],
      // An entry for 03:00–04:00, as in #804.
      build: (h): History => ({ ...h, zone: ZONE_NAMES.indexOf(zone), week, at: THURSDAY + 48, entries: [entry(sched({ from: 12, to: 16, playlist: 1 }))] }),
    }),
  ),
  {
    // #821: 01:15–01:45 EST, the second 01:00–02:00 the night New York falls back (06:15Z on Sunday 2026-11-01).
    name: "New York, clocks back: a takeover in the repeated hour's second reading",
    enters: ["a takeover in a repeated hour's second reading"],
    build: (h): History => ({
      ...h,
      zone: NEW_YORK,
      zoneThen: null,
      week: 3,
      at: THURSDAY + 48,
      entries: [entry(takeover({ startsAt: 6 * 96 + 25, length: 2 }))],
    }),
  },
  {
    name: 'an entry from late evening past midnight',
    enters: ['overnight window'],
    build: (h): History => ({ ...h, entries: [entry(sched({ from: 88, to: 8, playlist: 1 })), ...h.entries.slice(1)] }),
  },
  {
    name: 'an entry from 09:00 to 09:00, 24 hours (#801)',
    enters: ['a 24-hour window'],
    build: (h): History => ({
      ...h,
      at: THURSDAY + 48,
      entries: [entry(sched({ from: 36, to: 36, days: [3], playlist: 1, priority: 2 })), ...h.entries.slice(1)],
    }),
  },
  {
    name: 'an entry with only a from, and one with only a to',
    enters: ['a one-sided window'],
    build: (h): History => ({
      ...h,
      entries: [entry(sched({ from: 72, playlist: 1, priority: 1 })), entry(sched({ to: 32, playlist: 2, priority: 1, aim: 3 }), { idKey: 1 })],
    }),
  },
  ...([false, true] as const).map(
    (offMinute): ConstructedHistory<History> => ({
      name: offMinute ? 'a takeover starting 30 seconds past a quarter hour' : 'a takeover starting and ending inside an hour',
      enters: [offMinute ? 'bound off the minute' : 'bound inside an hour'],
      build: (h): History => {
        // Wednesday, a quarter or three past a UTC hour: one of its bounds is inside a local hour in every zone.
        const startsAt = 2 * 96 + 4 * (((h.at % 24) + 24) % 24) + 1 + 2 * (h.nudge % 2);
        return { ...h, at: THURSDAY, entries: [entry(takeover({ startsAt, length: 3, offMinute })), ...h.entries.slice(1)] };
      },
    }),
  ),
  {
    // A takeover ending at 06:59:30 EST: its last minute is still drawn as the takeover, and the hour's segments tile it
    // to minute 60, none starting at 60 (the week laws' layout check; M3-19, to the minute). The tools take any instant for
    // a bound.
    name: 'a takeover ending 30 seconds before an hour',
    enters: ['bound off the minute'],
    build: (h): History => ({
      ...h,
      zone: NEW_YORK,
      zoneThen: null,
      week: 4,
      at: THURSDAY,
      entries: [entry(takeover({ startsAt: 2 * 96 + 44, length: 4, endsEarly: true }))],
    }),
  },
  {
    name: 'two entries of one priority, every screen and the screen',
    enters: ['tie: target'],
    // Alone: a generated entry above them at every hour would leave no tie (seed 2161436436).
    build: (h): History => ({ ...h, entries: [entry(sched({ aim: 3, playlist: 1 })), entry(sched({ aim: 0, playlist: 2 }), { idKey: 1 })] }),
  },
  {
    name: 'two takeovers, the later started listed first',
    enters: ['tie: later startsAt'],
    // The second starts an hour earlier and ends after the first: only the later start puts the first on top.
    build: (h): History => ({
      ...h,
      at: THURSDAY,
      entries: [
        entry(takeover({ playlist: 1, aim: 3 }), { idKey: 5, createdAt: 1 }),
        entry(takeover({ startsAt: 2 * 96 + 36, length: 16, aim: 3 }), { createdAt: 2 }),
      ],
    }),
  },
  {
    name: 'two takeovers alike, bounds and all',
    enters: ['tie: takeovers alike'],
    build: (h): History => ({
      ...h,
      at: THURSDAY,
      entries: [entry(takeover({ playlist: 1, aim: 1 }), { idKey: 3, createdAt: 2 }), entry(takeover({ playlist: 0, aim: 1 }), { createdAt: 1, idKey: 4 })],
      groupsNow: ['grp_front'],
    }),
  },
  {
    name: 'a draft and a published entry alike, the published one added later',
    enters: ['tie: added later', 'tie: a draft added before a published entry'],
    // The draft's id sorts last, and drafts went after published entries before #811: only the order added puts it first.
    build: (h): History => ({
      ...h,
      entries: [entry(sched({ aim: 3, playlist: 1 }), { idKey: 0, createdAt: 2 }), entry(sched({ aim: 3, playlist: 2 }), { idKey: 5, state: 0, createdAt: 1 })],
    }),
  },
  {
    name: 'two published entries alike, the one added later published first',
    enters: ['tie: added later'],
    // Its id sorts first and it was published first: only the order added puts it last, so it wins (#811).
    build: (h): History => ({
      ...h,
      entries: [
        entry(sched({ aim: 0, playlist: 1 }), { idKey: 5, createdAt: 1, publishedAt: 3 }),
        entry(sched({ aim: 0, playlist: 2 }), { createdAt: 2, publishedAt: 1 }),
      ],
    }),
  },
  {
    name: 'two entries alike, added at once',
    enters: ['tie: added at once, by id'],
    // The later id wins, though it was published first.
    build: (h): History => ({
      ...h,
      groupsNow: ['grp_front'],
      entries: [entry(sched({ aim: 1, playlist: 1 }), { idKey: 4, publishedAt: 1 }), entry(sched({ aim: 1, playlist: 2 }), { idKey: 1, publishedAt: 3 })],
    }),
  },
  {
    name: 'a removed entry that would win',
    enters: ['removed entry'],
    build: (h): History => ({ ...h, entries: [entry(sched({ aim: 3, priority: 2, playlist: 1 }), { deleted: true }), ...h.entries.slice(1)] }),
  },
  {
    name: 'an entry for another screen that would win',
    enters: ['entry for another screen'],
    build: (h): History => ({ ...h, entries: [entry(sched({ aim: 4, priority: 2, playlist: 1 })), ...h.entries.slice(1)] }),
  },
  {
    name: 'an entry whose last date is the Wednesday',
    enters: ['last date in the week'],
    build: (h): History => ({ ...h, at: THURSDAY + 48, entries: [entry(sched({ aim: 3, priority: 2, playlist: 1, endDate: 2 }))] }),
  },
  {
    name: 'a published entry whose draft aims and times it otherwise',
    enters: ['published version aimed or timed otherwise'],
    build: (h): History => ({
      ...h,
      entries: [
        entry(sched({ aim: 0, priority: 2, playlist: 1, from: 24, to: 48 }), { state: 2, live: sched({ aim: 3, priority: 2, playlist: 1, from: 48, to: 72 }) }),
      ],
    }),
  },
  {
    name: 'nothing scheduled: the default all week',
    enters: ['nothing scheduled'],
    build: (h): History => ({ ...h, entries: [] }),
  },
  {
    name: 'a group entry, the screen in the group now and not at the publish',
    enters: ['groups changed since the publish'],
    build: (h): History => ({ ...h, groupsNow: ['grp_front'], groupsThen: [], entries: [entry(sched({ aim: 1, priority: 2, playlist: 1 }))] }),
  },
  {
    name: 'a screen moved to another zone since the publish',
    enters: ['zone changed since the publish'],
    build: (h): History => ({
      ...h,
      zoneThen: (h.zone + 1) % ZONE_NAMES.length,
      entries: [entry(sched({ aim: 0, priority: 1, playlist: 1, from: 36, to: 68 }))],
    }),
  },
];

/** Corrupts the first minute of the first hour drawn: another playlist in its first segment. */
const anotherPlaylist =
  (checkpoint: string) =>
  (trace: readonly Observation[]): readonly Observation[] | undefined => {
    const week = weekIn(trace, checkpoint);
    const d = week?.hours.findIndex((day) => day.some(Boolean)) ?? -1;
    const day = week?.hours[d];
    const h = day?.findIndex(Boolean) ?? -1;
    const hour = day?.[h];
    if (!week || !day || !hour) return undefined;
    const [from, to, playlist, takeover] = hour.segments[0] ?? [0, 60, DEFAULT, false];
    const wrong = playlist === DEFAULT ? 'p0' : DEFAULT;
    const segments: [number, number, string, boolean][] = [[from, from + 1, wrong, takeover], [from + 1, to, playlist, takeover], ...hour.segments.slice(1)];
    const hours = week.hours.map((dd, i) => (i === d ? dd.map((x, j) => (j === h ? { ...hour, segments: segments.filter((g) => g[0] < g[1]) } : x)) : dd));
    return trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: { ...week, hours } } : o));
  };

/** Corrupts every hour's second reading: the default throughout, as if no takeover cut in (#821). */
const againDefault =
  (checkpoint: string) =>
  (trace: readonly Observation[]): readonly Observation[] | undefined => {
    const week = weekIn(trace, checkpoint);
    const quiet = (r: ObservedReading): ObservedReading => ({ ...r, segments: [[r.segments[0]?.[0] ?? 0, 60, DEFAULT, false]] });
    const hours = week?.hours.map((d) => d.map((h) => h && { ...h, again: h.again && quiet(h.again) }));
    return week && hours && trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: { ...week, hours } } : o));
  };

/** 5 generated histories per seed (`test` runs a fixed seed and a pinned one); a nightly run scales it with ORACLE_RUNS_MULTIPLIER. */
const campaign = { runs: 5, fixedSeeds: [20261203], bases: 1 };
/** The states a property requires, the constructed histories that enter only those, and the rest of `all` counted. */
function reach<S extends string, H>(required: readonly S[], all: readonly S[], made: readonly ConstructedHistory<H>[]) {
  return {
    states: required,
    measured: all.filter((s) => !required.includes(s)),
    constructed: made.filter((c) => c.enters.every((s) => required.some((r) => r === s))),
  };
}
const RULE =
  'docs/architecture.md, Schedule rules; packages/contract/src/shapes.ts, ScheduleEntry and TimeWindow; #801 (owner, 2026-12-03: `from` equal to `to` is 24 hours, a missing `from` 00:00 and `to` 24:00); #808 (owner, 2026-12-04: a window is one span per local date across a clock change)';
const RULES = 'apps/cms/README.md, Decided rules';
const ADDED =
  "packages/contract/src/shapes.ts, ScheduleEntry and ScreenManifest.schedule (a screen's entries in the order they were added; an edit keeps an entry's place; owner, 2026-12-04, #811)";
const LIMITS = "The zones in the model's table, in 2026 only. Windows on quarter hours, takeovers' bounds on them or 30 s past, or an end 30 s before one.";

// ------------------------------------------------------------------------------------------------ the week view, as drafted

const weekDriver = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) =>
  stepper(observe)('week', () =>
    observeWeek(
      weekOf({
        screen: { id: SCREEN.id, timezone: plan.now.timezone },
        groups: cmsGroups(plan.now),
        entries: plan.entries,
        defaultPlaylistId: DEFAULT,
        at: new Date(plan.at),
      }),
    ),
  );
const weekModel = (plan: Plan) => expectWeek(plan.at, plan.now.timezone, drafted(plan));

oracleProperty({
  id: 'schedule.week-layout',
  law: {
    statement:
      "For every schedule, screen and instant, the week view's dates are the seven local dates, Monday first, of the screen's week holding the instant; each hour of a date is null exactly when no instant reads that local hour in the screen's zone, and otherwise starts at the first instant that does; an hour the clock reads twice has a second reading, starting at the first instant it reads that hour again, and no other hour has one; and each reading's segments run without gaps from its first minute read to minute 60, each a maximal run of one playlist and takeover mark.",
    authority: `M3-19 ("A week view showing what each screen plays when", to the minute, and a day the clocks change); ${RULES} (Clock changes; owner, 2026-12-03, #804); new law, owner approves: Monday first, and an hour a change skips shown as null`,
    limits: LIMITS,
  },
  owns: ['src/lib/schedule.ts#weekOf'],
  histories: { arbitrary: historyArb, ...campaign, ...reach(['clock change in the week'], STATES, constructed) },
  resolve,
  model: weekModel,
  reached: reachedWeek,
  driver: weekDriver,
  check: (_plan, trace, expected) => checkLayout('week layout', weekIn(trace, 'week'), expected) ?? pass,
  calibrations: [
    {
      name: 'a week one day late',
      law: 'week layout',
      history: { constructed: "America/New_York's clock change in the week of 2026-03-02" },
      corrupt: (trace) => {
        const week = weekIn(trace, 'week');
        return week && trace.map((o) => (o.checkpoint === 'week' ? { ...o, value: { ...week, dates: week.dates.map((d) => addDays(d, 1)) } } : o));
      },
    },
    {
      name: "Lord Howe's hours on the half hour after its change (#804)",
      law: 'week layout',
      history: { constructed: "Australia/Lord_Howe's clock change in the week of 2026-09-28" },
      corrupt: (trace) => {
        const week = weekIn(trace, 'week');
        const late = (h: ObservedWeek['hours'][number][number]) => h && { ...h, at: h.at + 30 * 60_000 };
        return (
          week && trace.map((o) => (o.checkpoint === 'week' ? { ...o, value: { ...week, hours: week.hours.map((d, i) => (i === 6 ? d.map(late) : d)) } } : o))
        );
      },
    },
    {
      name: "Lord Howe's repeated half hour drawn once (#821)",
      law: 'week layout',
      history: { constructed: "Australia/Lord_Howe's clock change in the week of 2026-03-30" },
      corrupt: (trace) => {
        const week = weekIn(trace, 'week');
        const hours = week?.hours.map((d) => d.map((h) => h && { ...h, again: null }));
        return week && hours && trace.map((o) => (o.checkpoint === 'week' ? { ...o, value: { ...week, hours } } : o));
      },
    },
  ],
});

const DRAFT_STATES: State[] = [
  "a takeover in a repeated hour's second reading",
  'overnight window',
  'a 24-hour window',
  'a one-sided window',
  'bound inside an hour',
  'bound off the minute',
  'tie: target',
  'tie: later startsAt',
  'tie: takeovers alike',
  'tie: added later',
  'tie: added at once, by id',
  'tie: a draft added before a published entry',
  'removed entry',
  'entry for another screen',
  'last date in the week',
];

oracleProperty({
  id: 'schedule.week-plays',
  law: {
    statement:
      "For every schedule as drafted (the current entries, group membership and screen zone), every whole minute the week view draws, in either reading of a repeated hour, plays what the schedule rule picks at that instant in the screen's zone among the entries that reach the screen and are not removed, in the order a publish lists them (the order they were added, drafts and published alike, then id): the highest priority, then screen over group over org, then the later startsAt (none earliest), then the later in that order; else the default playlist. It is marked a takeover exactly when the entry that wins has an endsAt.",
    authority: `${RULE}; ${ADDED}; packages/tools/README.md, Schedule; ${RULES} (Draft ties; owner, 2026-12-03); M3-19 (to the minute)`,
    limits: LIMITS,
  },
  owns: ['src/lib/schedule.ts#weekOf'],
  histories: { arbitrary: historyArb, ...campaign, ...reach(DRAFT_STATES, STATES, constructed) },
  resolve,
  model: weekModel,
  reached: reachedWeek,
  driver: weekDriver,
  check: (_plan, trace, expected) => {
    const week = weekIn(trace, 'week');
    return checkLayout('week plays', week, expected) ?? (week && checkMinutes('week plays', week, expected)) ?? pass;
  },
  calibrations: [
    {
      name: 'another playlist for a minute',
      law: 'week plays',
      history: { constructed: 'two entries alike, added at once' },
      corrupt: anotherPlaylist('week'),
    },
    {
      name: "the default through a takeover in the repeated hour's second reading (#821)",
      law: 'week plays',
      history: { constructed: "New York, clocks back: a takeover in the repeated hour's second reading" },
      corrupt: againDefault('week'),
    },
    {
      name: 'plays the day after its last date',
      law: 'week plays',
      history: { constructed: 'an entry whose last date is the Wednesday' },
      corrupt: (trace) => {
        const week = weekIn(trace, 'week');
        const thursday = (d: ObservedWeek['hours'][number]) =>
          d.map((h) => h && { ...h, segments: h.segments.map((g): [number, number, string, boolean] => [g[0], g[1], 'p1', false]) });
        return (
          week && trace.map((o) => (o.checkpoint === 'week' ? { ...o, value: { ...week, hours: week.hours.map((d, i) => (i === 3 ? thursday(d) : d)) } } : o))
        );
      },
    },
  ],
});

// ------------------------------------------------------------------------------------------------ as screens have it, beside the player

const hash = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * What the publish compiles for the screen: each live version, ordered by when it was added, over the screen as it was
 * then, with `playlistIds` and the default as the playlists it has.
 */
async function compiled(plan: Plan, playlistIds: readonly string[] = PLAYLISTS) {
  const schedule = plan.entries.flatMap((e): TargetedEntry[] => {
    const v = e.live;
    if (!v) return [];
    const targetId = targetIdOf(v);
    return [
      {
        id: e.id,
        playlist: v.playlistId,
        priority: v.priority,
        target: v.target,
        order: e.createdAt,
        ...(targetId === undefined ? {} : { targetId }),
        ...(v.startDate ? { startDate: v.startDate } : {}),
        ...(v.endDate ? { endDate: v.endDate } : {}),
        ...(v.days ? { days: v.days } : {}),
        ...(v.from ? { from: v.from } : {}),
        ...(v.to ? { to: v.to } : {}),
        ...(v.startsAt ? { startsAt: v.startsAt } : {}),
        ...(v.endsAt ? { endsAt: v.endsAt } : {}),
      },
    ];
  });
  return compileScreen(
    {
      screen: { id: SCREEN.id, name: SCREEN.name, timezone: plan.then.timezone, orientation: 'landscape' },
      groups: plan.then.groups,
      templates: {},
      files: {},
      spots: [],
      playlists: [DEFAULT, ...playlistIds].map((id) => ({ id, name: id, transition: { type: 'cut' as const }, items: [] })),
      dataSources: [],
      schedule,
      defaultPlaylist: DEFAULT,
    },
    { hash, now: new Date(0) },
  );
}

/** The player's answers: the instant asked, the playlist, and whether a takeover plays it. */
const isAsked = (v: unknown): v is [number, string, boolean][] => Array.isArray(v) && v.every((x) => Array.isArray(x) && x.length === 3);

const liveDriver = async (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const step = stepper(observe);
  step('week', () =>
    observeWeek(
      weekOf({
        screen: { id: SCREEN.id, timezone: plan.then.timezone },
        groups: cmsGroups(plan.then),
        entries: publishedEntries(plan.entries),
        defaultPlaylistId: DEFAULT,
        at: new Date(plan.at),
      }),
    ),
  );
  const { manifest, problems } = await compiled(plan);
  if (!manifest) return observe('player', { problems });
  const view = scheduleOf(manifest);
  step('player', () =>
    plan.asked.map((at): [number, string, boolean] => {
      const p = playing(view, new Date(at));
      return [at, p.playlist, p.takeover !== undefined];
    }),
  );
};

function expectPublished(plan: Plan) {
  const schedule = asPublished(plan.entries, plan.then);
  const plays = playsOver(schedule, DEFAULT, plan.then.timezone);
  return {
    ...expectWeek(plan.at, plan.then.timezone, schedule),
    player: plan.asked.map((at): [number, string, boolean] => {
      const owed = plays(at);
      return [at, owed.playlistId, owed.takeover];
    }),
  };
}

const PUBLISHED_STATES: State[] = [
  'an edge in a repeated hour',
  "a takeover in a repeated hour's second reading",
  'an edge in a skipped hour',
  'removed entry',
  'tie: added later',
  'published version aimed or timed otherwise',
  'nothing scheduled',
  'groups changed since the publish',
  'zone changed since the publish',
  'bound off the minute',
];

oracleProperty({
  id: 'schedule.week-as-published',
  law: {
    statement:
      "For every publish, given its own snapshot (each entry as published, a removal or a change not yet published left as it was, a draft never published left out; group membership and the screen's zone as they were at that publish): every whole minute the week view over publishedEntries draws, and the player's pick (player-core's playing over the manifest compileScreen makes from that snapshot) at each instant the plan samples, play what the schedule rule picks among those published versions. The player must answer at every sampled instant.",
    authority: `${RULE}; ${ADDED}; packages/tools/README.md, Schedule ("Entry views carry live, the published version"); docs/architecture.md, Player; #181 (Save and publish); ${RULES} (Which week a view shows; owner, 2026-12-03)`,
    limits: `${LIMITS} The player is sampled at each quarter hour, each minute what plays changes, each quarter hour of a repeated hour's second reading, and each takeover bound and the millisecond before it. Not compared: a screen's older or fallback manifest, an untrusted clock (#801's alert takeovers), and drafts the next publish may promote.`,
  },
  owns: ['src/lib/schedule.ts#weekOf', 'src/lib/schedule.ts#publishedEntries'],
  histories: { arbitrary: historyArb, ...campaign, ...reach(PUBLISHED_STATES, STATES, constructed) },
  resolve,
  model: expectPublished,
  reached: reachedWeek,
  driver: liveDriver,
  check: (_plan, trace, expected) => {
    const week = weekIn(trace, 'week');
    const cms = checkLayout('as published', week, expected) ?? (week && checkMinutes('as published', week, expected));
    if (cms) return cms;
    const asked = seen(trace, 'player');
    if (!isAsked(asked) || asked.length === 0) return violation('player', `the player gave no answers: ${JSON.stringify(asked)}`, 'as published');
    for (const [i, owed] of expected.player.entries()) {
      const v = differs('player', 'as published', asked[i], owed, `the player at ${new Date(owed[0]).toISOString()} picks another playlist`);
      if (v) return v;
    }
    return differs('player', 'as published', asked.length, expected.player.length, 'the player answered at other instants') ?? pass;
  },
  calibrations: [
    {
      name: 'the CMS shows a removal before it is published',
      law: 'as published',
      history: { constructed: 'a removed entry that would win' },
      corrupt: anotherPlaylist('week'),
    },
    {
      name: "the CMS draws the default where the player plays a takeover in the repeated hour's second reading (#821)",
      law: 'as published',
      history: { constructed: "New York, clocks back: a takeover in the repeated hour's second reading" },
      corrupt: againDefault('week'),
    },
    {
      name: 'the player picks the default',
      law: 'as published',
      history: { constructed: 'a removed entry that would win' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'player' && isAsked(o.value) ? { ...o, value: o.value.map(([at]) => [at, DEFAULT, false]) } : o)),
    },
    {
      name: 'the player is never asked when nothing is scheduled',
      law: 'as published',
      history: { constructed: 'nothing scheduled: the default all week' },
      corrupt: (trace) => trace.filter((o) => o.checkpoint !== 'player'),
    },
    {
      name: 'the player plays 01:00–01:30 again in the repeated hour',
      law: 'as published',
      history: { constructed: 'New York, clocks back: 01:00–01:30 plays once' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'player' && isAsked(o.value)
            ? {
                ...o,
                value: o.value.map(([at, p, t]) => (at >= Date.UTC(2026, 10, 1, 6) && at < Date.UTC(2026, 10, 1, 6, 30) ? [at, 'p1', false] : [at, p, t])),
              }
            : o,
        ),
    },
  ],
});

// ------------------------------------------------------------------------------------------------ the entry preview

interface PreviewPlan extends Plan {
  draft: Parameters<typeof entryPreview>[0]['draft'];
}

const NAMES: Record<string, string> = { p0: 'Breakfast', p1: 'Lunch', p2: 'Flash' };
const nameOf = (id: string) => NAMES[id] ?? id;

function resolvePreview(h: PreviewHistory): PreviewPlan {
  const plan = resolve(h);
  const replaced = h.draft.replaces === null ? undefined : plan.entries[h.draft.replaces];
  const draft = {
    playlistId: PLAYLISTS[h.draft.playlist] ?? 'p0',
    priority: h.draft.priority,
    ...windowOf(h.draft, mondayOf(h)),
    replaces: replaced ?? null,
  };
  return { ...plan, draft };
}

/**
 * The draft as the model's entry: aimed at the screen, a draft with the id and place of the entry it changes, or a new
 * one, which is the newest (README, Draft ties).
 */
function draftEntry(plan: PreviewPlan): Drafted {
  const { replaces, playlistId, ...rest } = plan.draft;
  const replaced = plan.entries.find((e) => e.id === replaces?.id);
  return {
    id: replaced?.id ?? 'new',
    playlistId,
    ...rest,
    target: 'screen',
    groupId: null,
    screenId: SCREEN.id,
    startsAt: null,
    endsAt: null,
    deleted: false,
    published: false,
    draftChanged: true,
    publishedAt: null,
    createdAt: replaced?.createdAt ?? Number.POSITIVE_INFINITY,
  };
}

/**
 * Over the week's local minutes, a repeated one read twice: those the draft would play alone, and who wins each of them over everything as
 * drafted. An edit keeps its entry's place in the draft order; a new entry goes last (README, Draft ties).
 */
function expectPreview(plan: PreviewPlan) {
  const mine = draftEntry(plan);
  const screen = modelScreen(plan.now);
  const others = plan.entries.filter((e) => e.id !== plan.draft.replaces?.id);
  const schedule = asDrafted([...others, mine], screen);
  const winner = ruleOver(schedule, plan.now.timezone);
  const draftPlays = ruleOver([mine], plan.now.timezone);
  const { hours } = weekHolding(plan.at, plan.now.timezone);
  let alone = 0;
  let lost = 0;
  let beaten: { priority: number; playlistIds: Set<string> } | null = null;
  for (const day of hours)
    for (const hour of day)
      for (const m of [...hour.minutes, ...(hour.again?.minutes ?? [])]) {
        if (!m || !draftPlays(m.at)) continue;
        alone++;
        const w = winner(m.at);
        if (!w || w === mine) continue;
        lost++;
        if (w.endsAt !== null) continue;
        if (!beaten || w.priority > beaten.priority) beaten = { priority: w.priority, playlistIds: new Set([w.playlistId]) };
        else if (w.priority === beaten.priority) beaten.playlistIds.add(w.playlistId);
      }
  // Whether, through each hour the clock reads twice, the draft would play alone and loses to one entry from the first
  // minute the clock repeats to the end of both readings: that loss stays one stretch (#825).
  const repeats = hours.flat().flatMap((hour) => (hour.again ? [{ first: hour.minutes, again: hour.again.minutes }] : []));
  const throughRepeat =
    repeats.length > 0 &&
    repeats.every(({ first, again }) => {
      const from = again.findIndex(Boolean);
      const through = [...first.slice(from), ...again.slice(from)];
      const to = through[0] && winner(through[0].at);
      return to !== undefined && to !== mine && through.every((m) => m && draftPlays(m.at) && winner(m.at) === to);
    });
  const name = nameOf(plan.draft.playlistId);
  const kind = alone === 0 ? 'does not play' : lost === alone ? 'would not play' : lost ? 'plays, except' : 'plays';
  // A window that ends at or before its start runs into the next day; ending at its start, it is 24 hours (#801).
  const { from, to } = plan.draft;
  const nextDay = from !== null && to !== null && minutesOf(to) <= minutesOf(from);
  return {
    name,
    kind,
    throughRepeat,
    nextDay,
    raise: beaten && beaten.priority < 99 ? { priority: beaten.priority + 1, above: [...beaten.playlistIds].map(nameOf) } : null,
  };
}
type ExpectedPreview = ReturnType<typeof expectPreview>;

const previewDriver = (plan: PreviewPlan, observe: (checkpoint: string, value: unknown) => void) =>
  stepper(observe)('preview', () => {
    const p = entryPreview({
      screen: { id: SCREEN.id, timezone: plan.now.timezone },
      groups: cmsGroups(plan.now),
      entries: plan.entries,
      draft: plan.draft,
      defaultPlaylistId: DEFAULT,
      names: nameOf,
      at: new Date(plan.at),
    });
    return { text: p.text, raise: p.raise };
  });

interface ObservedPreview {
  text: string;
  raise: { priority: number; above: string } | null;
}
const isPreview = (v: unknown): v is ObservedPreview => typeof v === 'object' && v !== null && 'text' in v && 'raise' in v;
const previewOf = (trace: readonly Observation[]) => {
  const v = seen(trace, 'preview');
  return isPreview(v) ? v : undefined;
};

/** How the line marks a window that runs into the next day. */
const NEXT_DAY = ' (into the next day)';
/** A stretch the line marks as a repeated hour's second reading: "01:00–03:00 again". */
const AGAIN = /\d\d:\d\d–\d\d:\d\d again/;

/** Which case the line says, read off its opening words. */
function kindOf(text: string, name: string): string {
  if (text.startsWith(`${name} does not play this week`)) return 'does not play';
  if (text.startsWith(`${name} would not play`)) return 'would not play';
  if (text.startsWith(`Plays ${name} `)) return text.includes(', except ') ? 'plays, except' : 'plays';
  return `unreadable: ${text}`;
}

const PREVIEW_STATES = [
  'draft never plays',
  'draft always loses',
  'draft loses sometimes',
  'draft never loses',
  'beaten at 99',
  'beaten by a takeover',
  'edits an entry',
  'an edit tied with another entry',
  'a new entry tied with another entry',
  'a 24-hour window',
] as const;
type PreviewState = (typeof PREVIEW_STATES)[number];

/** Whether `e` ties the draft on everything but the draft order: another entry for the screen at its priority, no `startsAt`. */
const tiesDraft = (plan: PreviewPlan) => (e: ScheduleEntryView) =>
  e.id !== plan.draft.replaces?.id &&
  !e.deleted &&
  e.target === 'screen' &&
  e.screenId === SCREEN.id &&
  e.startsAt === null &&
  e.priority === plan.draft.priority;

function reachedPreview(plan: PreviewPlan, _trace: readonly Observation[], expected: ExpectedPreview): PreviewState[] {
  const out: PreviewState[] = [];
  out.push(
    expected.kind === 'does not play'
      ? 'draft never plays'
      : expected.kind === 'would not play'
        ? 'draft always loses'
        : expected.kind === 'plays'
          ? 'draft never loses'
          : 'draft loses sometimes',
  );
  if (plan.entries.some((e) => e.priority === 99 && !e.deleted)) out.push('beaten at 99');
  if (plan.entries.some((e) => e.endsAt !== null && !e.deleted && e.priority > plan.draft.priority)) out.push('beaten by a takeover');
  if (plan.draft.replaces !== null) out.push('edits an entry');
  if (plan.draft.from !== null && plan.draft.from === plan.draft.to) out.push('a 24-hour window');
  if (plan.entries.some(tiesDraft(plan))) out.push(plan.draft.replaces === null ? 'a new entry tied with another entry' : 'an edit tied with another entry');
  return out;
}

const quietDraft: PreviewHistory['draft'] = { playlist: 0, priority: 0, from: null, to: null, days: null, startDate: null, endDate: null, replaces: null };
const previewConstructed: ConstructedHistory<PreviewHistory>[] = [
  {
    name: 'a draft whose dates miss the week',
    enters: ['draft never plays'],
    // `at` reaches into the local week before the drawn one only from its first half, and the week after only from its
    // second, so dates on the far side of the drawn week miss whichever week holds `at` (#813).
    build: (h): PreviewHistory => {
      const odd = Math.abs(h.at % 2);
      const dates = h.at > SPAN / 2 ? { startDate: -2, endDate: -1 - odd } : { startDate: 8 + odd, endDate: 9 };
      return { ...h, draft: { ...quietDraft, ...dates } };
    },
  },
  {
    name: 'a draft under an entry for every screen, always, a priority above',
    enters: ['draft always loses'],
    build: (h): PreviewHistory => ({ ...h, entries: [entry(sched({ priority: 2, playlist: 1 }))], draft: { ...quietDraft, priority: 1, days: h.draft.days } }),
  },
  {
    name: 'a draft all day under a morning entry a priority above',
    enters: ['draft loses sometimes'],
    build: (h): PreviewHistory => ({
      ...h,
      groupsNow: ['grp_front'],
      entries: [entry(sched({ aim: 1, priority: 2, playlist: 1, from: 24, to: 42 }))],
      draft: { ...quietDraft, priority: 1 },
    }),
  },
  {
    // #825: on the night New York falls back, the draft would play 01:00–03:00 and an entry above wins every minute of it,
    // the repeated hour's two readings included. The loss runs through the repeat to the same entry, so it stays one
    // stretch and the week reads as any other: no stretch "again".
    name: 'New York, clocks back: a draft under an entry above through the repeated hour',
    enters: ['draft always loses'],
    build: (h): PreviewHistory => ({
      ...h,
      zone: NEW_YORK,
      zoneThen: null,
      week: 3,
      at: THURSDAY + 48,
      entries: [entry(sched({ priority: 2, playlist: 1 }))],
      draft: { ...quietDraft, priority: 1, from: 4, to: 12 },
    }),
  },
  {
    name: 'a draft alone',
    enters: ['draft never loses'],
    build: (h): PreviewHistory => ({ ...h, entries: [], draft: { ...quietDraft, playlist: h.draft.playlist } }),
  },
  {
    // 09:00–09:00 is 24 hours (#801), and the line says so, not a window of no time (owner, 2026-12-10, #836).
    name: 'a 24-hour draft alone',
    enters: ['a 24-hour window', 'draft never loses'],
    build: (h): PreviewHistory => ({ ...h, entries: [], draft: { ...quietDraft, from: 36, to: 36 } }),
  },
  {
    name: 'a draft under an entry at priority 99',
    enters: ['beaten at 99', 'draft loses sometimes'],
    build: (h): PreviewHistory => ({ ...h, entries: [entry(sched({ aim: 3, priority: 99, playlist: 1, from: 40, to: 60 }))], draft: { ...quietDraft } }),
  },
  {
    name: 'a draft under a takeover',
    enters: ['beaten by a takeover', 'draft loses sometimes'],
    build: (h): PreviewHistory => ({ ...h, at: THURSDAY, entries: [entry(takeover())], draft: { ...quietDraft } }),
  },
  {
    name: 'a draft that changes a published entry',
    enters: ['edits an entry'],
    build: (h): PreviewHistory => ({ ...h, entries: [entry(sched({ aim: 3 })), ...h.entries.slice(1)], draft: { ...h.draft, replaces: 0 } }),
  },
  {
    // #803's case: A and M, unpublished, for the screen, always, priority 0; M, added after A, is edited. It keeps its
    // place after A, though its id sorts first, so it wins (#811).
    name: '#803: an edit of M, tied with the draft A',
    enters: ['edits an entry', 'an edit tied with another entry', 'draft never loses'],
    build: (h): PreviewHistory => ({
      ...h,
      entries: [
        entry(sched({ aim: 3, playlist: 0 }), { state: 0, idKey: 5, createdAt: 1 }),
        entry(sched({ aim: 3, playlist: 1 }), { state: 0, idKey: 0, createdAt: 2 }),
      ],
      draft: { ...quietDraft, playlist: 1, replaces: 1 },
    }),
  },
  {
    // The mirror of #803's case: A is edited. It keeps its place before M, though its id sorts last, and M wins.
    name: '#803: an edit of A, tied with the draft M',
    enters: ['edits an entry', 'an edit tied with another entry', 'draft always loses'],
    build: (h): PreviewHistory => ({
      ...h,
      entries: [
        entry(sched({ aim: 3, playlist: 0 }), { state: 0, idKey: 5, createdAt: 1 }),
        entry(sched({ aim: 3, playlist: 1 }), { state: 0, idKey: 0, createdAt: 2 }),
      ],
      draft: { ...quietDraft, playlist: 0, replaces: 0 },
    }),
  },
  {
    name: 'a new entry tied with a published entry: the new one is the newest, so it wins',
    enters: ['a new entry tied with another entry', 'draft never loses'],
    build: (h): PreviewHistory => ({
      ...h,
      entries: [entry(sched({ aim: 3, playlist: 1 }), { idKey: 5, createdAt: 3 })],
      draft: { ...quietDraft, playlist: 0 },
    }),
  },
];

const PREVIEW_AUTHORITY = `#181 ("What this screen will play": computed over the drafted entries plus this one; "Raise priority above"); ${RULES} (Draft ties; owner, 2026-12-03, #803); ${ADDED}; packages/tools/src/inputs.ts (priority 0 to 99, takeovers above)`;

oracleProperty({
  id: 'schedule.preview-says',
  law: {
    statement:
      "For every draft aimed at a screen, over the local minutes of the week holding `at` at which the draft alone would play: the preview says '<name> does not play this week' when there are none; '<name> would not play' when, with every other entry as drafted (the one it changes left out; an edit in its entry's place in the draft order, a new entry last), another entry wins all of them; else 'Plays <name> …', followed by ', except …' exactly when another entry wins some of them. The 'does not play' and 'Plays' lines describe a window that ends at or before its start (24 hours when they are equal) with '(into the next day)', and no other window so. Where the week has an hour the clock reads twice and, through each such hour, the draft would play alone and one other entry wins from the first minute the clock repeats to the end of both readings, the line marks no stretch 'again'.",
    authority: `${PREVIEW_AUTHORITY}; ${RULES} (Clock changes: a loss through the repeated hour to one entry stays one stretch; Wording: a window into the next day; owner, 2026-12-10, #836); #801 (a window whose from equals its to is 24 hours); new law, owner approves: the opening words of the "does not play" and "would not play" cases`,
    limits: LIMITS,
  },
  owns: ['src/lib/schedule.ts#entryPreview'],
  histories: {
    arbitrary: previewArb,
    ...campaign,
    ...reach(
      [
        'draft never plays',
        'draft always loses',
        'draft loses sometimes',
        'draft never loses',
        'edits an entry',
        'an edit tied with another entry',
        'a new entry tied with another entry',
        'a 24-hour window',
      ],
      PREVIEW_STATES,
      previewConstructed,
    ),
  },
  resolve: resolvePreview,
  model: expectPreview,
  reached: reachedPreview,
  driver: previewDriver,
  check: (_plan, trace, expected) => {
    const p = previewOf(trace);
    return (
      differs('preview', 'preview says', p && kindOf(p.text, expected.name), expected.kind) ??
      (expected.throughRepeat
        ? differs('preview', 'preview says', p && AGAIN.test(p.text), false, 'a loss through the repeated hour to one entry is split (#825)')
        : undefined) ??
      (expected.kind === 'would not play'
        ? undefined
        : differs('preview', 'preview says', p?.text.includes(NEXT_DAY), expected.nextDay, "the window's description says otherwise of the next day")) ??
      pass
    );
  },
  calibrations: [
    {
      name: 'a 24-hour window described as no time',
      law: 'preview says',
      history: { constructed: 'a 24-hour draft alone' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'preview' && isPreview(o.value) ? { ...o, value: { ...o.value, text: o.value.text.replace(NEXT_DAY, '') } } : o)),
    },
    {
      name: 'says it plays where it always loses',
      law: 'preview says',
      history: { constructed: 'a draft under an entry for every screen, always, a priority above' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'preview' ? { ...o, value: { text: 'Plays Breakfast all day.', raise: null } } : o)),
    },
    {
      name: '#825: splits a loss through the repeated hour at the repeat',
      law: 'preview says',
      history: { constructed: 'New York, clocks back: a draft under an entry above through the repeated hour' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'preview'
            ? {
                ...o,
                value: {
                  text: 'Breakfast would not play: Mon–Sat 01:00–03:00 when Lunch on every screen wins (priority 2); Sun 01:00–02:00 when Lunch on every screen wins (priority 2); Sun 01:00–03:00 again when Lunch on every screen wins (priority 2).',
                  raise: { priority: 3, above: ['Lunch'] },
                },
              }
            : o,
        ),
    },
    {
      name: '#803: says the edited entry would not play',
      law: 'preview says',
      history: { constructed: '#803: an edit of M, tied with the draft A' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'preview'
            ? { ...o, value: { text: 'Lunch would not play: Breakfast on this screen wins whenever it would (priority 0).', raise: null } }
            : o,
        ),
    },
    {
      name: '#803 mirrored: says the edited entry plays, as a draft last in the order would',
      law: 'preview says',
      history: { constructed: '#803: an edit of A, tied with the draft M' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'preview' ? { ...o, value: { text: 'Plays Breakfast all day.', raise: null } } : o)),
    },
  ],
});

oracleProperty({
  id: 'schedule.preview-raise',
  law: {
    statement:
      "For every draft aimed at a screen, the preview's raise is null when no entry without an endsAt wins a minute the draft would play alone, or when the highest priority among those that do is 99; otherwise it is that priority plus one, above the name of a playlist an entry of that priority plays there.",
    authority: PREVIEW_AUTHORITY,
    limits: LIMITS,
  },
  owns: ['src/lib/schedule.ts#entryPreview'],
  histories: {
    arbitrary: previewArb,
    ...campaign,
    ...reach(
      ['draft loses sometimes', 'beaten at 99', 'beaten by a takeover', 'edits an entry', 'draft never loses', 'an edit tied with another entry'],
      PREVIEW_STATES,
      previewConstructed,
    ),
  },
  resolve: resolvePreview,
  model: expectPreview,
  reached: reachedPreview,
  driver: previewDriver,
  check: (_plan, trace, expected) => {
    const raise = previewOf(trace)?.raise;
    const owed = expected.raise;
    if (raise && owed?.above.includes(raise.above)) return differs('preview', 'preview raise', raise.priority, owed.priority) ?? pass;
    return differs('preview', 'preview raise', raise ?? null, owed && { priority: owed.priority, above: owed.above.join(' or ') }) ?? pass;
  },
  calibrations: [
    {
      name: 'offers no raise where one wins',
      law: 'preview raise',
      history: { constructed: 'a draft all day under a morning entry a priority above' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'preview' && typeof o.value === 'object' && o.value !== null ? { ...o, value: { ...o.value, raise: null } } : o)),
    },
  ],
});

// ------------------------------------------------------------------------------------------------ the preview, once saved and published

/** Ids a new entry may get once saved: one sorting before every id `viewOf` writes (`sch_<a-f><n>`), one after. */
const SAVED_IDS = ['sch_0new', 'sch_znew'];
const savedArb = fc.record({ ...weekFields, draft: draftArb, savedId: fc.constantFrom(...SAVED_IDS) });
type SavedHistory = typeof savedArb extends fc.Arbitrary<infer H> ? H : never;

interface SavedPlan extends PreviewPlan {
  /** The entry as `list_schedule_entries` lists it once saved: an edit in its own place, or a new one added after every other entry. */
  saved: ScheduleEntryView;
  /** The schedule as drafted once it is saved. */
  savedEntries: ScheduleEntryView[];
  /** The instants of the week's local minutes at which the draft alone would play. */
  alone: number[];
}

function resolveSaved(h: SavedHistory): SavedPlan {
  const preview = resolvePreview(h);
  // The entry dialog changes a schedule entry, not a takeover or one waiting to be removed: those drafts are new entries.
  const replaced = preview.entries.find((e) => e.id === preview.draft.replaces?.id && !e.takeover && !e.deleted);
  const plan = { ...preview, draft: { ...preview.draft, replaces: replaced ?? null } };
  const { replaces: _r, ...fields } = plan.draft;
  const createdAt = Math.max(0, ...plan.entries.map((e) => e.createdAt)) + 1;
  const aim = { target: 'screen', groupId: null, screenId: SCREEN.id } as const;
  const saved: ScheduleEntryView = replaced
    ? { ...replaced, ...fields, ...aim, draftChanged: true }
    : {
        id: h.savedId,
        ...fields,
        ...aim,
        startsAt: null,
        endsAt: null,
        takeover: false,
        deleted: false,
        live: null,
        version: 1,
        published: false,
        draftChanged: true,
        publishedAt: null,
        createdAt,
        updatedAt: createdAt,
      };
  const savedEntries = replaced ? plan.entries.map((e) => (e.id === replaced.id ? saved : e)) : [...plan.entries, saved];
  const plays = ruleOver([draftEntry(plan)], plan.now.timezone);
  const alone = weekHolding(plan.at, plan.now.timezone).hours.flatMap((day) =>
    day.flatMap((hour) => [...hour.minutes, ...(hour.again?.minutes ?? [])].flatMap((m) => (m && plays(m.at) ? [m.at] : []))),
  );
  return { ...plan, saved, savedEntries, alone };
}

/** An entry's published fields, its playlist named by its own id, so the player says which entry wins. */
const liveAsSelf = (e: ScheduleEntryView): ScheduleEntryView => {
  const { id, deleted: _d, live: _l, version: _v, published: _p, draftChanged: _c, publishedAt: _a, createdAt: _t, updatedAt: _u, ...fields } = e;
  return { ...e, live: { ...fields, playlistId: id }, published: true, draftChanged: false };
};

/** Every entry published as drafted, removals applied. */
const publishedAsSelf = (entries: readonly ScheduleEntryView[]): ScheduleEntryView[] => entries.flatMap((e) => (e.deleted ? [] : [liveAsSelf(e)]));

/** Save and publish (#181): `saved` published alone, every other entry as screens have it, a draft never published left out. */
const pinnedAsSelf = (entries: readonly ScheduleEntryView[], saved: string): ScheduleEntryView[] =>
  entries.flatMap((e) => (e.id === saved ? [liveAsSelf(e)] : e.live ? [{ ...e, live: { ...e.live, playlistId: e.id } }] : []));

/**
 * The player's picks, by manifest and minutes. The tool drives a history more than once (determinism, calibrations),
 * player-core builds a clock at every instant it is asked, and the picks read nothing of the CMS's `src/`.
 */
const picked = new Map<string, string[]>();

const savedDriver = async (plan: SavedPlan, observe: (checkpoint: string, value: unknown) => void) => {
  const step = stepper(observe);
  const shown = { screen: { id: SCREEN.id, timezone: plan.now.timezone }, groups: cmsGroups(plan.now), defaultPlaylistId: DEFAULT, names: nameOf };
  const entries = plan.savedEntries;
  const draft = { ...plan.draft, replaces: plan.saved };
  step('preview', () => entryPreview({ ...shown, entries: plan.entries, draft: plan.draft, at: new Date(plan.at) }).text);
  step('saved', () => entryPreview({ ...shown, entries, draft, at: new Date(plan.at) }).text);
  // The entry dialog's line after Save and publish: over the schedule as screens have it.
  step('pinned', () => entryPreview({ ...shown, entries: publishedEntries(entries), draft, at: new Date(plan.at) }).text);
  // Published now: over the screen as it is.
  const then = plan.now;
  const picks = async (checkpoint: string, published: ScheduleEntryView[]) => {
    const { manifest, problems } = await compiled(
      { ...plan, then, entries: published },
      entries.map((e) => e.id),
    );
    if (!manifest) return observe(checkpoint, { problems });
    const key = JSON.stringify([manifest, plan.alone]);
    step(checkpoint, () => {
      const known = picked.get(key);
      if (known) return known;
      const view = scheduleOf(manifest);
      const answers = plan.alone.map((at) => playing(view, new Date(at)).playlist);
      picked.set(key, answers);
      return answers;
    });
  };
  await picks('player', publishedAsSelf(entries));
  await picks('pinned player', pinnedAsSelf(entries, plan.saved.id));
};

/** The case the player's picks make of the minutes the draft would play alone, as the preview names them. */
function playerKind(picks: unknown, saved: string): string | undefined {
  if (!Array.isArray(picks)) return undefined;
  const lost = picks.filter((p) => p !== saved).length;
  return picks.length === 0 ? 'does not play' : lost === picks.length ? 'would not play' : lost ? 'plays, except' : 'plays';
}

const SAVED_STATES = [...PREVIEW_STATES, 'tied, its id sorting first', 'tied, its id sorting last', 'edits a draft never published'] as const;
type SavedState = (typeof SAVED_STATES)[number];

function reachedSaved(plan: SavedPlan, trace: readonly Observation[], expected: ExpectedPreview): SavedState[] {
  const tied = plan.entries.filter(tiesDraft(plan));
  const order: SavedState[] =
    !tied.length || plan.draft.replaces !== null
      ? []
      : tied.every((e) => plan.saved.id < e.id)
        ? ['tied, its id sorting first']
        : tied.every((e) => plan.saved.id > e.id)
          ? ['tied, its id sorting last']
          : [];
  const unpublished: SavedState[] = plan.draft.replaces !== null && !plan.saved.published ? ['edits a draft never published'] : [];
  return [...reachedPreview(plan, trace, expected), ...order, ...unpublished];
}

const savedConstructed: ConstructedHistory<SavedHistory>[] = [
  // A new entry for the screen, always, tied with a draft never published: added later, so it wins, whatever id it gets.
  ...SAVED_IDS.map((savedId, i) => ({
    name: `a new entry tied with a draft, saved with an id sorting ${i ? 'last' : 'first'}`,
    enters: [
      'a new entry tied with another entry' as const,
      'draft never loses' as const,
      i ? ('tied, its id sorting last' as const) : ('tied, its id sorting first' as const),
    ],
    build: (h: SavedHistory): SavedHistory => ({
      ...h,
      entries: [entry(sched({ aim: 3, playlist: 1 }), { state: 0, idKey: 5, createdAt: 3 })],
      draft: { ...quietDraft, playlist: 0, replaces: null },
      savedId,
    }),
  })),
  {
    // #816's review: a draft never published, added before a published entry it ties with, is edited. It keeps its
    // place, so the published entry wins, before Save and publish and after.
    name: 'an edit of a draft never published, tied with a published entry added later',
    enters: ['edits an entry', 'an edit tied with another entry', 'edits a draft never published', 'draft always loses'],
    build: (h): SavedHistory => ({
      ...h,
      entries: [
        entry(sched({ aim: 3, playlist: 0 }), { state: 0, idKey: 5, createdAt: 1 }),
        entry(sched({ aim: 3, playlist: 1 }), { state: 1, idKey: 0, createdAt: 2 }),
      ],
      draft: { ...quietDraft, playlist: 0, replaces: 0 },
    }),
  },
];

oracleProperty({
  id: 'schedule.preview-once-saved',
  law: {
    statement:
      "For every new entry or edit of a schedule entry aimed at a screen, the case its preview says ('does not play this week', 'would not play', 'Plays … , except …' or 'Plays …') is the case once it is saved, a new one whatever id it gets, added after every other entry, an edit in its own place: the preview of the saved entry says it too, and once every draft is published, the player's picks (player-core's playing over the manifest compileScreen makes) at the minutes it would play alone make that case. Its preview over the schedule as screens have it (publishedEntries) says the case the player's picks make once it alone is published (Save and publish), a draft never published included.",
    authority: `${ADDED}; ${RULES} (Draft ties: a new entry counts as the newest, and once saved it wins the tie the preview showed; an edit keeps its entry's place); #181 ("What this screen will play"; Save and publish); #816 review (an edit of a draft never published)`,
    limits: `${LIMITS} Saved after every other entry, as a save made from the dialog is (two saved in one millisecond go by id). Published all at once, or the entry alone, at the week's own zone and membership. A takeover or an entry waiting to be removed is not edited: such a draft is a new entry.`,
  },
  owns: ['src/lib/schedule.ts#entryPreview'],
  histories: {
    arbitrary: savedArb,
    ...campaign,
    ...reach(
      [
        'a new entry tied with another entry',
        'tied, its id sorting first',
        'tied, its id sorting last',
        'draft never loses',
        'edits an entry',
        'an edit tied with another entry',
        'edits a draft never published',
        'draft always loses',
      ],
      SAVED_STATES,
      savedConstructed,
    ),
  },
  resolve: resolveSaved,
  model: expectPreview,
  reached: reachedSaved,
  driver: savedDriver,
  check: (plan, trace, expected) => {
    const preview = seen(trace, 'preview');
    const saved = seen(trace, 'saved');
    const pinned = seen(trace, 'pinned');
    const said = typeof preview === 'string' ? kindOf(preview, expected.name) : undefined;
    return (
      differs('preview', 'once saved', said, expected.kind) ??
      differs('saved', 'once saved', typeof saved === 'string' ? kindOf(saved, expected.name) : undefined, said, "the saved entry's preview says otherwise") ??
      differs('player', 'once saved', playerKind(seen(trace, 'player'), plan.saved.id), said, 'the published screen plays otherwise') ??
      differs(
        'pinned',
        'once saved',
        typeof pinned === 'string' ? kindOf(pinned, expected.name) : undefined,
        playerKind(seen(trace, 'pinned player'), plan.saved.id),
        'the preview after Save and publish says otherwise than the screen plays',
      ) ??
      pass
    );
  },
  calibrations: [
    {
      name: '#811: the published screen plays the tied draft, as an id order would',
      law: 'once saved',
      history: { constructed: 'a new entry tied with a draft, saved with an id sorting first' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'player' && Array.isArray(o.value) ? { ...o, value: o.value.map(() => 'sch_f0') } : o)),
    },
    {
      name: "#811: the saved entry's preview says it would not play",
      law: 'once saved',
      history: { constructed: 'a new entry tied with a draft, saved with an id sorting first' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'saved' ? { ...o, value: 'Breakfast would not play: Lunch on this screen wins whenever it would (priority 0).' } : o,
        ),
    },
    {
      name: '#816 review: the preview after Save and publish says an edited draft, added first, plays',
      law: 'once saved',
      history: { constructed: 'an edit of a draft never published, tied with a published entry added later' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'pinned' ? { ...o, value: 'Plays Breakfast all day.' } : o)),
    },
  ],
});
