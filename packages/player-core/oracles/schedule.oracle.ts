/**
 * This oracle owns the screen's choice of what plays: `playing(scheduleOf(manifest), now, trust)`,
 * checked on the playlist it returns and the takeover it names. It owns `src/index.ts#playing` and
 * `src/index.ts#scheduleOf`.
 *
 * ```ts
 * playing(view, now)                    // → the best entry that applies: priority, then screen > group > org,
 *                                       //   then the later startsAt (none is earliest), then the later in the schedule
 * playing(view, now)                    // → the default playlist when no entry applies
 * playing(view, now).takeover           // → the winner's id when it has an endsAt
 * playing(view, early, { clockTrusted: false, notBefore })
 *                                       // → bounded entries skipped, but an alert takeover plays while
 *                                       //   startsAt <= notBefore < endsAt, whatever its local window says
 * ```
 *
 * Monday's 22:00–02:00 entry plays at 01:00 on Tuesday, and not at 01:00 on Monday: the morning
 * part of an overnight window belongs to the day it opened on, for its days and its dates alike.
 *
 * Three parts decide the answer. The window: an entry's local `from`–`to`, days and dates, read in
 * the screen's zone. The bounds: `startsAt` and `endsAt`, absolute instants, read on the corrected
 * clock when it is trusted and on `notBefore`, the earliest the real time can be, when it is not.
 * The ranking among the entries that pass both.
 *
 * The laws, from `ScheduleEntry` and `TimeWindow` in packages/contract/src/shapes.ts and
 * docs/architecture.md (Schedule rules; Player > Clock):
 *
 * - For every schedule and instant on a trusted clock, the playlist is the highest-ranked entry's
 *   whose window holds the local time and whose bounds hold the instant, else the default.
 * - For every schedule on an untrusted clock, entries without bounds still follow their window on
 *   the clock's reading; an entry with a bound plays only when it is a takeover whose playlist plays
 *   base alerts alone and `notBefore` is within its bounds, and then whatever its local window,
 *   days and dates say (owner, 2026-12-03).
 * - For every schedule, instant and trust, the takeover named is the winning entry's id when that
 *   entry has an `endsAt`, and none otherwise.
 *
 * A window's edges are `TimeWindow`'s and `ScheduleEntry`'s (owner, 2026-12-03): a missing `from` is
 * 00:00 and a missing `to` 24:00, `from` equal to `to` is 24 hours, and only a window with both
 * crosses midnight. An entry that names a playlist the manifest lacks never applies.
 *
 * The model (`schedule-model.ts`) recomputes the answer from the manifest data, with no code from
 * `src/`. Histories draw up to six entries over nine days on a half-hour grid, in three fixed-offset
 * zones, with the instant a millisecond either side of a grid line or a minute past it. Constructed
 * histories put the instant (or `notBefore`) exactly on a window's or a bound's edge, an entry on each
 * weekday alone, and two entries in each kind of tie, so every edge and tie-break is reached on every
 * run. The driver builds the manifest, calls the production entry once and records its answer, or
 * the error it threw: every law says it returns.
 *
 * Limits. Zones are fixed-offset: a daylight-saving change is not generated, a documented limit
 * (#808). Instants come from a half-hour grid, so other minutes are reached only by the nudges. A
 * manifest without its default playlist is not generated: the contract refuses one.
 */
