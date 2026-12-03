/**
 * This oracle owns what the screen plays next: the `Sequencer`'s walk through the live playlist,
 * checked on each step `next` and `peek` return. It owns `src/index.ts#Sequencer` and the schedule
 * code `next` calls.
 *
 * ```ts
 * s.next(now)        // → the item after the last one returned, wrapping to the first, skipping items whose spot the manifest lacks
 * s.next(now)        // → the live playlist's first playable item when the live playlist changed since the last step
 * s.setManifest(m2)  // → the place carries over: the next step is the item after it in m2's playlist, with m2's spot
 * s.again()          // → the next step returns the last place again
 * s.peek(now)        // → what next(now) would return, and the next step is unchanged
 * ```
 *
 * After `a, b` on a playlist of `a, b, c`, a new manifest that drops spot `c` makes the next step `a`:
 * the place is a position in the playlist, so a missing spot is skipped and the walk wraps.
 *
 * Two parts decide a step. The live playlist: the one the schedule plays at the step's instant
 * (`schedule-model.ts`, the rule `schedule.oracle.ts` checks). The place: the position of the last
 * step, kept across manifests while the live playlist stays the same, and forgotten when it changes.
 *
 * The laws, from the `Sequencer` comments in src/index.ts, the `Sequencer` tests in
 * src/index.test.ts, and docs/architecture.md (Player, Playback):
 *
 * - For every run of `next`, `peek`, `again` and `setManifest`, `next` returns the live playlist's
 *   first item at or after the position after its place (at its place, right after `again`) whose
 *   spot the manifest now set has, wrapping past the end; the place is forgotten when the live
 *   playlist changed. The step carries the manifest's own playlist and spot.
 * - For every such run, `peek` returns what `next` would at that moment, and moves nothing.
 *
 * The model keeps the place and the live playlist's id, and reads the live playlist from the
 * schedule model. Histories start from one of three manifests that differ in which spots exist, the
 * order of one playlist's items and the spots' names, and take up to twenty actions at three
 * instants, two of them across the breakfast window's start.
 *
 * Limits. Every manifest's playlists keep their length and keep at least one playable spot: a
 * playlist that is shorter than the place, or has nothing to play, is not generated. `again` comes
 * only right after a `next` that returned a step, with only `peek` or `setManifest` between, as the
 * player calls it.
 */
import type { Playlist, ScreenManifest, Spot } from '@signforge/contract';
import { MANIFEST_SCHEMA } from '@signforge/contract';
import { differs, type Observation, oracleProperty, pass, type Verdict } from '@tanstack/oracles';
import fc from 'fast-check';
import { Sequencer } from '../src/index';
import { expectedPlaying } from './schedule-model';

/** Monday 2026-11-16 in UTC: before breakfast, its first minute, and noon. */
const INSTANTS = [Date.UTC(2026, 10, 16, 5, 59), Date.UTC(2026, 10, 16, 6, 0), Date.UTC(2026, 10, 16, 12, 0)];

const image = (id: string, variant: number): Spot => ({ id, name: `${id} v${variant}`, kind: 'image', file: `sha-${id}`, fit: 'cover', durationMs: 5000 });
const playlist = (id: string, spots: string[]): Playlist => ({ id, name: id, transition: { type: 'cut' }, items: spots.map((spot) => ({ spot })) });

/**
 * Three manifests. Each keeps `all` at four items and `breakfast` at two, so a place carries over;
 * they differ in the spots they lack, the order of `all`, and each spot's name, so a step from the
 * wrong manifest shows.
 */
const VARIANTS: { all: string[]; breakfast: string[]; lacks: string[] }[] = [
  { all: ['a', 'b', 'c', 'd'], breakfast: ['e', 'f'], lacks: [] },
  { all: ['a', 'b', 'c', 'd'], breakfast: ['e', 'f'], lacks: ['b', 'f'] },
  { all: ['c', 'a', 'd', 'b'], breakfast: ['f', 'e'], lacks: ['a', 'd'] },
];

