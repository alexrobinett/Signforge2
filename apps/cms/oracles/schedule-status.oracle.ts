/**
 * This oracle owns what the CMS says about screens' state: the Screens page's summary line (`summarise`), which screens
 * need someone, are in touch or retired, a time in the screen's own zone (`localClock`, and the asleep pill's "wakes"),
 * and Overview's Playing now, setup checklist and unpublished drafts. It owns `src/lib/screen-status.ts` and
 * `src/lib/overview.ts`.
 *
 * ```ts
 * summarise(screens)                       // → '6 screens · 4 playing now · 1 asleep on purpose · 1 unreachable, still playing · 1 needs you'
 * localClock(wakesAt, 'Asia/Kolkata', now) // → '07:00' when wakesAt is today there, 'Thu 07:00' on another day
 * playingNow(screens)                      // → one row per spot and playlist shown by screens that took their publish, most first
 * setupSteps({ templateSpot, defaultPlaylist, screens }) // → each step ticked only once screens have it
 * unpublished({ spots, playlists, entries })              // → the five newest drafts, each saying what screens have of it
 * ```
 *
 * A screen in New York asleep until 00:30 on Thursday, asked at 23:00 on Wednesday there (04:00 Thursday in UTC): is it
 * "wakes 00:30" or "wakes Thu 00:30"? The screen's own date decides, not UTC's or the viewer's: "Thu 00:30".
 *
 * Two parts decide the answers. The state: each screen's kind and reason, and whether it took its publish (it reports
 * the manifest it should). The clock: an instant read in the screen's zone, whose local date says "today".
 *
 * The laws, from #253, #334, #357, #397, docs/research/cms-ux.md ("offline usually means unreachable, still playing")
 * and the CMS README's Decided rules (Playing now). Where a law's detail has no source but the code, its authority says "new
 * law, owner approves":
 *
 * - For every fleet, the summary counts the screens, those playing now (online, updating, unreachable and behind), and
 *   then, only when there are some, those asleep on purpose, unreachable, and needing someone.
 * - For every screen, it is retired exactly when its credential was revoked; in touch unless unreachable, or unreachable
 *   and behind; and the count that needs someone leaves retired ones out.
 * - For every instant, zone and now, the time is "HH:MM" in the screen's zone when the instant falls on today's local
 *   date there, else the local weekday first; an asleep screen's pill says it wakes then.
 * - For every online screen, its pill is "Online" and its line says why it plays: as scheduled, or the default playlist
 *   because nothing is scheduled now (#848).
 * - For every fleet, Playing now has one row per spot and playlist shown by screens that took their publish and are not
 *   asleep, retired or needing someone, with their count, most first, then by name, whatever order the screens come in.
 * - For every org, each setup step is ticked only once screens have it.
 * - For every set of drafts, Overview names the five newest, each with what screens have of it.
 *
 * The model (`schedule-status-model.ts`) reads the state and the zone table of `schedule-week-model.ts`. Histories draw
 * up to six screens of every kind and reason, in the zones of that table, with instants in 2026.
 *
 * Limits. Zones are the model's table, 2026 only. Spot names differ, and so do drafts' edit times, since the sources
 * do not order ties. "How long ago" (`ago`) is wording, not a law (README); unit tests cover it.
 */
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import fc from 'fast-check';
import { playingNow, setupSteps, unpublished } from '../src/lib/overview';
import { describeScreen, isRetired, localClock, needingYou, reachable, summarise } from '../src/lib/screen-status';
import type { ScreenView } from '../src/lib/screen-types';
import { histories as declare, replaced, seen, stepper, whole } from './checkpoints';
import {
  checklist,
  clockThere,
  type Draft,
  inTouch,
  needing,
  newestDrafts,
  onlineLine,
  playingRows,
  retired,
  type Screen,
  summary,
} from './schedule-status-model';
import { ZONES } from './schedule-week-model';

const KINDS = ['online', 'updating', 'asleep', 'unreachable', 'needs_you'] as const;
const REASONS = ['behind', 'revoked', 'nothing_published', 'fallback'] as const;
const ZONE_NAMES = Object.keys(ZONES);
const MANIFESTS = [null, 'm1', 'm2'];
/** 2026-11-16, a Monday, 00:00 UTC. */
const BASE = Date.UTC(2026, 10, 16);
const QUARTER = 15 * 60_000;