import type { ScheduleEntry, ScreenManifest, Spot, TargetLevel } from '@signforge/contract';
import { MANIFEST_SCHEMA } from '@signforge/contract';
import { type ConstructedHistory, differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import fc from 'fast-check';
import { playing, scheduleOf } from '../src/index';
import { applying, appliesLocally, expectedPlaying, localTime, type Trust, ZONE_OFFSET_MINUTES } from './schedule-model';

/** 2026-11-15, a Sunday, at 00:00 UTC: slot 0 of the grid. */
const BASE = Date.UTC(2026, 10, 15);
const SLOT_MS = 30 * 60_000;
const ZONES = Object.keys(ZONE_OFFSET_MINUTES);
const TARGETS: readonly TargetLevel[] = ['org', 'group', 'screen'];
/** A millisecond either side of a grid line, and a minute past it. */
const NUDGES = [0, -1, 1, 60_000];
/** p0–p2 exist; `gone` is a playlist the manifest lacks. */
const PLAYLISTS = ['p0', 'p1', 'p2', 'gone'];

/**
 * What each of p0–p2 plays: plain spots, base alerts only, an alert with a plain spot, an org's
 * own template named alert, nothing, or an alert and a spot the manifest lacks.
 */
const CONTENTS = [['plain'], ['alert', 'alert'], ['alert', 'plain'], ['orgAlert'], [], ['alert', 'missing']];
/** The index in CONTENTS of a playlist of base alerts alone. */
const ALERTS_ONLY = 1;
/** Nine days of half hours, so every weekday and an overnight window's morning after are reached. */
const DAYS = 9;

const SPOTS: Record<string, Spot> = {
  plain: { id: 'plain', name: 'Plain', kind: 'image', file: 'sha-plain', fit: 'cover', durationMs: 5000 },
  alert: { id: 'alert', name: 'Alert', kind: 'template', template: 'base/alert@1.0.0', data: {}, assets: {}, durationMs: 60_000 },
  orgAlert: { id: 'orgAlert', name: 'Org alert', kind: 'template', template: 'org-a/alert@1.0.0', data: {}, assets: {}, durationMs: 60_000 },
};

const slot = fc.integer({ min: 0, max: DAYS * 48 - 1 });
const boundSlot = fc.integer({ min: -48, max: (DAYS + 1) * 48 });
const nudge = fc.integer({ min: 0, max: NUDGES.length - 1 });

const entryArb = fc.record({
  playlist: fc.integer({ min: 0, max: PLAYLISTS.length - 1 }),
  priority: fc.integer({ min: 0, max: 2 }),
  target: fc.integer({ min: 0, max: 2 }),
  /** Half hours since local midnight; 48 is `24:00`. */
  from: fc.option(fc.integer({ min: 0, max: 48 })),
  to: fc.option(fc.integer({ min: 0, max: 48 })),
  days: fc.option(fc.subarray([0, 1, 2, 3, 4, 5, 6])),
  /** Days after 2026-11-14. */
  startDate: fc.option(fc.integer({ min: 0, max: DAYS + 1 })),
  endDate: fc.option(fc.integer({ min: 0, max: DAYS + 1 })),
  /** Grid slots, from a day before slot 0 to a day after the last `now`. */
  startsAt: fc.option(boundSlot),
  endsAt: fc.option(boundSlot),
});

type EntryHistory = typeof entryArb extends fc.Arbitrary<infer E> ? E : never;
interface At {
  slot: number;
  nudge: number;
}
interface History {
  zone: number;
  contents: [number, number, number];
  entries: EntryHistory[];
  now: At;
  /** Null: a trusted clock. Otherwise `notBefore`, the earliest the real time can be. */
  untrusted: At | null;
}

const content = fc.integer({ min: 0, max: CONTENTS.length - 1 });
/** Histories on one kind of clock: `untrusted` is `fc.constant(null)` for a trusted one. */
const historiesOn = (untrusted: fc.Arbitrary<At | null>): fc.Arbitrary<History> =>
  fc.record({
    zone: fc.integer({ min: 0, max: ZONES.length - 1 }),
    contents: fc.tuple(content, content, content),
    entries: fc.array(entryArb, { maxLength: 6 }),
    now: fc.record({ slot, nudge }),
    untrusted,
  });
const notBefore = fc.record({ slot: boundSlot, nudge });
const trustedArb = historiesOn(fc.constant(null));
const untrustedArb = historiesOn(notBefore);
const eitherArb = historiesOn(fc.option(notBefore));

interface Plan {
  manifest: ScreenManifest;
  now: number;
  trust: Trust;
}

const instant = (at: { slot: number; nudge: number }) => BASE + at.slot * SLOT_MS + (NUDGES[at.nudge] ?? 0);
const clockTime = (half: number) => (half === 48 ? '24:00' : `${String(Math.floor(half / 2)).padStart(2, '0')}:${half % 2 ? '30' : '00'}`);
const date = (day: number) => new Date(Date.UTC(2026, 10, 14 + day)).toISOString().slice(0, 10);
const iso = (s: number) => new Date(BASE + s * SLOT_MS).toISOString();

/**
 * One generated entry as a legal `ScheduleEntry`. Legality lives here: bounds out of order are
 * swapped, one slot apart at least, since the contract refuses an `endsAt` at or before `startsAt`.
 */
function entry(h: EntryHistory, i: number): ScheduleEntry {
  const e: ScheduleEntry = { id: `e${i}`, playlist: PLAYLISTS[h.playlist] ?? 'gone', priority: h.priority, target: TARGETS[h.target] ?? 'org' };
  if (h.from !== null) e.from = clockTime(h.from);
  if (h.to !== null) e.to = clockTime(h.to);
  if (h.days !== null) e.days = h.days;
  if (h.startDate !== null) e.startDate = date(h.startDate);
  if (h.endDate !== null) e.endDate = date(h.endDate);
  if (h.startsAt !== null && h.endsAt !== null) {
    const start = Math.min(h.startsAt, h.endsAt);
    e.startsAt = iso(start);
    e.endsAt = iso(Math.max(h.startsAt, h.endsAt, start + 1));
  } else if (h.startsAt !== null) e.startsAt = iso(h.startsAt);
  else if (h.endsAt !== null) e.endsAt = iso(h.endsAt);
  return e;
}

function resolve(h: History): Plan {
  const playlists: ScreenManifest['playlists'] = {
    pd: { id: 'pd', name: 'Default', transition: { type: 'cut' }, items: [{ spot: 'plain' }] },
  };
  h.contents.forEach((c, i) => {
    const id = `p${i}`;
    playlists[id] = { id, name: id, transition: { type: 'cut' }, items: (CONTENTS[c] ?? []).map((spot) => ({ spot })) };
  });
  return {
    manifest: {
      schema: MANIFEST_SCHEMA,
      id: 'm',
      generatedAt: '2026-11-14T00:00:00Z',
      screen: { id: 's', name: 'Screen', timezone: ZONES[h.zone] ?? 'UTC', orientation: 'landscape' },
      files: { 'sha-plain': { size: 1, type: 'image/png' } },
      templates: {},
      spots: SPOTS,
      playlists,
      dataSources: {},
      schedule: h.entries.map(entry),
      defaultPlaylist: 'pd',
    },
    now: instant(h.now),
    trust: h.untrusted === null ? { kind: 'trusted' } : { kind: 'untrusted', notBefore: instant(h.untrusted) },
  };
}

/** The production call, once, with its answer recorded, or the error it threw: every law says it returns. */
function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void) {
  const trust = plan.trust.kind === 'trusted' ? {} : { clockTrusted: false as const, notBefore: plan.trust.notBefore };
  try {
    const answer = playing(scheduleOf(plan.manifest), new Date(plan.now), trust);
    observe('playing', { playlist: answer.playlist, takeover: answer.takeover });
  } catch (error) {
    observe('playing', { threw: String(error) });
  }
}

