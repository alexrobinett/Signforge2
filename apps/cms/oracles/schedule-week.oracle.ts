/**
 * This oracle owns what the Schedule page says a screen will play: the week view (`weekOf`), the schedule as screens
 * have it (`publishedEntries`), and the entry dialog's line "What this screen will play" (`entryPreview`). It owns
 * `src/lib/schedule.ts#weekOf`, `#publishedEntries` and `#entryPreview`.
 *
 * ```ts
 * weekOf({ screen, groups, entries, defaultPlaylistId, at })
 *   // → Monday to Sunday of the screen's local week holding `at`, 24 hours a day, null for an hour a clock change skips
 *   // → at each minute, the playlist the schedule rule picks among the entries as drafted, marked when a takeover plays it
 * weekOf({ ..., entries: publishedEntries(entries) })  // → what the player picks from the screen's manifest, every minute
 * entryPreview({ ..., draft })
 *   // → "<name> does not play this week" when its own times miss the week, "<name> would not play" when something
 *   //   else wins all of them, else "Plays <name> …", with ", except …" when something wins some of them
 *   // → raise: one above the highest priority that beats it (no takeover), null when none does or that is 99
 * ```
 *
 * Does an entry for 03:00–04:00 play at 03:30? On Lord Howe Island, on the Sunday its clocks go forward by half an
 * hour, the week view's hour cells start on the half hour from then on, so a cell labelled 3 runs 03:30–04:30.
 *
 * Three parts decide the answer. The draft order: which entries reach the screen (every screen, its groups, it) and in
 * what order a publish would list them, published ones by when, then drafts. The rule: priority, then screen over group
 * over org, then the later `startsAt`, then the later in that order; else the default. The clock: each local minute of
 * the week, in the screen's zone, which a clock change can skip or repeat.
 *
 * The laws, from docs/architecture.md (Schedule rules), the contract's `ScheduleEntry` and `TimeWindow`,
 * packages/tools/README.md (Schedule), #181 and the comments of src/lib/schedule.ts:
 *
 * - For every schedule, screen and instant, the week view's dates are the seven local dates, Monday first, of the week
 *   holding the instant; each hour is null exactly when no instant reads that local hour, and otherwise starts at the
 *   first instant that does; its segments run from minute 0 to 60 without gaps, one per run of what plays.
 * - For every schedule as drafted, each minute the week view draws plays what the rule picks at that local minute, and
 *   is marked a takeover exactly when the winner has an `endsAt`.
 * - For every schedule as published, the week view over `publishedEntries` and the player's `playing` over the
 *   screen's manifest, its entries in publish order, both play what the rule picks at every minute the view draws.
 * - For every draft aimed at a screen, the preview says which of three cases holds over the minutes of the week the
 *   draft would play alone, and offers the raise above the highest priority that beats it.
 *
 * The model (`schedule-week-model.ts`) reads only the history: its zone table, the rule and the draft order, written from
 * those documents. Histories draw up to six entries around one screen in five 2026 weeks, three holding clock changes, in
 * zones with whole, half and three-quarter hour offsets. Windows are on a quarter-hour grid, bounds on it or 30 seconds
 * past it. The driver calls the production function once per history and records its answer whole; the checks walk every
 * minute.
 *
 * Limits. Zones are those in the model's table, in 2026 only. A window whose `from` equals its `to` is not generated (its
 * meaning is open, #801). The player is asked at each quarter hour and each segment's start, not at every minute. A new entry is never fully tied with another unpublished entry for the same screen: its place among
 * drafts at the publish depends on an id it does not have yet. Two cases where the CMS is wrong are left out of `test`
 * and run with `CMS_ORACLE_OPEN_BUGS=1`: Lord Howe's zone (#804), and an edited entry fully tied with another draft for
 * the screen (#803: the preview gives it the id `draft`).
 */
import { screenSchedule, type TargetedEntry, targetIdOf } from '@signforge/compiler/schedule';
import { MANIFEST_SCHEMA, type ScreenManifest } from '@signforge/contract';
import { playing, scheduleOf } from '@signforge/player-core';
import { type ConstructedHistory, differs, type Observation, oracleProperty, pass, type Verdict, violation } from '@tanstack/oracles';
import fc from 'fast-check';
import { entryPreview, publishedEntries, weekOf, type ScheduleEntryView } from '../src/lib/schedule';
import {
  addDays,
  asDrafted,
  type Drafted,
  type Entry,
  localTime,
  type ModelScreen,
  offsetAt,
  playsOver,
  reaches,
  ruleOver,
  weekHolding,
  ZONES,
} from './schedule-week-model';

// `test` runs this file with no ORACLE_SEED, and the framework then draws a fresh seed for its random campaign. The
// CMS's `test` must give the same answer every run, so pin it here unless a replay or a nightly run names one.
process.env.ORACLE_SEED ??= '20261204';
/** The CMS's known disagreements with the law, left out of `test`: run with `CMS_ORACLE_OPEN_BUGS=1` to see them fail. */
const OPEN_BUGS = process.env.CMS_ORACLE_OPEN_BUGS === '1';

// ------------------------------------------------------------------------------------------------ histories