function manifest(variant: number): ScreenManifest {
  const v = VARIANTS[variant] ?? { all: [], breakfast: [], lacks: [] };
  const spots: Record<string, Spot> = {};
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) if (!v.lacks.includes(id)) spots[id] = image(id, variant);
  return {
    schema: MANIFEST_SCHEMA,
    id: `m${variant}`,
    generatedAt: '2026-11-16T00:00:00Z',
    screen: { id: 's', name: 'Screen', timezone: 'UTC', orientation: 'landscape' },
    files: {},
    templates: {},
    spots,
    playlists: { all: playlist('all', v.all), breakfast: playlist('breakfast', v.breakfast) },
    dataSources: {},
    schedule: [{ id: 'e1', playlist: 'breakfast', priority: 10, target: 'group', from: '06:00', to: '10:00' }],
    defaultPlaylist: 'all',
  };
}

type Action = { kind: 'next' | 'peek'; at: number } | { kind: 'swap'; variant: number } | { kind: 'again' };

const at = fc.integer({ min: 0, max: INSTANTS.length - 1 });
const variant = fc.integer({ min: 0, max: VARIANTS.length - 1 });
const actionArb: fc.Arbitrary<Action> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('next' as const), at }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('peek' as const), at }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('swap' as const), variant }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('again' as const) }) },
);
const historyArb = fc.record({ start: variant, actions: fc.array(actionArb, { maxLength: 20 }) });
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;

/**
 * The legal run: an `again` stays only when the last `next` or `again` before it was a `next`, as
 * the player calls it. Every `next` here returns a step, since every playlist has a playable spot.
 */
function resolve(h: History): History {
  let afterNext = false;
  const actions: Action[] = [];
  for (const a of h.actions) {
    if (a.kind === 'again' && !afterNext) continue;
    if (a.kind === 'next' || a.kind === 'again') afterNext = a.kind === 'next';
    actions.push(a);
  }
  return { start: h.start, actions };
}

/** What a step shows: the playlist and spot as the manifest holds them, and the position. */
const shown = (step: { playlist: Playlist; spot: Spot; index: number } | undefined) =>
  step === undefined ? undefined : { playlist: step.playlist, spot: step.spot, index: step.index };

function driver(plan: History, observe: (checkpoint: string, value: unknown) => void) {
  const s = new Sequencer(manifest(plan.start));
  plan.actions.forEach((a, i) => {
    try {
      if (a.kind === 'next') observe(`next ${i}`, shown(s.next(new Date(INSTANTS[a.at] ?? 0))));
      else if (a.kind === 'peek') observe(`peek ${i}`, shown(s.peek(new Date(INSTANTS[a.at] ?? 0))));
      else if (a.kind === 'swap') s.setManifest(manifest(a.variant));
      else s.again();
    } catch (error) {
      observe(`${a.kind} ${i}`, { threw: String(error) });
    }
  });
}

/** The place, as the laws state it: the live playlist it belongs to and the position of the last step. */
interface Place {
  playlist: string | undefined;
  position: number;
  repeat: boolean;
}

/** The step `next` owes from `place`, and the place after it. */
function step(m: ScreenManifest, place: Place, now: number) {
  const live = expectedPlaying(m, now, { kind: 'trusted' }).playlist;
  const items = m.playlists[live]?.items ?? [];
  const same = live === place.playlist;
  const first = !same ? 0 : place.repeat ? place.position : place.position + 1;
  for (let k = 0; k < items.length; k++) {
    const position = (first + k) % items.length;
    const spot = m.spots[items[position]?.spot ?? ''];
    if (spot) {
      return { shows: { playlist: m.playlists[live], spot, index: position }, after: { playlist: live, position, repeat: false } };
    }
  }
  return { shows: undefined, after: { playlist: live, position: -1, repeat: false } };
}