const model = (plan: Plan) => expectedPlaying(plan.manifest, plan.now, plan.trust);
type Expected = ReturnType<typeof model>;

const observed = (trace: readonly Observation[]) => trace.find((o) => o.checkpoint === 'playing')?.value;
const field = (trace: readonly Observation[], key: 'playlist' | 'takeover') => {
  const v = observed(trace);
  return typeof v === 'object' && v !== null && key in v ? Reflect.get(v, key) : undefined;
};

/** A trace whose observed playlist is some other one. */
const otherPlaylist = (trace: readonly Observation[]) =>
  trace.map((o) =>
    o.checkpoint === 'playing' ? { ...o, value: { playlist: field(trace, 'playlist') === 'pd' ? 'p0' : 'pd', takeover: field(trace, 'takeover') } } : o,
  );

/** Fixed histories: cases the unit tests in src/index.test.ts name, as histories of this grammar. */
const quiet: EntryHistory = {
  playlist: 0,
  priority: 0,
  target: 0,
  from: null,
  to: null,
  days: null,
  startDate: null,
  endDate: null,
  startsAt: null,
  endsAt: null,
};
const at = (s: number): At => ({ slot: s, nudge: 0 });

const overnight = {
  name: 'an overnight window plays its morning part on the next day',
  // Monday 22:00–02:00; Tuesday 01:00 is slot 48 + 48 + 2.
  history: { zone: 0, contents: [0, 0, 0], entries: [{ ...quiet, from: 44, to: 4, days: [1] }], now: at(98), untrusted: null },
} satisfies { name: string; history: History };
const newestTakeover = {
  name: 'of two tied takeovers the later startsAt wins, wherever it is in the schedule',
  history: {
    zone: 1,
    contents: [0, 0, 0],
    entries: [
      { ...quiet, playlist: 1, startsAt: 10, endsAt: 30 },
      { ...quiet, playlist: 0, startsAt: 5, endsAt: 30 },
    ],
    now: at(20),
    untrusted: null,
  },
} satisfies { name: string; history: History };
const liveAlert = {
  name: 'an alert takeover plays on an untrusted clock while notBefore is within its bounds',
  history: { zone: 0, contents: [1, 0, 0], entries: [{ ...quiet, priority: 2, startsAt: 20, endsAt: 22 }], now: at(0), untrusted: at(21) },
} satisfies { name: string; history: History };
const alertOffDay = {
  name: 'an alert takeover plays on an untrusted clock whatever its local days say',
  history: {
    zone: 0,
    contents: [1, 0, 0],
    entries: [{ ...quiet, priority: 2, days: [6], from: 6, to: 8, startsAt: 20, endsAt: 22 }],
    now: at(0),
    untrusted: at(21),
  },
} satisfies { name: string; history: History };
const heldBack = {
  name: 'a takeover of an alert and a plain spot is held back on an untrusted clock',
  history: { zone: 0, contents: [2, 0, 0], entries: [{ ...quiet, priority: 2, startsAt: 20, endsAt: 22 }], now: at(21), untrusted: at(21) },
} satisfies { name: string; history: History };