/** Local Mondays of 2026: New York's and St John's spring forward, Lord Howe's two changes, New York's fall back, and a plain week. */
const WEEKS = ['2026-03-02', '2026-03-30', '2026-09-28', '2026-10-26', '2026-11-16'];
const ZONE_NAMES = Object.keys(ZONES).filter((z) => OPEN_BUGS || z !== 'Australia/Lord_Howe');
const QUARTER = 15 * 60_000;
/** Quarter hours in a week. */
const SPAN = 7 * 96;
const PLAYLISTS = ['p0', 'p1', 'p2'];
const DEFAULT = 'pd';
/** Whom an entry is aimed at: every screen, a group with the screen, a group without it, the screen, another screen. */
const AIMS = [
  { target: 'org', groupId: null, screenId: null },
  { target: 'group', groupId: 'grp_in', screenId: null },
  { target: 'group', groupId: 'grp_out', screenId: null },
  { target: 'screen', groupId: null, screenId: 'scr_s' },
  { target: 'screen', groupId: null, screenId: 'scr_x' },
] as const;
const SCREEN = { id: 'scr_s', name: 'Lobby' };
const GROUPS = [
  { id: 'grp_in', name: 'Front', screenIds: ['scr_s', 'scr_x'] },
  { id: 'grp_out', name: 'Back', screenIds: ['scr_x'] },
];
/** A nudge of the instant the week is asked for: on its quarter hour, a millisecond past, or a millisecond before the next minute. */
const AT_NUDGES = [0, 1, 59_999];

const when = {
  /** Quarter hours since local midnight; 96 is `24:00`. */
  from: fc.option(fc.integer({ min: 0, max: 96 }), { freq: 3 }),
  to: fc.option(fc.integer({ min: 0, max: 96 }), { freq: 3 }),
  days: fc.option(fc.subarray([0, 1, 2, 3, 4, 5, 6]), { freq: 2 }),
  /** Days after the week's Monday. */
  startDate: fc.option(fc.integer({ min: -2, max: 9 }), { freq: 2 }),
  endDate: fc.option(fc.integer({ min: -2, max: 9 }), { freq: 2 }),
};
const entryArb = fc.record({
  /** Sets the id's order apart from the list's. */
  idKey: fc.integer({ min: 0, max: 5 }),
  playlist: fc.integer({ min: 0, max: 2 }),
  /** 99 is a schedule entry's highest (packages/tools/src/inputs.ts). */
  priority: fc.constantFrom(0, 1, 2, 99),
  aim: fc.integer({ min: 0, max: AIMS.length - 1 }),
  ...when,
  /** Quarter hours after the week's Monday 00:00 UTC. */
  startsAt: fc.option(fc.integer({ min: -96, max: SPAN + 96 }), { freq: 2 }),
  endsAt: fc.option(fc.integer({ min: -96, max: SPAN + 96 }), { freq: 2 }),
  /** Bounds 30 seconds past their quarter hour. */
  offMinute: fc.boolean(),
  /** Never published, published, or published with a changed draft. */
  state: fc.integer({ min: 0, max: 2 }),
  publishedAt: fc.integer({ min: 1, max: 3 }),
  /** Removed, waiting for a publish: only a published entry can be. */
  deleted: fc.boolean(),
  /** What screens have of a published entry whose draft changed. */
  live: fc.record({ playlist: fc.integer({ min: 0, max: 2 }), priority: fc.integer({ min: 0, max: 2 }) }),
});
type EntryHistory = typeof entryArb extends fc.Arbitrary<infer E> ? E : never;

const weekFields = {
  zone: fc.integer({ min: 0, max: ZONE_NAMES.length - 1 }),
  week: fc.integer({ min: 0, max: WEEKS.length - 1 }),
  /** Quarter hours after the week's Monday 00:00 UTC, so a day either side in every zone. */
  at: fc.integer({ min: -64, max: SPAN + 64 }),
  nudge: fc.integer({ min: 0, max: AT_NUDGES.length - 1 }),
  entries: fc.array(entryArb, { maxLength: 6 }),
};
const historyArb = fc.record(weekFields);
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;

const draftArb = fc.record({
  playlist: fc.integer({ min: 0, max: 2 }),
  priority: fc.integer({ min: 0, max: 2 }),
  ...when,
  /** The entry it changes, by its place in the list, or none for a new one. */
  replaces: fc.option(fc.integer({ min: 0, max: 5 }), { freq: 2 }),
});
const previewArb = fc.record({ ...weekFields, draft: draftArb });
type PreviewHistory = typeof previewArb extends fc.Arbitrary<infer H> ? H : never;

const clock = (q: number) => (q === 96 ? '24:00' : `${String(Math.floor(q / 4)).padStart(2, '0')}:${String((q % 4) * 15).padStart(2, '0')}`);
const mondayOf = (h: { week: number }) => WEEKS[h.week] ?? '2026-11-16';
const baseOf = (h: { week: number }) => Date.parse(`${mondayOf(h)}T00:00:00Z`);

/** A daily window and dates as an entry stores them: a `to` equal to its `from` is left out (a limit, above). */
function windowOf(h: Pick<EntryHistory, 'from' | 'to' | 'days' | 'startDate' | 'endDate'>, monday: string) {
  return {
    from: h.from === null ? null : clock(h.from),
    to: h.to === null || h.to === h.from ? null : clock(h.to),
    days: h.days,
    startDate: h.startDate === null ? null : addDays(monday, h.startDate),
    endDate: h.endDate === null ? null : addDays(monday, h.endDate),
  };
}

