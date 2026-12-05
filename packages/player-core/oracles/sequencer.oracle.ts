/**
 * This oracle owns what the screen plays next: the `Sequencer`'s walk through the live playlist,
 * checked on each step `next` and `peek` return. It owns `src/index.ts#Sequencer` and the schedule
 * code `next` calls.
 *
 * ```ts
 * s.next(now, trust)  // → the first playable item after the live playlist's place, wrapping; its first item with no place
 * s.setManifest(m2)   // → each place carries over, found by its spot: the saved position if it still holds it, else its first
 *                     //   holder, else the playlist starts from its first item
 * s.again()           // → the last step's playlist repeats its place on its next step; nothing before any step
 * s.peek(now, trust)  // → what next(now, trust) would return, and nothing moves
 * ```
 *
 * After `a b c` of `a b c d`, a manifest whose playlist is `a b` makes the next step `a`: `c`, the
 * place, is gone, so the playlist starts from the top. A playlist that is reordered continues
 * after the same spot.
 *
 * Two parts decide a step. The live playlist: the one the schedule plays at the step's instant on
 * the step's clock (`schedule-model.ts`, the rule `schedule.oracle.ts` checks). The place: per
 * playlist, the spot and position of the last item that played there, and whether `again` asked
 * for it once more.
 *
 * The laws, from docs/architecture.md (Player > Sequencer; Player > Clock) and `ScheduleEntry` in
 * packages/contract/src/shapes.ts:
 *
 * - For every run of `next`, `peek`, `again` and `setManifest` on either clock, `next` returns the
 *   live playlist's first item, from the position after its place (at its place after `again`),
 *   whose spot the manifest now set has, wrapping past the end; from the first item when the
 *   playlist has no place or its place's spot is gone; nothing when no item is playable, keeping
 *   the place. The step carries the manifest's own playlist and spot, and the item's position. No
 *   call throws.
 * - For every such run, `peek` returns what `next` would at that moment, and moves nothing.
 *
 * The model keeps the places and the last step's playlist, and reads the live playlist from the
 * schedule model. Histories start from one of six manifests that differ in which spots exist, the
 * order and length of the playlists, repeated spots, and the spots' names, and take up to twenty
 * actions at four instants, on a trusted clock or one that is not, where `notBefore` is the
 * instant. Constructed histories enter each state the laws name.
 *
 * Limits. Instants are four, on one Monday in UTC: the schedule's own edges and zones are
 * `schedule.oracle.ts`'s. Playlists' ids stay the same across manifests.
 */
import type { Playlist, ScreenManifest, Spot } from '@signforge/contract';
import { MANIFEST_SCHEMA } from '@signforge/contract';
import { type ConstructedHistory, differs, type Observation, oracleProperty, pass, type Verdict } from '@tanstack/oracles';
import fc from 'fast-check';
import { Sequencer } from '../src/index';
import { expectedPlaying, type Trust } from './schedule-model';

/**
 * Monday 2026-11-16 in UTC: before breakfast, its first minute, noon, and 13:30. The alert
 * takeover's bounds hold noon and 13:30, its local window only 13:30: on an untrusted clock it
 * plays at noon too.
 */
const INSTANTS = [Date.UTC(2026, 10, 16, 5, 59), Date.UTC(2026, 10, 16, 6, 0), Date.UTC(2026, 10, 16, 12, 0), Date.UTC(2026, 10, 16, 13, 30)];

const image = (id: string, variant: number): Spot => ({ id, name: `${id} v${variant}`, kind: 'image', file: `sha-${id}`, fit: 'cover', durationMs: 5000 });
const alert = (variant: number): Spot => ({
  id: 'g',
  name: `g v${variant}`,
  kind: 'template',
  template: 'base/alert@1.0.0',
  data: {},
  assets: {},
  durationMs: 60_000,
});
const playlist = (id: string, spots: string[]): Playlist => ({ id, name: id, transition: { type: 'cut' }, items: spots.map((spot) => ({ spot })) });

/**
 * Six manifests: the same playlists, reordered, shortened, lengthened with a spot twice, and
 * lacking some spots or all of `all`'s and `breakfast`'s. Each spot's name carries its manifest,
 * so a step from the wrong one shows.
 */