/**
 * Reach. Random histories seldom put the instant on an edge or tie two entries, so constructed
 * histories put them there, and `reached` names what each history entered, read off the plan by
 * the model's own parts.
 */
const STATES = [
  'window edge',
  'overnight edge',
  'whole-day window',
  'one weekday',
  'bound edge',
  'notBefore edge',
  'alert outside its window',
  'tie: target',
  'tie: startsAt',
  'tie: order',
] as const;
type State = (typeof STATES)[number];

const hhmmMinutes = (text: string | undefined) => (text === undefined ? undefined : Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5)));
const nearBound = (t: number, e: ScheduleEntry) => [e.startsAt, e.endsAt].some((b) => b !== undefined && Math.abs(Date.parse(b) - t) <= 60_000);

function reached(plan: Plan): State[] {
  const out = new Set<State>();
  const { schedule, screen } = plan.manifest;
  const minute = localTime(plan.now, screen.timezone).minute;
  for (const e of schedule) {
    const [from, to] = [hhmmMinutes(e.from), hhmmMinutes(e.to)];
    for (const edge of [from, to])
      if (edge !== undefined && [edge - minute, edge - minute - 1440, edge - minute + 1440].some((d) => Math.abs(d) <= 1))
        out.add(from !== undefined && to !== undefined && to < from ? 'overnight edge' : 'window edge');
    if (e.from !== undefined && e.from === e.to) out.add('whole-day window');
    if (e.days?.length === 1) out.add('one weekday');
    if (plan.trust.kind === 'trusted' && nearBound(plan.now, e)) out.add('bound edge');
    if (plan.trust.kind === 'untrusted' && nearBound(plan.trust.notBefore, e)) out.add('notBefore edge');
  }
  const live = applying(plan.manifest, plan.now, plan.trust).map(({ entry: e }) => e);
  const local = localTime(plan.now, screen.timezone);
  if (plan.trust.kind === 'untrusted' && live.some((e) => e.endsAt !== undefined && !appliesLocally(e, local))) out.add('alert outside its window');
  const top = Math.max(...live.map((e) => e.priority));
  const tied = live.filter((e) => e.priority === top);
  if (new Set(tied.map((e) => e.target)).size > 1) out.add('tie: target');
  for (const a of tied) for (const b of tied) if (a !== b && a.target === b.target) out.add(a.startsAt === b.startsAt ? 'tie: order' : 'tie: startsAt');
  return [...out];
}