/** Spot names that the one name order sorts unlike code units or a non-numeric order: by number, case aside. */
const SPOTS = ['Spot 2', 'Spot 10', 'Menu b', 'Menu C', 'Café'];
const screenArb = fc.record({
  kind: fc.integer({ min: 0, max: KINDS.length - 1 }),
  reason: fc.integer({ min: 0, max: REASONS.length - 1 }),
  /** The spot it shows, by index; one past the last shows nothing, two past reports nothing at all. */
  spot: fc.integer({ min: 0, max: SPOTS.length + 1 }),
  /** The playlist its schedule plays the spot from. */
  playlist: fc.integer({ min: 0, max: 1 }),
  asleep: fc.boolean(),
  /** No schedule entry plays now, so the default playlist does; never while the display sleeps. */
  byDefault: fc.boolean(),
  desired: fc.integer({ min: 0, max: 2 }),
  reported: fc.integer({ min: 0, max: 2 }),
});
const draftArb = fc.record({
  kind: fc.integer({ min: 0, max: 2 }),
  published: fc.boolean(),
  deleted: fc.boolean(),
  takeover: fc.boolean(),
  named: fc.boolean(),
});
const historyArb = fc.record({
  screens: fc.array(screenArb, { maxLength: 6 }),
  zone: fc.integer({ min: 0, max: ZONE_NAMES.length - 1 }),
  /** Quarter hours after BASE: now, and the instant read in the screen's zone. */
  now: fc.integer({ min: 0, max: 7 * 96 }),
  at: fc.integer({ min: -2 * 96, max: 9 * 96 }),
  templateSpot: fc.boolean(),
  /** The default playlist's published spots; -1 for no default. */
  defaultSpots: fc.integer({ min: -1, max: 2 }),
  drafts: fc.array(draftArb, { maxLength: 8 }),
});
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;

interface Plan {
  screens: Screen[];
  timezone: string;
  now: number;
  at: number;
  templateSpot: boolean;
  publishedSpotCount: number | null;
  drafts: Draft[];
}

function resolve(h: History): Plan {
  return {
    screens: h.screens.map((s) => {
      const kind = KINDS[s.kind] ?? 'online';
      const spot = SPOTS[s.spot];
      return {
        kind,
        reason: kind === 'needs_you' ? (REASONS[s.reason] ?? 'behind') : null,
        showing:
          s.spot === SPOTS.length + 1
            ? null
            : {
                spot: spot ? { id: `spt_${s.spot}`, name: spot } : null,
                playlist: { id: `pls_${s.playlist}`, name: `Loop ${s.playlist}` },
                asleep: s.asleep,
                byDefault: s.byDefault && !s.asleep,
              },
        desiredManifestId: MANIFESTS[s.desired] ?? null,
        reportedManifestId: MANIFESTS[s.reported] ?? null,
      };
    }),
    timezone: ZONE_NAMES[h.zone] ?? 'UTC',
    now: BASE + h.now * QUARTER,
    at: BASE + h.at * QUARTER,
    templateSpot: h.templateSpot,
    publishedSpotCount: h.defaultSpots < 0 ? null : h.defaultSpots,
    // Edit times differ: the sources do not order ties.
    drafts: h.drafts.map((d, i) => ({
      kind: (['spot', 'playlist', 'entry'] as const)[d.kind] ?? 'spot',
      id: `d${i}`,
      name: d.named ? `Draft ${i}` : '',
      published: d.published,
      deleted: d.kind === 2 && d.published && d.deleted,
      takeover: d.takeover,
      updatedAt: 1000 + ((i * 7) % 8) * 10 + i,
    })),
  };
}

/** A screen as the tools list it, the fields these functions read. */
function asView(s: Screen, plan: Plan): Pick<ScreenView, 'timezone' | 'lastSeenAt' | 'state' | 'showing' | 'desiredManifestId' | 'reportedManifestId'> {
  return {
    timezone: plan.timezone,
    lastSeenAt: plan.now - 60_000,
    state: { kind: s.kind, reason: s.reason, wakesAt: s.kind === 'asleep' ? new Date(plan.at).toISOString() : null, filesMissing: null },
    showing: s.showing && {
      asleep: s.showing.asleep,
      wakesAt: null,
      playlist: s.showing.playlist,
      takeover: false,
      byDefault: s.showing.byDefault,
      spot: s.showing.spot && { ...s.showing.spot, kind: 'template', template: 'base/clock@1.2.4', templateName: 'Clock', image: null },
      spots: 1,
    },
    desiredManifestId: s.desiredManifestId,
    reportedManifestId: s.reportedManifestId,
  };
}