const VARIANTS: { all: string[]; breakfast: string[]; lacks: string[] }[] = [
  { all: ['a', 'b', 'c', 'd'], breakfast: ['e', 'f'], lacks: [] },
  { all: ['a', 'b', 'c', 'd'], breakfast: ['e', 'f'], lacks: ['b', 'f'] },
  { all: ['c', 'a', 'd', 'b'], breakfast: ['f', 'e'], lacks: ['a', 'd'] },
  { all: ['a', 'b'], breakfast: ['e'], lacks: [] },
  { all: ['a', 'b', 'c', 'd'], breakfast: ['e', 'f'], lacks: ['a', 'b', 'c', 'd', 'e', 'f'] },
  { all: ['b', 'd', 'a', 'b', 'c'], breakfast: ['e', 'f', 'e'], lacks: [] },
];
const EMPTY = 4;

function manifest(variant: number): ScreenManifest {
  const v = VARIANTS[variant] ?? { all: [], breakfast: [], lacks: [] };
  const spots: Record<string, Spot> = { g: alert(variant) };
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) if (!v.lacks.includes(id)) spots[id] = image(id, variant);
  return {
    schema: MANIFEST_SCHEMA,
    id: `m${variant}`,
    generatedAt: '2026-11-16T00:00:00Z',
    screen: { id: 's', name: 'Screen', timezone: 'UTC', orientation: 'landscape' },
    files: {},
    templates: {},
    spots,
    playlists: { all: playlist('all', v.all), breakfast: playlist('breakfast', v.breakfast), alerts: playlist('alerts', ['g']) },
    dataSources: {},
    schedule: [
      { id: 'e1', playlist: 'breakfast', priority: 10, target: 'group', from: '06:00', to: '10:00' },
      {
        id: 't1',
        playlist: 'alerts',
        priority: 100,
        target: 'org',
        from: '13:00',
        to: '14:00',
        startsAt: '2026-11-16T11:00:00Z',
        endsAt: '2026-11-16T15:00:00Z',
      },
    ],
    defaultPlaylist: 'all',
  };
}

type Action = { kind: 'next' | 'peek'; at: number; untrusted: boolean } | { kind: 'swap'; variant: number } | { kind: 'again' };

const at = fc.integer({ min: 0, max: INSTANTS.length - 1 });
const variant = fc.integer({ min: 0, max: VARIANTS.length - 1 });
const MAX_ACTIONS = 20;
const actionArb: fc.Arbitrary<Action> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('next' as const), at, untrusted: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('peek' as const), at, untrusted: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('swap' as const), variant }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('again' as const) }) },
);
const historyArb = fc.record({ start: variant, actions: fc.array(actionArb, { maxLength: MAX_ACTIONS }) });
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;

const trustAt = (a: { at: number; untrusted: boolean }): Trust => {
  const now = INSTANTS[a.at] ?? 0;
  return a.untrusted ? { kind: 'untrusted', notBefore: now } : { kind: 'trusted' };
};

/** What a step shows: the playlist and spot as the manifest holds them, and the position. */
const shown = (step: { playlist: Playlist; spot: Spot; index: number } | undefined) =>
  step === undefined ? undefined : { playlist: step.playlist, spot: step.spot, index: step.index };

function driver(plan: History, observe: (checkpoint: string, value: unknown) => void) {
  const s = new Sequencer(manifest(plan.start));
  plan.actions.forEach((a, i) => {
    try {
      if (a.kind === 'next' || a.kind === 'peek') {
        const trust = trustAt(a);
        const clock = trust.kind === 'trusted' ? {} : { clockTrusted: false as const, notBefore: trust.notBefore };
        const now = new Date(INSTANTS[a.at] ?? 0);
        observe(`${a.kind} ${i}`, shown(a.kind === 'next' ? s.next(now, clock) : s.peek(now, clock)));
      } else if (a.kind === 'swap') s.setManifest(manifest(a.variant));
      else s.again();
    } catch (error) {
      observe(`${a.kind} ${i}`, { threw: String(error) });
    }
  });
}

/** A playlist's place, as the laws state it. */
interface Place {
  spot: string;
  position: number;
  repeat: boolean;
}

const STATES = [
  'place found elsewhere',
  'place gone',
  'again, place gone',
  'spot twice',
  'playlist back',
  'nothing playable',
  'resumes after nothing',
  'again before a step',
  'again twice',
  'alert on an untrusted clock',
] as const;
type State = (typeof STATES)[number];

interface Owed {
  steps: Map<string, unknown>;
  states: Set<State>;
}