const odd = (n: number) => ((n % 2) + 2) % 2;
const zoneSlots = (h: History) => (ZONE_OFFSET_MINUTES[ZONES[h.zone] ?? 'UTC'] ?? 0) / 30;
/** Moves a slot a day either way to keep it on the grid, so a constructed history is one the arbitrary could draw. */
const onGrid = (slot: number) => (slot < 0 ? slot + 48 : slot >= DAYS * 48 ? slot - 48 : slot);
/** An edge hit exactly half the time, a millisecond before or after it otherwise. */
const edgeNudge = (h: History) => [0, 1, 0, 2][h.now.nudge] ?? 0;
/** The history's instant moved onto local half hour `half` of its own day. */
const onLocal = (h: History, half: number): At => ({ slot: onGrid(Math.floor(h.now.slot / 48) * 48 + half - zoneSlots(h)), nudge: edgeNudge(h) });
const firstEntry = (h: History): EntryHistory => h.entries[0] ?? { ...quiet, from: 18, to: 34 };

/** Entries that apply at the history's instant on any clock: no window, days, dates or bounds. */
const always = (e: EntryHistory): EntryHistory => ({
  ...e,
  playlist: e.playlist % 3,
  from: null,
  to: null,
  days: null,
  startDate: null,
  endDate: null,
  startsAt: null,
  endsAt: null,
});