function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void) {
  const views = plan.screens.map((s) => asView(s, plan));
  const step = stepper(observe);
  step('summary', () => summarise(views));
  step('states', () => ({ retired: views.map(isRetired), inTouch: views.map(reachable), needing: needingYou(views) }));
  step('clock', () => ({
    clock: localClock(new Date(plan.at).toISOString(), plan.timezone, plan.now),
    asleep: describeScreen(
      {
        timezone: plan.timezone,
        lastSeenAt: null,
        showing: null,
        state: { kind: 'asleep', reason: null, wakesAt: new Date(plan.at).toISOString(), filesMissing: null },
      },
      plan.now,
    ).word,
  }));
  step('online', () => views.filter((v) => v.state.kind === 'online').map((v) => describeScreen(v, plan.now)));
  const rows = (list: typeof views) => playingNow(list).map((r) => ({ spot: r.spot.name, playlist: r.playlist, screens: r.screens }));
  step('playing', () => ({ rows: rows(views), reversed: rows(views.toReversed()) }));
  step('setup', () =>
    setupSteps({
      templateSpot: plan.templateSpot,
      defaultPlaylist: plan.publishedSpotCount === null ? null : { publishedSpotCount: plan.publishedSpotCount },
      screens: views,
    }),
  );
  step('drafts', () => {
    const of = (kind: Draft['kind']) => plan.drafts.filter((d) => d.kind === kind);
    return unpublished({
      spots: of('spot').map((d) => ({ id: d.id, name: d.name, published: d.published, updatedAt: d.updatedAt })),
      playlists: of('playlist').map((d) => ({ id: d.id, name: d.name, published: d.published, updatedAt: d.updatedAt })),
      entries: of('entry').map((d) => ({
        id: d.id,
        takeover: d.takeover,
        deleted: d.deleted,
        published: d.published,
        updatedAt: d.updatedAt,
        playlistName: d.name || null,
      })),
    }).map((u) => ({ kind: u.kind, id: u.id, name: u.name, word: u.word }));
  });
}

const model = (plan: Plan) => ({
  summary: summary(plan.screens),
  states: { retired: plan.screens.map(retired), inTouch: plan.screens.map(inTouch), needing: needing(plan.screens) },
  clock: { clock: clockThere(plan.at, plan.timezone, plan.now), asleep: `Asleep · wakes ${clockThere(plan.at, plan.timezone, plan.now)}` },
  online: plan.screens.filter((s) => s.kind === 'online').map(onlineLine),
  playing: { rows: playingRows(plan.screens), reversed: playingRows(plan.screens) },
  setup: checklist(plan),
  drafts: newestDrafts(plan.drafts),
});
type Expected = ReturnType<typeof model>;
const at = (checkpoint: keyof Expected, law: string) => whole<Expected>(checkpoint, law);

const STATES = [
  'every kind',
  'another local date',
  'today, another UTC date',
  'every online line',
  'counted and left out',
  'one spot from two playlists',
  'behind and fallback',
  'a screen that took a publish',
  'more than five drafts',
] as const;
type State = (typeof STATES)[number];

function reached(plan: Plan): State[] {
  const out: State[] = [];
  if (KINDS.every((k) => plan.screens.some((s) => s.kind === k))) out.push('every kind');
  const sameLocal = !/^[A-Z]/.test(clockThere(plan.at, plan.timezone, plan.now));
  const sameUtc = new Date(plan.at).toISOString().slice(0, 10) === new Date(plan.now).toISOString().slice(0, 10);
  if (!sameLocal) out.push('another local date');
  if (sameLocal && !sameUtc) out.push('today, another UTC date');
  const online = plan.screens.filter((s) => s.kind === 'online');
  const lines = [
    (s: Screen) => s.showing?.spot && s.showing.byDefault,
    (s: Screen) => s.showing?.spot && !s.showing.byDefault,
    (s: Screen) => s.showing && !s.showing.spot,
    (s: Screen) => !s.showing,
  ];
  if (lines.every((line) => online.some(line))) out.push('every online line');
  const rows = playingRows(plan.screens);
  const shown = plan.screens.filter((s) => s.showing?.spot).length;
  if (rows.length && rows.reduce((n, r) => n + r.screens, 0) < shown) out.push('counted and left out');
  if (new Set(rows.map((r) => r.spot)).size < rows.length) out.push('one spot from two playlists');
  if (plan.screens.some((s) => s.reason === 'behind') && plan.screens.some((s) => s.reason === 'fallback')) out.push('behind and fallback');
  if (checklist(plan).screen) out.push('a screen that took a publish');
  if (plan.drafts.length > 5) out.push('more than five drafts');
  return out;
}