/**
 * One generated entry as `list_schedule_entries` lists it. Bounds out of order are swapped, a quarter apart at least,
 * since the contract refuses an `endsAt` at or before `startsAt`; one with an `endsAt` is a takeover.
 */
function entryOf(h: EntryHistory, i: number, base: number, monday: string): ScheduleEntryView {
  const iso = (q: number) => new Date(base + q * QUARTER + (h.offMinute ? 30_000 : 0)).toISOString();
  let startsAt = h.startsAt;
  let endsAt = h.endsAt;
  if (startsAt !== null && endsAt !== null) [startsAt, endsAt] = [Math.min(startsAt, endsAt), Math.max(endsAt, startsAt, Math.min(startsAt, endsAt) + 1)];
  const published = h.state !== 0;
  const draft = {
    id: `sch_${'abcdef'[h.idKey] ?? 'a'}${i}`,
    playlistId: PLAYLISTS[h.playlist] ?? 'p0',
    priority: h.priority,
    ...(AIMS[h.aim] ?? AIMS[0]),
    ...windowOf(h, monday),
    startsAt: startsAt === null ? null : iso(startsAt),
    endsAt: endsAt === null ? null : iso(endsAt),
    takeover: endsAt !== null,
  };
  const live = h.state === 2 ? { ...draft, playlistId: PLAYLISTS[h.live.playlist] ?? 'p0', priority: h.live.priority } : draft;
  return {
    ...draft,
    deleted: published && h.deleted,
    live: published ? live : null,
    version: 1,
    published,
    draftChanged: h.state !== 1,
    publishedAt: published ? h.publishedAt : null,
    createdAt: 0,
    updatedAt: 0,
  };
}

interface Plan {
  timezone: string;
  at: number;
  entries: ScheduleEntryView[];
}

function resolve(h: History): Plan {
  const base = baseOf(h);
  return {
    timezone: ZONE_NAMES[h.zone] ?? 'UTC',
    at: base + h.at * QUARTER + (AT_NUDGES[h.nudge] ?? 0),
    entries: h.entries.map((e, i) => entryOf(e, i, base, mondayOf(h))),
  };
}

const modelScreen = (timezone: string): ModelScreen => ({
  id: SCREEN.id,
  timezone,
  groups: GROUPS.filter((g) => g.screenIds.includes(SCREEN.id)).map((g) => g.id),
});

// ------------------------------------------------------------------------------------------------ the week view

/** The week as observed: each hour's first instant and its segments, `[from, to, playlist, takeover]`. */
interface ObservedWeek {
  dates: string[];
  hours: ({ at: number; segments: [number, number, string, boolean][] } | null)[][];
}

const observeWeek = (week: ReturnType<typeof weekOf>): ObservedWeek => ({
  dates: week.map((d) => d.date),
  hours: week.map((d) =>
    d.hours.map(
      (h) => h && { at: h.at.getTime(), segments: h.segments.map((g): [number, number, string, boolean] => [g.from, g.to, g.playlistId, g.takeover]) },
    ),
  ),
});

const isWeek = (v: unknown): v is ObservedWeek => typeof v === 'object' && v !== null && 'dates' in v && 'hours' in v;
const weekIn = (trace: readonly Observation[], checkpoint: string): ObservedWeek | undefined => {
  const v = trace.find((o) => o.checkpoint === checkpoint)?.value;
  return isWeek(v) ? v : undefined;
};

/** The expected week: its dates and hours, and at each local minute what the rule says plays. */
function expectWeek(plan: Plan, schedule: readonly Entry[]) {
  const shape = weekHolding(plan.at, plan.timezone);
  const plays = playsOver(schedule, DEFAULT);
  return {
    dates: shape.dates,
    hours: shape.hours.map((day) => day.map((h) => ({ first: h.first, minutes: h.minutes.map((m) => m && plays(m.local, m.at)) }))),
  };
}
type ExpectedWeek = ReturnType<typeof expectWeek>;

/** The layout law: the dates, which hours exist and where each starts, and segments that tile the hour. */
function checkLayout(law: string, observed: ObservedWeek | undefined, expected: ExpectedWeek): Verdict | undefined {
  if (!observed) return violation('week', 'the week view returned no week', law);
  const dates = differs('week', law, observed.dates, expected.dates);
  if (dates) return dates;
  for (const [d, day] of expected.hours.entries())
    for (const [h, hour] of day.entries()) {
      const got = observed.hours[d]?.[h];
      const where = `${expected.dates[d]} hour ${h}`;
      const at = differs(
        'week',
        law,
        got ? new Date(got.at).toISOString() : null,
        hour.first === undefined ? null : new Date(hour.first).toISOString(),
        `${where} starts elsewhere`,
      );
      if (at) return at;
      if (!got) continue;
      const s = got.segments;
      const tiles = s.length > 0 && s[0]?.[0] === 0 && s.at(-1)?.[1] === 60 && s.every((g, i) => g[0] < g[1] && (i === 0 || s[i - 1]?.[1] === g[0]));
      const maximal = s.every((g, i) => i === 0 || s[i - 1]?.[2] !== g[2] || s[i - 1]?.[3] !== g[3]);
      if (!tiles || !maximal) return violation('week', `${where}: segments ${JSON.stringify(s)} do not tile the hour in runs of what plays`, law);
    }
  return undefined;
}

/** What the week view draws at minute `m` of an hour: the segment holding it. */
const drawnAt = (segments: readonly [number, number, string, boolean][], m: number) => segments.find(([from, to]) => from <= m && m < to);