const constructed: ConstructedHistory<History>[] = [
  {
    name: "the instant on an entry's from or to",
    enters: ['window edge'],
    build: (h): History => {
      const first = firstEntry(h);
      const from = first.from ?? 18;
      const to = first.to ?? 34;
      // An ordinary window, `from` before `to`, so this history enters no overnight edge.
      const e = { ...always(first), from: Math.min(from, to), to: Math.max(from, to, Math.min(from, to) + 1) };
      return { ...h, entries: [e, ...h.entries.slice(1)], now: onLocal(h, h.now.slot % 2 ? e.to : e.from) };
    },
  },
  {
    name: "the instant on an overnight window's from or to",
    enters: ['overnight edge'],
    build: (h): History => {
      const first = firstEntry(h);
      const a = first.from ?? 44;
      const b = first.to ?? 4;
      const e = { ...always(first), from: Math.max(a, b, 1), to: a === b ? 0 : Math.min(a, b) };
      return { ...h, entries: [e, ...h.entries.slice(1)], now: onLocal(h, h.now.slot % 2 ? e.to : e.from) };
    },
  },
  {
    name: 'the instant on or just before a window whose from equals its to',
    enters: ['whole-day window'],
    build: (h): History => {
      const edge = firstEntry(h).from ?? 18;
      const now = onLocal(h, h.now.slot % 2 ? edge - 1 : edge);
      // The weekday the instant is on: at `from` the window is that day's, a minute before it the day before's.
      const e = { ...always(firstEntry(h)), from: edge, to: edge, days: [localTime(instant(now), ZONES[h.zone] ?? 'UTC').weekday] };
      return { ...h, entries: [e, ...h.entries.slice(1)], now };
    },
  },
  {
    name: 'an alert takeover within its bounds on an untrusted clock, on a day its days leave out',
    enters: ['alert outside its window'],
    build: (h): History => {
      const nb = { slot: Math.min(Math.max(h.untrusted?.slot ?? h.now.slot, -47), (DAYS + 1) * 48 - 1), nudge: 0 };
      const weekday = localTime(instant(h.now), ZONES[h.zone] ?? 'UTC').weekday;
      const e = { ...always(firstEntry(h)), playlist: 0, priority: 2, days: [(weekday + 1) % 7], startsAt: nb.slot - 1, endsAt: nb.slot + 1 };
      return { ...h, contents: [ALERTS_ONLY, h.contents[1], h.contents[2]], entries: [e], untrusted: nb };
    },
  },
  // One per weekday: a fixed seed's few bases would otherwise miss some days.
  ...[0, 1, 2, 3, 4, 5, 6].map(
    (weekday): ConstructedHistory<History> => ({
      name: `an entry for weekday ${weekday} alone, on that day`,
      enters: ['one weekday'],
      build: (h): History => {
        // Local day 0 is Sunday 2026-11-15; Sunday is taken a week later, so the slot stays on the grid in every zone.
        const time = (((h.now.slot + zoneSlots(h)) % 48) + 48) % 48;
        const slot = (weekday === 0 ? 7 : weekday) * 48 + time - zoneSlots(h);
        return { ...h, entries: [{ ...always(firstEntry(h)), days: [weekday] }, ...h.entries.slice(1)], now: { slot, nudge: 0 } };
      },
    }),
  ),
  ...(['startsAt', 'endsAt'] as const).map(
    (bound): ConstructedHistory<History> => ({
      name: `the instant exactly on an entry's ${bound}, the entry alone`,
      enters: ['bound edge'],
      build: (h): History => ({ ...h, entries: [{ ...always(firstEntry(h)), [bound]: h.now.slot }], now: { slot: h.now.slot, nudge: 0 }, untrusted: null }),
    }),
  ),
  {
    name: 'notBefore on the bounds of an alert takeover',
    enters: ['notBefore edge'],
    build: (h): History => {
      const nb = { slot: h.untrusted?.slot ?? h.now.slot, nudge: edgeNudge(h) };
      const e = { ...always(firstEntry(h)), playlist: 0, startsAt: nb.slot - odd(nb.slot), endsAt: nb.slot + 1 - odd(nb.slot) };
      return { ...h, contents: [ALERTS_ONLY, h.contents[1], h.contents[2]], entries: [e, ...h.entries.slice(1)], untrusted: nb };
    },
  },
  {
    name: 'two entries of one priority, on different targets',
    enters: ['tie: target'],
    build: (h): History => {
      const e = always(firstEntry(h));
      return {
        ...h,
        entries: [
          { ...e, priority: 2 },
          { ...e, priority: 2, playlist: (e.playlist + 1) % 3, target: (e.target + 1) % 3 },
        ],
      };
    },
  },
  {
    name: 'two takeovers of one priority and target, started at different times',
    enters: ['tie: startsAt'],
    build: (h): History => {
      const e = { ...always(firstEntry(h)), priority: 2, endsAt: Math.min(h.now.slot + 2, DAYS * 48) };
      const late = { ...e, playlist: (e.playlist + 1) % 3, startsAt: Math.max(h.now.slot - 1, -48) };
      const early = { ...e, startsAt: Math.max(h.now.slot - 2, -48) };
      return {
        ...h,
        contents: [ALERTS_ONLY, ALERTS_ONLY, ALERTS_ONLY],
        entries: h.now.nudge % 2 ? [late, early] : [early, late],
        untrusted: h.untrusted === null ? null : h.now,
      };
    },
  },
  {
    name: 'two entries alike but for their playlist',
    enters: ['tie: order'],
    build: (h): History => {
      const e = { ...always(firstEntry(h)), priority: 2 };
      return { ...h, entries: [e, { ...e, playlist: (e.playlist + 1) % 3 }] };
    },
  },
];

const campaign = { runs: 200, fixedSeeds: [20261203] };
/** The states a property requires, the rest counted. */
const reach = (required: readonly State[]) => ({
  states: required,
  measured: STATES.filter((s) => !required.includes(s)),
  constructed: constructed.filter((c) => c.enters.every((s) => required.some((r) => r === s))),
});
const AUTHORITY =
  'packages/contract/src/shapes.ts, ScheduleEntry and TimeWindow (owner, 2026-12-03); docs/architecture.md, Schedule rules and Player > Clock (#200)';