const one = (kind: number, over: Partial<History['screens'][number]> = {}) => ({
  kind,
  reason: 0,
  spot: 0,
  playlist: 0,
  asleep: false,
  byDefault: false,
  desired: 2,
  reported: 2,
  ...over,
});
const constructed = {
  'every kind': (h: History): History => ({ ...h, screens: [0, 1, 2, 3, 4].map((k) => one(k, { reason: h.now % 4 })) }),
  // New York (UTC-5), 23:00 on a Wednesday, and 00:30 the next local day.
  'another local date': (h: History): History => ({ ...h, zone: ZONE_NAMES.indexOf('America/New_York'), now: 2 * 96 + 4 * 28, at: 2 * 96 + 4 * 29 + 2 }),
  // Kolkata (UTC+5:30): 01:00 local is 19:30 UTC the day before; 23:00 local is 17:30 UTC the same local day.
  'today, another UTC date': (h: History): History => ({ ...h, zone: ZONE_NAMES.indexOf('Asia/Kolkata'), now: 96 + 4 * 19 + 2, at: 2 * 96 + 4 * 17 + 2 }),
  // Online: a spot by default and as scheduled, no spot by default, and nothing reported.
  'every online line': (h: History): History => ({
    ...h,
    screens: [
      one(0, { spot: h.now % SPOTS.length, byDefault: true }),
      one(0, { spot: (h.now + 1) % SPOTS.length }),
      one(0, { spot: SPOTS.length, byDefault: true }),
      one(0, { spot: SPOTS.length + 1 }),
      ...h.screens.slice(4),
    ],
  }),
  'counted and left out': (h: History): History => ({
    ...h,
    screens: [one(0), one(1, { spot: 1 }), one(0, { spot: 0, reported: 1 }), one(2), one(4, { reason: 0 }), one(0, { asleep: true })],
  }),
  // Spot A from Loop 1 and from Loop 0 on two screens each, Loop 1 listed first: equal counts, so the playlist's name orders them.
  'one spot from two playlists': (h: History): History => ({
    ...h,
    screens: [one(0, { playlist: 1 }), one(0), one(1), one(1, { playlist: 1 }), ...h.screens.slice(4)],
  }),
  // Needs you: behind (still playing an older version), and gone back to its fallback.
  'behind and fallback': (h: History): History => ({ ...h, screens: [one(4, { reason: 0 }), one(4, { reason: 3 }), ...h.screens.slice(2)] }),
  'a screen that took a publish': (h: History): History => ({
    ...h,
    defaultSpots: 1 + (h.now % 2),
    screens: [one(h.now % 4, { reported: 1 }), ...h.screens.slice(1)],
  }),
  'more than five drafts': (h: History): History => ({
    ...h,
    drafts: [0, 1, 2, 0, 1, 2, 2].map((kind, i) => ({ kind, published: i % 2 === 0, deleted: i % 3 === 0, takeover: i % 2 === 1, named: i !== 6 })),
  }),
} satisfies Record<State, (h: History) => History>;

const histories = declare(historyArb, STATES, constructed);
const LIMITS = "Zones of the schedule model's table, instants in 2026; spot names and drafts' edit times differ.";
const shared = { resolve, model, reached, driver };
const RULES = 'apps/cms/README.md, Decided rules (Playing now; owner, 2026-12-03)';
/** The README's Retired filter: "Retired shows the revoked screens, kept out of the list and its counts otherwise". */
const RETIRED = 'apps/cms/README.md, Layout (Screens: the Retired filter)';

oracleProperty({
  id: 'status.summary',
  law: {
    statement:
      'For every fleet, the line under the Screens heading is "<n> screen(s) · <m> playing now", m counting online, updating and unreachable screens (unreachable ones still play from their cache) and those behind (an older version from their cache), not one gone back to its fallback; then, each only when there are some and in this order, "<a> asleep on purpose", "<u> unreachable, still playing", "<k> needs you" (or "need you"), joined by " · ".',
    authority: `${RULES}; docs/research/cms-ux.md ("offline usually means unreachable, still playing"); new law, owner approves: the line's wording and order`,
    limits: LIMITS,
  },
  owns: ['src/lib/screen-status.ts#summarise'],
  histories: histories(['every kind', 'behind and fallback']),
  ...shared,
  check: at('summary', 'summary'),
  calibrations: [
    {
      name: 'counts asleep screens as playing',
      law: 'summary',
      history: { constructed: 'every kind' },
      corrupt: replaced('summary', () => '5 screens · 4 playing now'),
    },
  ],
});