/** Every step owed, by checkpoint, and the states the run entered. */
function model(plan: History): Owed {
  const steps = new Map<string, unknown>();
  const states = new Set<State>();
  let m = manifest(plan.start);
  const places: Record<string, Place | undefined> = {};
  let last: string | undefined;
  let emptyBefore = false;
  plan.actions.forEach((a, i) => {
    if (a.kind === 'swap') {
      m = manifest(a.variant);
      return;
    }
    if (a.kind === 'again') {
      const place = last === undefined ? undefined : places[last];
      if (!place) states.add('again before a step');
      else if (place.repeat) states.add('again twice');
      if (place) place.repeat = true;
      return;
    }
    const trust = trustAt(a);
    const live = expectedPlaying(m, INSTANTS[a.at] ?? 0, trust).playlist;
    const spots = (m.playlists[live]?.items ?? []).map((item) => item.spot);
    const place = places[live];
    const holders = spots.flatMap((spot, position) => (spot === place?.spot ? [position] : []));
    const found = place === undefined ? undefined : holders.includes(place.position) ? place.position : holders[0];
    const from = place === undefined || found === undefined ? 0 : place.repeat ? found : found + 1;
    const order = spots.map((_, k) => (from + k) % spots.length);
    const position = order.find((p) => m.spots[spots[p] ?? ''] !== undefined);
    const spot = position === undefined ? undefined : m.spots[spots[position] ?? ''];
    steps.set(`${a.kind} ${i}`, position === undefined || spot === undefined ? undefined : { playlist: m.playlists[live], spot, index: position });
    if (a.kind !== 'next') return;
    if (place && found === undefined) states.add('place gone');
    if (place?.repeat && found === undefined) states.add('again, place gone');
    if (place && holders.length > 1 && found !== holders[0]) states.add('spot twice');
    if (place && found !== undefined && found !== place.position) states.add('place found elsewhere');
    if (place && last !== undefined && last !== live) states.add('playlist back');
    if (trust.kind === 'untrusted' && live === 'alerts') states.add('alert on an untrusted clock');
    if (position === undefined) {
      states.add('nothing playable');
      emptyBefore = true;
      return;
    }
    if (emptyBefore) states.add('resumes after nothing');
    emptyBefore = false;
    places[live] = { spot: spots[position] ?? '', position, repeat: false };
    last = live;
  });
  return { steps, states };
}

/** Compares every step owed under `kind` with what was observed there; any call that threw breaks the law. */
const checkSteps =
  (kind: 'next' | 'peek', law: string) =>
  (_plan: History, trace: readonly Observation[], owed: Owed): Verdict => {
    for (const o of trace) {
      if (typeof o.value === 'object' && o.value !== null && 'threw' in o.value) return differs(o.checkpoint, law, o.value, 'no throw') ?? pass;
    }
    for (const [checkpoint, expected] of owed.steps) {
      if (!checkpoint.startsWith(`${kind} `)) continue;
      const verdict = differs(checkpoint, law, trace.find((o) => o.checkpoint === checkpoint)?.value, expected);
      if (verdict) return verdict;
    }
    return pass;
  };

/** A trace whose first observed step of `kind` shows another position. */
const shifted = (kind: string) => (trace: readonly Observation[]) => {
  const i = trace.findIndex((o) => o.checkpoint.startsWith(`${kind} `));
  if (i < 0) return undefined;
  return trace.map((o, j) => (j === i ? { ...o, value: { shifted: o.value } } : o));
};

const next = (n: number, untrusted = false): Action => ({ kind: 'next', at: n, untrusted });
const swap = (v: number): Action => ({ kind: 'swap', variant: v });
const again: Action = { kind: 'again' };
/** A constructed run: its own actions first, then as many of the generated ones as fit. */
const run =
  (start: number, actions: Action[]) =>
  (h: History): History => ({ start, actions: [...actions, ...h.actions].slice(0, MAX_ACTIONS) });