const LIMITS =
  'Fixed-offset zones only: a daylight-saving change is a documented limit (#808); instants on a half-hour grid with nudges of a millisecond and a minute.';

oracleProperty({
  id: 'schedule.trusted-winner',
  law: {
    statement:
      "For every schedule and instant on a trusted clock, the playlist that plays is the playlist of the highest-ranked entry whose window, days and dates hold the screen's local time (an overnight window's morning part belonging to the day it opened on), whose startsAt (inclusive) and endsAt (exclusive) hold the instant, and whose playlist the screen has; ranked by priority, then screen over group over org, then the later startsAt with none earliest, then the later in the schedule. With none, the default playlist.",
    authority: AUTHORITY,
    limits: LIMITS,
  },
  owns: ['src/index.ts#playing', 'src/index.ts#scheduleOf'],
  histories: {
    arbitrary: trustedArb,
    ...campaign,
    ...reach(['window edge', 'overnight edge', 'whole-day window', 'one weekday', 'bound edge', 'tie: target', 'tie: startsAt', 'tie: order']),
    fixed: [overnight, newestTakeover],
  },
  resolve,
  model,
  reached,
  driver,
  check: (_plan, trace, expected: Expected) => differs('playing', 'trusted winner', field(trace, 'playlist'), expected.playlist) ?? pass,
  calibrations: [{ name: 'another playlist', law: 'trusted winner', corrupt: otherPlaylist, history: { fixed: overnight.name } }],
});

oracleProperty({
  id: 'schedule.untrusted-clock',
  law: {
    statement:
      "For every schedule on a clock the screen does not trust, an entry without startsAt or endsAt follows its window, days and dates on the clock's reading as on a trusted clock; an entry with either plays only when it has an endsAt, its playlist has at least one item and every item is a base alert template, and notBefore is at or after its startsAt (if any) and before its endsAt, and then whatever its local window, days and dates say. The ranking and the default are as on a trusted clock.",
    authority: AUTHORITY,
    limits: LIMITS,
  },
  owns: ['src/index.ts#playing', 'src/index.ts#scheduleOf'],
  histories: {
    arbitrary: untrustedArb,
    ...campaign,
    ...reach([
      'window edge',
      'overnight edge',
      'whole-day window',
      'one weekday',
      'notBefore edge',
      'alert outside its window',
      'tie: target',
      'tie: startsAt',
      'tie: order',
    ]),
    fixed: [liveAlert, alertOffDay, heldBack],
  },
  resolve,
  model,
  reached,
  driver,
  check: (_plan, trace, expected: Expected) => differs('playing', 'untrusted clock', field(trace, 'playlist'), expected.playlist) ?? pass,
  calibrations: [{ name: 'another playlist', law: 'untrusted clock', corrupt: otherPlaylist, history: { fixed: alertOffDay.name } }],
});

oracleProperty({
  id: 'schedule.takeover',
  law: {
    statement:
      'For every schedule, instant and clock trust, the takeover named is the id of the entry that plays when that entry has an endsAt, and none when it has none or the default plays.',
    authority: `${AUTHORITY}; docs/architecture.md, Content delivery (M3-19)`,
    limits: LIMITS,
  },
  owns: ['src/index.ts#playing', 'src/index.ts#scheduleOf'],
  histories: { arbitrary: eitherArb, ...campaign, ...reach(['bound edge', 'notBefore edge', 'tie: startsAt']), fixed: [newestTakeover, liveAlert] },
  resolve,
  model,
  reached,
  driver,
  check: (_plan, trace, expected: Expected) => differs('playing', 'takeover', field(trace, 'takeover'), expected.takeover) ?? pass,
  calibrations: [
    {
      name: 'no takeover named',
      law: 'takeover',
      history: { fixed: newestTakeover.name },
      corrupt: (trace) =>
        field(trace, 'takeover') === undefined
          ? undefined
          : trace.map((o) => (o.checkpoint === 'playing' ? { ...o, value: { playlist: field(trace, 'playlist'), takeover: undefined } } : o)),
    },
  ],
});