oracleProperty({
  id: 'status.states',
  law: {
    statement:
      'For every screen, it is retired exactly when it needs someone because its credential was revoked; in touch (a restart reaches it) unless it is unreachable, or unreachable and behind; and the count of screens that need someone leaves retired ones out.',
    authority: `#253 ("Restart is offered on a screen that can't be reached"); ${RETIRED}; new law, owner approves: a screen unreachable and behind is out of touch too`,
    limits: LIMITS,
  },
  owns: ['src/lib/screen-status.ts#isRetired', 'src/lib/screen-status.ts#reachable', 'src/lib/screen-status.ts#needingYou'],
  histories: histories(['every kind']),
  ...shared,
  check: at('states', 'states'),
  calibrations: [
    {
      name: 'counts a retired screen as needing someone',
      law: 'states',
      history: { constructed: 'every kind' },
      corrupt: replaced('states', (v) => (typeof v === 'object' && v !== null ? { ...v, needing: 99 } : v)),
    },
  ],
});

oracleProperty({
  id: 'status.local-clock',
  law: {
    statement:
      'For every instant, screen time zone and now, the time shown is the 24-hour "HH:MM" the screen\'s clock reads at the instant when that is on the local date the screen\'s clock reads now, and otherwise the local weekday\'s three letters, a space and "HH:MM"; an asleep screen\'s pill reads "Asleep · wakes " and that time.',
    authority: `docs/research/cms-ux.md (a screen's state as a fact in its own terms); new law, owner approves: the screen's own zone and date decide, and the "07:00" and "Thu 07:00" format`,
    limits: LIMITS,
  },
  owns: ['src/lib/screen-status.ts#localClock', 'src/lib/screen-status.ts#describeScreen'],
  histories: histories(['another local date', 'today, another UTC date']),
  ...shared,
  check: at('clock', 'local clock'),
  calibrations: [
    {
      name: 'the time in UTC',
      law: 'local clock',
      history: { constructed: 'today, another UTC date' },
      corrupt: replaced('clock', () => ({ clock: '17:30', asleep: 'Asleep · wakes 17:30' })),
    },
  ],
});

/**
 * An online screen's line with no spot shown: only its reason is decided (#855), so it must start "Playing", end with
 * that reason and name no spot; each such line is then compared as the model's null.
 */
const decided = (line: unknown, why: string) =>
  typeof line === 'string' && line.startsWith('Playing ') && line.endsWith(why) && !SPOTS.some((spot) => line.includes(spot));

oracleProperty({
  id: 'status.online',
  law: {
    statement:
      'For every online screen, its pill is "Online" in the online tone, and its line says why it plays what it plays: "Playing <spot> · as scheduled" while a schedule entry plays, and "Playing <spot> · the default playlist: nothing is scheduled now" when no entry plays and the default does, never "as scheduled"; with no spot shown, the line starts "Playing", ends with that reason and names no spot.',
    authority: `#848 ("distinguish actual default playback from an active schedule"; owner, 2026-12-12); #855 (a screen's status reads "the default playlist: nothing is scheduled now" instead of "as scheduled"); docs/backend-plan.md, A first default playlist (#243); apps/cms/e2e/screens.spec.ts (the tile reads "Online" and "Playing Welcome · the default playlist: nothing is scheduled now"); docs/research/cms-ux.md, idea 4 (the online state's own shape)`,
    limits: `${LIMITS} The line with no spot shown is checked by its reason only.`,
  },
  owns: ['src/lib/screen-status.ts#describeScreen'],
  histories: histories(['every online line']),
  ...shared,
  check: (_plan, trace, expected: Expected) => {
    const got = seen(trace, 'online');
    const judged = Array.isArray(got)
      ? got.map((d, i) => {
          const e = expected.online[i];
          return e && e.line === null && typeof d === 'object' && d !== null && 'line' in d && decided(d.line, e.why) ? { ...d, line: null } : d;
        })
      : got;
    const want = expected.online.map((e) => ({ tone: e.tone, word: e.word, line: e.line }));
    return differs('online', 'online line', judged, want) ?? pass;
  },
  calibrations: [
    {
      name: 'says as scheduled while the default plays',
      law: 'online line',
      history: { constructed: 'every online line' },
      corrupt: replaced('online', (v) =>
        Array.isArray(v)
          ? v.map((d) =>
              typeof d === 'object' && d !== null && 'line' in d && typeof d.line === 'string' ? { ...d, line: d.line.replace(/ · .*/, ' · as scheduled') } : d,
            )
          : v,
      ),
    },
  ],
});