const constructed: ConstructedHistory<History>[] = [
  { name: 'a reordered playlist: on after the same spot', enters: ['place found elsewhere'], build: run(0, [next(2), swap(2), next(2)]) },
  { name: 'a shorter playlist without the place: from the top', enters: ['place gone'], build: run(0, [next(2), next(2), next(2), swap(3), next(2)]) },
  { name: 'breakfast, then all again: on after its place', enters: ['playlist back'], build: run(0, [next(0), next(1), next(2)]) },
  {
    name: 'nothing playable for a while, then spots come back',
    enters: ['nothing playable', 'resumes after nothing'],
    build: run(0, [next(2), swap(EMPTY), next(2), swap(0), next(2)]),
  },
  { name: 'again before any step', enters: ['again before a step'], build: (h) => run(h.start, [again, next(2)])(h) },
  // A manifest with nothing playable gives no step to repeat.
  {
    name: 'again, then a manifest without the place: from the top',
    enters: ['place gone', 'again, place gone'],
    build: run(0, [next(2), next(2), next(2), again, swap(3), next(2)]),
  },
  {
    name: 'a spot twice in the playlist: on after the one that played',
    enters: ['spot twice'],
    build: run(5, [next(2), next(2), next(2), next(2), next(2)]),
  },
  { name: 'again twice', enters: ['again twice'], build: (h) => run(h.start === EMPTY ? 0 : h.start, [next(2), again, again, next(2)])(h) },
  {
    name: 'an alert takeover outside its local window, on an untrusted clock',
    enters: ['alert on an untrusted clock'],
    build: (h) => run(h.start, [next(2, true)])(h),
  },
];

const fixed = [
  { name: 'a manifest that drops a spot: the walk skips it and wraps', history: { start: 0, actions: [next(2), next(2), swap(1), next(2)] } },
  { name: 'again after a manifest swap: the same place, from the new manifest', history: { start: 0, actions: [next(2), swap(2), again, next(2)] } },
  {
    name: 'breakfast starts, then ends: all goes on after its place',
    history: { start: 0, actions: [next(0), next(0), next(1), { kind: 'peek' as const, at: 2, untrusted: false }, next(2)] },
  },
];

const histories = {
  arbitrary: historyArb,
  runs: 200,
  fixedSeeds: [20261203],
  states: STATES,
  constructed,
  fixed,
};

const AUTHORITY = 'docs/architecture.md, Player > Sequencer (owner, 2026-12-03, #801) and Player > Clock; packages/contract/src/shapes.ts, ScheduleEntry';
const LIMITS =
  "Four instants on one Monday in UTC, so the schedule's edges and zones are left to schedule.oracle.ts; playlist ids stay the same across manifests.";

oracleProperty({
  id: 'sequencer.next',
  law: {
    statement:
      "For every run of next, peek, again and setManifest on either clock, next returns the live playlist's first item, from the position after its place (at the place itself after again), whose spot the manifest now set has, wrapping past the end. A playlist's place is the item that last played there, found again by its spot: the saved position if it still holds that spot, else the first item that does; with no place, or its spot gone, the walk starts at the first item. With nothing playable next returns nothing and keeps the place. again before any step does nothing, and twice repeats the same place. The step carries the manifest's own playlist and spot, and the item's position; no call throws.",
    authority: AUTHORITY,
    limits: LIMITS,
  },
  owns: ['src/index.ts#Sequencer.next', 'src/index.ts#Sequencer.again', 'src/index.ts#Sequencer.peek', 'src/index.ts#Sequencer.setManifest'],
  histories,
  model,
  reached: (_plan, _trace, owed) => owed.states,
  driver,
  check: checkSteps('next', 'next walks the live playlist'),
  calibrations: [
    {
      name: 'a step that shows another position',
      law: 'next walks the live playlist',
      corrupt: shifted('next'),
      history: { fixed: 'a manifest that drops a spot: the walk skips it and wraps' },
    },
  ],
});

oracleProperty({
  id: 'sequencer.peek',
  law: {
    statement:
      'For every run of next, peek, again and setManifest on either clock, peek returns what next would return at that moment, and the steps after it are unchanged.',
    authority: AUTHORITY,
    limits: LIMITS,
  },
  owns: ['src/index.ts#Sequencer.next', 'src/index.ts#Sequencer.again', 'src/index.ts#Sequencer.peek', 'src/index.ts#Sequencer.setManifest'],
  histories,
  model,
  reached: (_plan, _trace, owed) => owed.states,
  driver,
  check: checkSteps('peek', 'peek previews next'),
  calibrations: [
    {
      name: 'a peek that shows another position',
      law: 'peek previews next',
      corrupt: shifted('peek'),
      history: { fixed: 'breakfast starts, then ends: all goes on after its place' },
    },
  ],
});