/** The minute law: every local minute the view draws plays what the rule says. */
function checkMinutes(law: string, observed: ObservedWeek, expected: ExpectedWeek): Verdict | undefined {
  for (const [d, day] of expected.hours.entries())
    for (const [h, hour] of day.entries()) {
      const got = observed.hours[d]?.[h];
      if (!got) continue;
      for (const [m, owed] of hour.minutes.entries()) {
        if (!owed) continue;
        const drawn = drawnAt(got.segments, m);
        const minute = `${expected.dates[d]} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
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
  return undefined;
}

// ------------------------------------------------------------------------------------------------ reach

const STATES = [
  'clock change in the week',
  'overnight window',
  'bound inside an hour',
  'bound off the minute',
  'tie: target',
  'tie: draft after published',
  'tie: drafts by id',
  'removed entry',
  'entry for another screen',
] as const;
type State = (typeof STATES)[number];

/** The model's entries for a plan's schedule as drafted. */
const drafted = (plan: Plan): Drafted[] => asDrafted(plan.entries, modelScreen(plan.timezone));

/** Ties the rule breaks at some quarter hour of the week: read off the plan with the model's own parts. */
function ties(schedule: readonly Drafted[], plan: Plan): State[] {
  const out = new Set<State>();
  const { hours } = weekHolding(plan.at, plan.timezone);
  const alone = schedule.map((e) => ({ e, applies: ruleOver([e]) }));
  for (const day of hours)
    for (const hour of day)
      for (const q of [0, 15, 30, 45]) {
        const m = hour.minutes[q];
        if (!m) continue;
        const live = alone.filter((a) => a.applies(m.local, m.at)).map((a) => a.e);
        const top = Math.max(...live.map((e) => e.priority));
        const tied = live.filter((e) => e.priority === top);
        if (new Set(tied.map((e) => e.target)).size > 1) out.add('tie: target');
        for (const a of tied)
          for (const b of tied)
            if (a !== b && a.target === b.target && a.startsAt === b.startsAt) {
              const aDraft = !a.published || a.draftChanged;
              const bDraft = !b.published || b.draftChanged;
              if (aDraft && bDraft) out.add('tie: drafts by id');
              else if (aDraft !== bDraft) out.add('tie: draft after published');
            }
      }
  return [...out];
}

function reachedWeek(plan: Plan): State[] {
  const out = new Set<State>(ties(drafted(plan), plan));
  const shape = weekHolding(plan.at, plan.timezone);
  const firstAt = shape.hours[0]?.[0]?.first ?? plan.at;
  const lastAt = firstAt + 7 * 86_400_000;
  if (offsetAt(plan.timezone, firstAt) !== offsetAt(plan.timezone, lastAt)) out.add('clock change in the week');
  const screen = modelScreen(plan.timezone);
  for (const e of plan.entries) {
    if (!reaches(e, screen)) out.add('entry for another screen');
    else if (e.deleted) out.add('removed entry');
    if (e.from !== null && e.to !== null && e.to < e.from) out.add('overnight window');
    for (const b of [e.startsAt, e.endsAt]) {
      if (b === null) continue;
      const t = Date.parse(b);
      // Local hours start a whole number of hours from the week's first: 2026's changes in these zones move clocks by an hour.
      if (t > firstAt && t < lastAt && (t - firstAt) % 3_600_000 !== 0) out.add(t % 60_000 ? 'bound off the minute' : 'bound inside an hour');
    }
  }
  return [...out];
}

const quiet: EntryHistory = {
  idKey: 0,
  playlist: 0,
  priority: 0,
  aim: 0,
  from: null,
  to: null,
  days: null,
  startDate: null,
  endDate: null,
  startsAt: null,
  endsAt: null,
  offMinute: false,
  state: 1,
  publishedAt: 1,
  deleted: false,
  live: { playlist: 0, priority: 0 },
};
const firstOf = (h: History): EntryHistory => h.entries[0] ?? quiet;
/** An entry on every day all day, published, aimed as `e` is: it applies wherever its bounds allow. */
const always = (e: EntryHistory): EntryHistory => ({
  ...e,
  from: null,
  to: null,
  days: null,
  startDate: null,
  endDate: null,
  startsAt: null,
  endsAt: null,
  deleted: false,
});
/** The zones with a clock change in 2026, by index, and the week holding one. */
const CHANGES: readonly (readonly [zone: string, week: number])[] = [
  ['America/New_York', 0],
  ['America/St_Johns', 3],
  ...(OPEN_BUGS ? [['Australia/Lord_Howe', 2] as const] : []),
];

const constructed: ConstructedHistory<History>[] = [
  ...CHANGES.map(
    ([zone, week]): ConstructedHistory<History> => ({
      name: `a week with ${zone}'s clock change`,
      enters: ['clock change in the week'],
      // The Thursday of the week, so the local week is the one named.
      build: (h): History => ({ ...h, zone: ZONE_NAMES.indexOf(zone), week, at: 3 * 96 + 48 }),
    }),
  ),
  {
    name: 'an entry from late evening past midnight',
    enters: ['overnight window'],
    build: (h): History => ({ ...h, entries: [{ ...always(firstOf(h)), aim: 0, from: 88, to: 8 }, ...h.entries.slice(1)] }),
  },
  ...([false, true] as const).map(
    (offMinute): ConstructedHistory<History> => ({
      name: offMinute ? 'a takeover starting 30 seconds past a quarter hour' : 'a takeover starting and ending inside an hour',
      enters: [offMinute ? 'bound off the minute' : 'bound inside an hour'],
      build: (h): History => {
        // Wednesday, a quarter or three past a UTC hour, inside the week the Thursday `at` shows in every zone; one of
        // its bounds is inside a local hour in every zone, the three-quarter offsets included.
        const start = 2 * 96 + 4 * (((h.at % 24) + 24) % 24) + 1 + 2 * (h.nudge % 2);
        return {
          ...h,
          at: 3 * 96,
          entries: [{ ...always(firstOf(h)), aim: 0, priority: 2, startsAt: start, endsAt: start + 3, offMinute }, ...h.entries.slice(1)],
        };
      },
    }),
  ),
  {
    name: 'two entries of one priority, every screen and the screen',
    enters: ['tie: target'],
    build: (h): History => {
      const e = always(firstOf(h));
      return { ...h, entries: [{ ...e, aim: 3, playlist: 1 }, { ...e, aim: 0, playlist: 2 }, ...h.entries.slice(2)] };
    },
  },
  {
    name: 'a draft and a published entry alike',
    enters: ['tie: draft after published'],
    build: (h): History => {
      const e = { ...always(firstOf(h)), aim: 3 };
      // The draft's id sorts first, so only the draft order puts it last.
      return {
        ...h,
        entries: [
          { ...e, idKey: 5, playlist: 1, state: 1 },
          { ...e, idKey: 0, playlist: 2, state: 0 },
        ],
      };
    },
  },
  {
    name: 'two drafts alike',
    enters: ['tie: drafts by id'],
    build: (h): History => {
      const e = { ...always(firstOf(h)), aim: 1 };
      return {
        ...h,
        entries: [
          { ...e, idKey: 4, playlist: 1, state: 2 },
          { ...e, idKey: 1, playlist: 2, state: 0 },
        ],
      };
    },
  },
  {
    name: 'a removed entry that would win',
    enters: ['removed entry'],
    build: (h): History => ({ ...h, entries: [{ ...always(firstOf(h)), aim: 3, priority: 2, playlist: 1, state: 1, deleted: true }, ...h.entries.slice(1)] }),
  },
  {
    name: 'an entry for another screen that would win',
    enters: ['entry for another screen'],
    build: (h): History => ({ ...h, entries: [{ ...always(firstOf(h)), aim: 4, priority: 2, playlist: 1 }, ...h.entries.slice(1)] }),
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
    const [, to, playlist, takeover] = hour.segments[0] ?? [0, 60, DEFAULT, false];
    const wrong = playlist === DEFAULT ? 'p0' : DEFAULT;
    const segments: [number, number, string, boolean][] = [[0, 1, wrong, takeover], [1, to, playlist, takeover], ...hour.segments.slice(1)];
    const hours = week.hours.map((dd, i) => (i === d ? dd.map((x, j) => (j === h ? { ...hour, segments: segments.filter((g) => g[0] < g[1]) } : x)) : dd));
    return trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: { ...week, hours } } : o));
  };