oracleProperty({
  id: 'overview.playing-now',
  law: {
    statement:
      "For every fleet, in whatever order its screens come, Overview's Playing now has one row per spot and playlist shown by the screens that took their publish (they report the manifest they should), show a spot, and are not asleep (by their state or what they show), retired, or needing someone; each row has the spot's name, the playlist's name their schedule plays it from and how many of those screens show it; the most screens first, then by the spot's name, then the playlist's, in the one name order (English, numbers by value, case and accents aside).",
    authority: `#357 (Playing now); #397 (asleep screens "out of Playing now"); ${RULES}; apps/cms/README.md, Checks (Overview e2e: "a screen that missed a publish under Needs you (and out of Playing now)"); new law, owner approves: the other needs-you reasons left out, and the rows' order`,
    limits: LIMITS,
  },
  owns: ['src/lib/overview.ts#playingNow'],
  histories: histories(['counted and left out', 'one spot from two playlists']),
  ...shared,
  check: at('playing', 'playing now'),
  calibrations: [
    {
      name: 'counts every screen showing a spot',
      law: 'playing now',
      history: { constructed: 'counted and left out' },
      corrupt: replaced('playing', (v) => {
        const wrong = [
          { spot: 'Spot A', playlist: 'Loop 0', screens: 4 },
          { spot: 'Spot B', playlist: 'Loop 0', screens: 2 },
        ];
        return typeof v === 'object' && v !== null ? { ...v, rows: wrong } : v;
      }),
    },
    {
      name: "names the first screen's playlist",
      law: 'playing now',
      history: { constructed: 'one spot from two playlists' },
      corrupt: replaced('playing', (v) => {
        const wrong = [{ spot: 'Spot A', playlist: 'Loop 1', screens: 4 }];
        return typeof v === 'object' && v !== null ? { ...v, reversed: wrong } : v;
      }),
    },
  ],
});

oracleProperty({
  id: 'overview.setup',
  law: {
    statement:
      'For every org, the setup checklist ticks its spot step exactly when there is a spot made from a template; its default step exactly when the default playlist is published with spots in it; and its screen step exactly when, with that default, a screen that is not retired reports a manifest.',
    authority: `#334 (the setup checklist); #397 (the default step reads the published spots); apps/cms/README.md, Checks (Overview e2e: "a new org's setup checklist ticks off a spot made from its New spot, a published default playlist and a test screen that took a publish"); ${RETIRED}`,
    limits: LIMITS,
  },
  owns: ['src/lib/overview.ts#setupSteps'],
  histories: histories(['a screen that took a publish']),
  ...shared,
  check: at('setup', 'setup'),
  calibrations: [
    {
      name: 'never ticks the screen step',
      law: 'setup',
      history: { constructed: 'a screen that took a publish' },
      corrupt: replaced('setup', (v) => (typeof v === 'object' && v !== null ? { ...v, screen: false } : v)),
    },
  ],
});

oracleProperty({
  id: 'overview.drafts',
  law: {
    statement:
      'For every set of unpublished spots, playlists and schedule entries, Overview names the five most recently edited, newest first: a spot or playlist by its name, an entry as "Schedule: <playlist>" or "Takeover: <playlist>" ("a playlist" when its name is missing), each with "removed, not published", "changes not published" (published before) or "never published".',
    authority: `#357 (Unpublished drafts); new law, owner approves: five rows, newest first, and their labels`,
    limits: LIMITS,
  },
  owns: ['src/lib/overview.ts#unpublished'],
  histories: histories(['more than five drafts']),
  ...shared,
  check: at('drafts', 'drafts'),
  calibrations: [
    {
      name: 'names the oldest',
      law: 'drafts',
      history: { constructed: 'more than five drafts' },
      corrupt: replaced('drafts', (v) => (Array.isArray(v) ? v.toReversed() : v)),
    },
  ],
});