/** Every step owed, by checkpoint. */
function model(plan: History): Map<string, unknown> {
  const owed = new Map<string, unknown>();
  let m = manifest(plan.start);
  let place: Place = { playlist: undefined, position: -1, repeat: false };
  plan.actions.forEach((a, i) => {
    if (a.kind === 'swap') m = manifest(a.variant);
    else if (a.kind === 'again') place = { ...place, repeat: true };
    else {
      const { shows, after } = step(m, place, INSTANTS[a.at] ?? 0);
      owed.set(`${a.kind} ${i}`, shows);
      if (a.kind === 'next') place = after;
    }
  });
  return owed;
}

/** Compares every step owed under `kind` with what was observed there. */
const checkSteps =
  (kind: 'next' | 'peek', law: string) =>
  (_plan: History, trace: readonly Observation[], owed: Map<string, unknown>): Verdict => {
    for (const [checkpoint, expected] of owed) {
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

const AUTHORITY =
  'src/index.ts, Sequencer ("Walks the live playlist one spot at a time... a daypart change or a new manifest takes effect at the next spot boundary"; setManifest, again, peek); src/index.test.ts, describe Sequencer; docs/architecture.md, Player > Playback';
const LIMITS =
  'Playlists keep their length across manifests and always have a playable spot; again only right after a next that returned a step, with only peek or setManifest between; one schedule entry, read on a trusted clock.';

const fixed = [
  {
    name: 'a manifest that drops a spot: the walk skips it and wraps',
    history: {
      start: 0,
      actions: [
        { kind: 'next' as const, at: 2 },
        { kind: 'next' as const, at: 2 },
        { kind: 'swap' as const, variant: 1 },
        { kind: 'next' as const, at: 2 },
      ],
    },
  },
  {
    name: 'again after a manifest swap: the same place, from the new manifest',
    history: {
      start: 0,
      actions: [{ kind: 'next' as const, at: 2 }, { kind: 'swap' as const, variant: 2 }, { kind: 'again' as const }, { kind: 'next' as const, at: 2 }],
    },
  },
  {
    name: 'breakfast starts, then ends: each starts from its first item',
    history: {
      start: 0,
      actions: [
        { kind: 'next' as const, at: 0 },
        { kind: 'next' as const, at: 0 },
        { kind: 'next' as const, at: 1 },
        { kind: 'peek' as const, at: 2 },
        { kind: 'next' as const, at: 2 },
      ],
    },
  },
];

const histories = { arbitrary: historyArb, runs: 200, fixedSeeds: [20261203], fixed };

oracleProperty({
  id: 'sequencer.next',
  law: {
    statement:
      "For every run of next, peek, again and setManifest, next returns the live playlist's first item, at or after the position after the last step's (at the last step's own position right after again), whose spot the manifest now set has, wrapping past the end; when the live playlist differs from the last step's, from its first item. The step carries the manifest's own playlist and spot, and the item's position.",
    authority: AUTHORITY,
    limits: LIMITS,
  },
  owns: ['src/index.ts#Sequencer.next', 'src/index.ts#Sequencer.again', 'src/index.ts#Sequencer.peek', 'src/index.ts#Sequencer.setManifest'],
  histories,
  resolve,
  model,
  driver,
  check: checkSteps('next', 'next walks the live playlist'),
  calibrations: [{ name: 'a step that shows another position', law: 'next walks the live playlist', corrupt: shifted('next') }],
});

oracleProperty({
  id: 'sequencer.peek',
  law: {
    statement: 'For every run of next, peek, again and setManifest, peek returns what next would return at that moment, and the steps after it are unchanged.',
    authority: AUTHORITY,
    limits: LIMITS,
  },
  owns: ['src/index.ts#Sequencer.next', 'src/index.ts#Sequencer.again', 'src/index.ts#Sequencer.peek', 'src/index.ts#Sequencer.setManifest'],
  histories,
  resolve,
  model,
  driver,
  check: checkSteps('peek', 'peek previews next'),
  calibrations: [{ name: 'a peek that shows another position', law: 'peek previews next', corrupt: shifted('peek') }],
});