const campaign = { runs: 15, fixedSeeds: [20261203], bases: 1 };
/** The states a property requires, the constructed histories that enter only those, and the rest of `all` counted. */
function reach<S extends string, H>(required: readonly S[], all: readonly S[], made: readonly ConstructedHistory<H>[]) {
  return {
    states: required,
    measured: all.filter((s) => !required.includes(s)),
    constructed: made.filter((c) => c.enters.every((s) => required.some((r) => r === s))),
  };
}
const AUTHORITY =
  'docs/architecture.md, Schedule rules; packages/contract/src/shapes.ts, ScheduleEntry and TimeWindow; packages/tools/README.md, Schedule; src/lib/schedule.ts, weekOf and its header';
const LIMITS =
  "The zones in the model's table, in 2026 only; Lord Howe's half-hour change only with CMS_ORACLE_OPEN_BUGS=1 (#804). No window whose from equals its to. Windows on quarter hours, bounds on them or 30 s past.";

// ------------------------------------------------------------------------------------------------ the week view, as drafted

const weekDriver = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  try {
    observe(
      'week',
      observeWeek(
        weekOf({
          screen: { id: SCREEN.id, timezone: plan.timezone },
          groups: GROUPS,
          entries: plan.entries,
          defaultPlaylistId: DEFAULT,
          at: new Date(plan.at),
        }),
      ),
    );
  } catch (error) {
    observe('week', { threw: String(error) });
  }
};
const weekModel = (plan: Plan) => expectWeek(plan, drafted(plan));

oracleProperty({
  id: 'schedule.week-layout',
  law: {
    statement:
      "For every schedule, screen and instant, the week view's dates are the seven local dates, Monday first, of the screen's week holding the instant; each hour of a date is null exactly when no instant reads that local hour in the screen's zone, and otherwise starts at the first instant that does; and its segments run from minute 0 to 60 without gaps, each a maximal run of one playlist and takeover mark.",
    authority: `${AUTHORITY}; the existing test 'keeps 24 local hours on a day the clocks change'`,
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
      history: { constructed: "a week with America/New_York's clock change" },
      corrupt: (trace) => {
        const week = weekIn(trace, 'week');
        return week && trace.map((o) => (o.checkpoint === 'week' ? { ...o, value: { ...week, dates: week.dates.map((d) => addDays(d, 1)) } } : o));
      },
    },
  ],
});

const DRAFT_STATES: State[] = [
  'overnight window',
  'bound inside an hour',
  'bound off the minute',
  'tie: target',
  'tie: draft after published',
  'tie: drafts by id',
  'removed entry',
  'entry for another screen',
];

oracleProperty({
  id: 'schedule.week-plays',
  law: {
    statement:
      "For every schedule as drafted, every minute the week view draws plays what the schedule rule picks at that local minute in the screen's zone among the entries that reach the screen and are not removed, in the order a publish lists them (published ones by when, then drafts, then by id): the highest priority, then screen over group over org, then the later startsAt (none earliest), then the later in that order; else the default playlist. It is marked a takeover exactly when the entry that wins has an endsAt.",
    authority: AUTHORITY,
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
  calibrations: [{ name: 'another playlist for a minute', law: 'week plays', history: { constructed: 'two drafts alike' }, corrupt: anotherPlaylist('week') }],
});

// ------------------------------------------------------------------------------------------------ as screens have it, beside the player

/**
 * The screen's manifest schedule as a publish compiles it from what is published: each live version, by when it was
 * published (`order`, packages/tools/src/publishing.ts), through the compiler's Screen schedule.
 */
function manifestOf(plan: Plan): ScreenManifest {
  const live = plan.entries.flatMap((e) => (e.live ? [{ ...e.live, id: e.id, publishedAt: e.publishedAt }] : []));
  const schedule = screenSchedule(
    live.map((e) => {
      const targetId = targetIdOf(e);
      const entry: TargetedEntry = { id: e.id, playlist: e.playlistId, priority: e.priority, target: e.target, order: e.publishedAt ?? 0 };
      if (targetId !== undefined) entry.targetId = targetId;
      if (e.startDate) entry.startDate = e.startDate;
      if (e.endDate) entry.endDate = e.endDate;
      if (e.days) entry.days = e.days;
      if (e.from) entry.from = e.from;
      if (e.to) entry.to = e.to;
      if (e.startsAt) entry.startsAt = e.startsAt;
      if (e.endsAt) entry.endsAt = e.endsAt;
      return entry;
    }),
    { id: SCREEN.id, groups: GROUPS.filter((g) => g.screenIds.includes(SCREEN.id)).map((g) => g.id) },
  );
  const playlist = (id: string) => ({ id, name: id, transition: { type: 'cut' as const }, items: [] });
  return {
    schema: MANIFEST_SCHEMA,
    id: 'm',
    generatedAt: '2026-01-01T00:00:00Z',
    screen: { id: SCREEN.id, name: SCREEN.name, timezone: plan.timezone, orientation: 'landscape' },
    files: {},
    templates: {},
    spots: {},
    playlists: Object.fromEntries([DEFAULT, ...PLAYLISTS].map((id) => [id, playlist(id)])),
    dataSources: {},
    schedule,
    defaultPlaylist: DEFAULT,
  };
}

/** The player's answers: the instant asked, the playlist, and whether a takeover plays it. */
const isAsked = (v: unknown): v is [number, string, boolean][] => Array.isArray(v) && v.every((x) => Array.isArray(x) && x.length === 3);

/** The minutes of each hour the player is asked at (a limit), beside each segment's start: the quarter hours. */
const ASKED = [0, 15, 30, 45];

const liveDriver = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  let week: ObservedWeek;
  try {
    week = observeWeek(
      weekOf({
        screen: { id: SCREEN.id, timezone: plan.timezone },
        groups: GROUPS,
        entries: publishedEntries(plan.entries),
        defaultPlaylistId: DEFAULT,
        at: new Date(plan.at),
      }),
    );
    observe('week', week);
  } catch (error) {
    observe('week', { threw: String(error) });
    return;
  }
  const view = scheduleOf(manifestOf(plan));
  const asked: [number, string, boolean][] = [];
  for (const day of week.hours)
    for (const hour of day) {
      if (!hour) continue;
      for (const m of new Set([...ASKED, ...hour.segments.map((g) => g[0])])) {
        const at = hour.at + m * 60_000;
        const p = playing(view, new Date(at));
        asked.push([at, p.playlist, p.takeover !== undefined]);
      }
    }
  observe('player', asked);
};

/** The schedule as screens have it, in the model's terms: each live version, never removed, never a draft. */
const asPublished = (plan: Plan): Drafted[] =>
  asDrafted(
    plan.entries.flatMap((e) => (e.live ? [{ ...e, ...e.live, deleted: false, published: true, draftChanged: false, publishedAt: e.publishedAt }] : [])),
    modelScreen(plan.timezone),
  );

oracleProperty({
  id: 'schedule.week-as-published',
  law: {
    statement:
      "For every schedule, the week view over the schedule as screens have it (publishedEntries: each published entry as published, a removal or a change not yet published left as it was, a draft never published left out) and the player's own pick (player-core's playing over the screen's manifest, its entries in publish order) both play, at every minute the view draws, what the schedule rule picks among those published versions.",
    authority: `${AUTHORITY}; packages/tools/README.md, Schedule ("Entry views carry live, the published version"); #181 (Save and publish)`,
    limits: `${LIMITS} The player is asked at the quarter hours and each segment's start.`,
  },
  owns: ['src/lib/schedule.ts#weekOf', 'src/lib/schedule.ts#publishedEntries'],
  histories: { arbitrary: historyArb, ...campaign, ...reach(['removed entry', 'tie: draft after published'], STATES, constructed) },
  resolve,
  model: (plan) => expectWeek(plan, asPublished(plan)),
  reached: reachedWeek,
  driver: liveDriver,
  check: (plan, trace, expected) => {
    const week = weekIn(trace, 'week');
    const cms = checkLayout('as published', week, expected) ?? (week && checkMinutes('as published', week, expected));
    if (cms) return cms;
    const asked = trace.find((o) => o.checkpoint === 'player')?.value;
    const plays = playsOver(asPublished(plan), DEFAULT);
    for (const [at, playlist, takeover] of isAsked(asked) ? asked : []) {
      const owed = plays(localTime(at, plan.timezone), at);
      const v = differs(
        'player',
        'as published',
        { playlist, takeover },
        { playlist: owed.playlistId, takeover: owed.takeover },
        `the player at ${new Date(at).toISOString()} picks another playlist`,
      );
      if (v) return v;
    }
    return pass;
  },
  calibrations: [
    {
      name: 'the CMS shows a removal before it is published',
      law: 'as published',
      history: { constructed: 'a removed entry that would win' },
      corrupt: anotherPlaylist('week'),
    },
    {
      name: 'the player picks the default',
      law: 'as published',
      history: { constructed: 'a removed entry that would win' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'player' && isAsked(o.value) ? { ...o, value: o.value.map(([at]) => [at, DEFAULT, false]) } : o)),
    },
  ],
});

// ------------------------------------------------------------------------------------------------ the entry preview

interface PreviewPlan extends Plan {
  draft: Parameters<typeof entryPreview>[0]['draft'];
}

const NAMES: Record<string, string> = { p0: 'Breakfast', p1: 'Lunch', p2: 'Flash' };
const nameOf = (id: string) => NAMES[id] ?? id;

/**
 * The preview's history as a plan. A new entry fully tied with an unpublished entry for the screen is moved a priority
 * up (a limit, above); so is an edited one outside CMS_ORACLE_OPEN_BUGS, the case the CMS gets wrong.
 */
function resolvePreview(h: PreviewHistory): PreviewPlan {
  const plan = resolve(h);
  const replaced = h.draft.replaces === null ? undefined : plan.entries[h.draft.replaces];
  const draft = {
    playlistId: PLAYLISTS[h.draft.playlist] ?? 'p0',
    priority: h.draft.priority,
    ...windowOf(h.draft, mondayOf(h)),
    replaces: replaced?.id ?? null,
  };
  const tied = (e: ScheduleEntryView) =>
    e.id !== draft.replaces &&
    !e.deleted &&
    (!e.published || e.draftChanged) &&
    e.target === 'screen' &&
    e.screenId === SCREEN.id &&
    e.startsAt === null &&
    e.priority === draft.priority;
  while ((replaced === undefined || !OPEN_BUGS) && plan.entries.some(tied)) draft.priority += 1;
  return { ...plan, draft };
}

/** The draft as the model's entry: aimed at the screen, with the id of the entry it changes, a draft. */
function draftEntry(plan: PreviewPlan): Drafted {
  const { replaces, playlistId, ...rest } = plan.draft;
  return {
    id: replaces ?? 'draft',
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
  };
}

/** Over the week's local minutes: those the draft would play alone, and who wins each of them over everything. */
function expectPreview(plan: PreviewPlan) {
  const mine = draftEntry(plan);
  const others = plan.entries.filter((e) => e.id !== plan.draft.replaces);
  const winner = ruleOver(asDrafted([...others, mine], modelScreen(plan.timezone)));
  const draftPlays = ruleOver([mine]);
  const { hours } = weekHolding(plan.at, plan.timezone);
  let alone = 0;
  let lost = 0;
  let beaten: { priority: number; playlistIds: Set<string> } | null = null;
  for (const day of hours)
    for (const hour of day)
      for (const m of hour.minutes) {
        if (!m || !draftPlays(m.local, m.at)) continue;
        alone++;
        const w = winner(m.local, m.at);
        if (!w || w === mine) continue;
        lost++;
        if (w.endsAt !== null) continue;
        if (!beaten || w.priority > beaten.priority) beaten = { priority: w.priority, playlistIds: new Set([w.playlistId]) };
        else if (w.priority === beaten.priority) beaten.playlistIds.add(w.playlistId);
      }
  const name = nameOf(plan.draft.playlistId);
  const kind = alone === 0 ? 'does not play' : lost === alone ? 'would not play' : lost ? 'plays, except' : 'plays';
  return { name, kind, raise: beaten && beaten.priority < 99 ? { priority: beaten.priority + 1, above: [...beaten.playlistIds].map(nameOf) } : null };
}
type ExpectedPreview = ReturnType<typeof expectPreview>;

const previewDriver = (plan: PreviewPlan, observe: (checkpoint: string, value: unknown) => void) => {
  try {
    const p = entryPreview({
      screen: { id: SCREEN.id, timezone: plan.timezone },
      groups: GROUPS,
      entries: plan.entries,
      draft: plan.draft,
      defaultPlaylistId: DEFAULT,
      names: nameOf,
      at: new Date(plan.at),
    });
    observe('preview', { text: p.text, raise: p.raise });
  } catch (error) {
    observe('preview', { threw: String(error) });
  }
};

interface ObservedPreview {
  text: string;
  raise: { priority: number; above: string } | null;
}
const isPreview = (v: unknown): v is ObservedPreview => typeof v === 'object' && v !== null && 'text' in v && 'raise' in v;
const previewOf = (trace: readonly Observation[]) => {
  const v = trace.find((o) => o.checkpoint === 'preview')?.value;
  return isPreview(v) ? v : undefined;
};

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
] as const;
type PreviewState = (typeof PREVIEW_STATES)[number];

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
  return out;
}

const quietDraft: PreviewHistory['draft'] = { playlist: 0, priority: 0, from: null, to: null, days: null, startDate: null, endDate: null, replaces: null };
const previewConstructed: ConstructedHistory<PreviewHistory>[] = [
  {
    name: 'a draft whose dates miss the week',
    enters: ['draft never plays'],
    build: (h): PreviewHistory => ({ ...h, draft: { ...quietDraft, startDate: 8 + Math.abs(h.at % 2), endDate: 9 } }),
  },
  {
    name: 'a draft under an entry for every screen, always, a priority above',
    enters: ['draft always loses'],
    build: (h): PreviewHistory => ({
      ...h,
      entries: [{ ...always(h.entries[0] ?? quiet), aim: 0, priority: 2, playlist: 1 }],
      draft: { ...quietDraft, playlist: 0, priority: 1, days: h.draft.days === null || h.draft.days.length === 0 ? null : h.draft.days },
    }),
  },
  {
    name: 'a draft all day under a morning entry a priority above',
    enters: ['draft loses sometimes'],
    build: (h): PreviewHistory => ({
      ...h,
      entries: [{ ...always(h.entries[0] ?? quiet), aim: 1, priority: 2, playlist: 1, from: 24, to: 42 }],
      draft: { ...quietDraft, priority: 1 },
    }),
  },
  {
    name: 'a draft alone',
    enters: ['draft never loses'],
    build: (h): PreviewHistory => ({ ...h, entries: [], draft: { ...quietDraft, playlist: h.draft.playlist } }),
  },
  {
    name: 'a draft under an entry at priority 99',
    enters: ['beaten at 99', 'draft loses sometimes'],
    build: (h): PreviewHistory => ({
      ...h,
      entries: [{ ...always(h.entries[0] ?? quiet), aim: 3, priority: 99, playlist: 1, from: 40, to: 60 }],
      draft: { ...quietDraft, priority: 0 },
    }),
  },
  {
    name: 'a draft under a takeover',
    enters: ['beaten by a takeover', 'draft loses sometimes'],
    // Wednesday 10:00–12:00 UTC, inside the week the Thursday `at` shows in every zone.
    build: (h): PreviewHistory => ({
      ...h,
      at: 3 * 96,
      entries: [{ ...always(h.entries[0] ?? quiet), aim: 0, priority: 2, playlist: 2, startsAt: 2 * 96 + 40, endsAt: 2 * 96 + 48 }],
      draft: { ...quietDraft, priority: 0 },
    }),
  },
  {
    name: 'a draft that changes a published entry',
    enters: ['edits an entry'],
    build: (h): PreviewHistory => ({
      ...h,
      entries: [{ ...always(h.entries[0] ?? quiet), aim: 3, state: 1 }, ...h.entries.slice(1)],
      draft: { ...h.draft, replaces: 0 },
    }),
  },
];

const PREVIEW_AUTHORITY =
  '#181 ("What this screen will play", "Raise priority above"); src/lib/schedule.ts, entryPreview and EntryPreview; packages/tools/src/inputs.ts (priority 0 to 99, takeovers above)';

oracleProperty({
  id: 'schedule.preview-says',
  law: {
    statement:
      "For every draft aimed at a screen, over the local minutes of the week holding `at` at which the draft alone would play: the preview says '<name> does not play this week' when there are none; '<name> would not play' when, with every other entry as drafted (the one it changes left out), another entry wins all of them; else 'Plays <name> …', followed by ', except …' exactly when another entry wins some of them.",
    authority: PREVIEW_AUTHORITY,
    limits: `${LIMITS} A new entry is never fully tied with an unpublished entry for the screen; an edited one is only with CMS_ORACLE_OPEN_BUGS=1 (#803).`,
  },
  owns: ['src/lib/schedule.ts#entryPreview'],
  histories: {
    arbitrary: previewArb,
    ...campaign,
    ...reach(['draft never plays', 'draft always loses', 'draft loses sometimes', 'draft never loses', 'edits an entry'], PREVIEW_STATES, previewConstructed),
  },
  resolve: resolvePreview,
  model: expectPreview,
  reached: reachedPreview,
  driver: previewDriver,
  check: (_plan, trace, expected) => {
    const p = previewOf(trace);
    return differs('preview', 'preview says', p && kindOf(p.text, expected.name), expected.kind) ?? pass;
  },
  calibrations: [
    {
      name: 'says it plays where it always loses',
      law: 'preview says',
      history: { constructed: 'a draft under an entry for every screen, always, a priority above' },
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
    limits: `${LIMITS} A new entry is never fully tied with an unpublished entry for the screen; an edited one is only with CMS_ORACLE_OPEN_BUGS=1 (#803).`,
  },
  owns: ['src/lib/schedule.ts#entryPreview'],
  histories: {
    arbitrary: previewArb,
    ...campaign,
    ...reach(['draft loses sometimes', 'beaten at 99', 'beaten by a takeover'], PREVIEW_STATES, previewConstructed),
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
