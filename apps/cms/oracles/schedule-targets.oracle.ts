/**
 * This oracle owns how the CMS finds and reaches screens: the target picker's search (`findTargets`), name order
 * (`byName`, `namesOf`), the Screens table's sorts (`sortScreens`), whom a group reaches in words (`groupReach`), and how
 * an entry reaches one screen (`howItReaches`). It owns `src/lib/targets.ts` and `src/lib/schedule.ts#howItReaches`.
 *
 * ```ts
 * findTargets('drive north', screens, groups) // → screens with every word in their name or a group's name, by name
 * findTargets('all', screens, groups).org     // → true: every screen, as "every" or "all"
 * sortScreens(screens, 'status')              // → most urgent first, asleep last, by name within; '-status' the exact reverse
 * groupReach(smartGroup, screens, true)       // → 'Reaches these 2 screens now: A, B'
 * howItReaches(entry, 'scr_s', groups)        // → 'This screen', 'Via group Front', 'Every screen', or undefined
 * ```
 *
 * Is "Screen 02" before "screen 2"? Neither: numbers read by value and case aside, the two names read alike, so the
 * lower id comes first, on every read.
 *
 * Two parts decide the answers. The match: every word of a query, in any case, inside one of a thing's texts. The name
 * order: case and accents aside, digit runs by value, then id; the sorts order by their column first.
 *
 * The laws, from the comments of src/lib/targets.ts (#180, #186), `URGENCY` in src/lib/screen-status.ts, and #181:
 *
 * - For every query, the picker finds every screen exactly when each word is in "Every screen" or "all", the groups
 *   whose name holds each word, and the screens whose name or groups' names hold each word, each list in name order.
 * - For every list of screens and sort, the order is the sort's column (status by urgency, heard most recent first and
 *   never heard last), then name order; the `-` sort is the exact reverse.
 * - For every group, its reach in words counts the listed screens in it, names the first three by name, and leads with
 *   the words for a listed group, a smart one, or a smart one sent a takeover now.
 * - For every list of ids, `namesOf` names them in name order, an id no screen has by itself.
 * - For every entry and screen, `howItReaches` says this screen, via which group, every screen, or nothing.
 *
 * The model (`schedule-targets-model.ts`) reads names and ids only. A name is a word and a number: the words differ in
 * their first letter or in case alone, one has an accent and one a hyphen, and the numbers include one with a leading
 * zero. Queries are words, parts of words and numbers, with stray spaces.
 *
 * Limits. Names are a word and a number, so the sources' order is all that is checked: how a space, a hyphen, an accent
 * or a digit sorts against a letter, and where a name that is the start of another goes, are not generated (the sources
 * do not say). Nor is a query without an accent for a name with one. The CMS's order comes from the runtime's locale
 * (`Intl.Collator(undefined)`); the law is checked under the locale `test` runs in.
 */
import { type Observation, differs, oracleProperty, pass } from '@tanstack/oracles';
import fc from 'fast-check';
import { howItReaches } from '../src/lib/schedule';
import { byName, findTargets, groupReach, namesOf, type ScreenSort, sortScreens } from '../src/lib/targets';
import { found, type Group, namesFor, reachedHow, reachWords, type Screen, sorted } from './schedule-targets-model';

// `test` runs this file with no ORACLE_SEED, and the framework then draws a fresh seed for its random campaign. The
// CMS's `test` must give the same answer every run, so pin it here unless a replay or a nightly run names one.
process.env.ORACLE_SEED ??= '20261204';

/** Names: a word, a space and a number. The words differ in their first letter, or in case alone. */
const WORDS = ['Screen', 'screen', 'Lobby', 'Café', 'Drive-thru', 'North'];
const NUMBERS = ['1', '2', '02', '10'];
/** Query words: words, parts of words, numbers, and the words for every screen. */
const QUERY = ['screen', 'LOBBY', 'café', 'drive', 'thru', 'nor', '2', '10', '0', 'every', 'all'];
const KINDS = ['online', 'updating', 'asleep', 'unreachable', 'needs_you'] as const;
const SORTS: ScreenSort[] = ['name', '-name', 'status', '-status', 'heard', '-heard'];
const SEEN = [null, 100, 200, 300];

const name = fc.tuple(fc.integer({ min: 0, max: WORDS.length - 1 }), fc.integer({ min: 0, max: NUMBERS.length - 1 }));
const historyArb = fc.record({
  screens: fc.array(fc.record({ name, kind: fc.integer({ min: 0, max: KINDS.length - 1 }), seen: fc.integer({ min: 0, max: SEEN.length - 1 }) }), {
    maxLength: 6,
  }),
  /** Each group's screens by index, 6 meaning an id no screen has. */
  groups: fc.array(fc.record({ name, members: fc.subarray([0, 1, 2, 3, 4, 5, 6]), smart: fc.boolean() }), { maxLength: 3 }),
  query: fc.array(fc.integer({ min: 0, max: QUERY.length + 1 }), { maxLength: 3 }),
  sort: fc.integer({ min: 0, max: SORTS.length - 1 }),
  sentNow: fc.boolean(),
  /** An entry: every screen, a group by index, the screen by index; and the screen it is asked about. */
  entry: fc.record({ target: fc.integer({ min: 0, max: 2 }), index: fc.integer({ min: 0, max: 6 }), screen: fc.integer({ min: 0, max: 6 }) }),
});
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;

interface Plan {
  screens: Screen[];
  groups: Group[];
  query: string;
  sort: ScreenSort;
  sentNow: boolean;
  entry: { target: 'org' | 'group' | 'screen'; groupId: string | null; screenId: string | null };
  asked: string;
}

const wordsOf = ([w, n]: readonly [number, number]) => `${WORDS[w] ?? 'Screen'} ${NUMBERS[n] ?? '1'}`;
const idOf = (i: number) => `scr_${i}`;

function resolve(h: History): Plan {
  const target = (['org', 'group', 'screen'] as const)[h.entry.target] ?? 'org';
  return {
    screens: h.screens.map((s, i) => ({ id: idOf(i), name: wordsOf(s.name), lastSeenAt: SEEN[s.seen] ?? null, kind: KINDS[s.kind] ?? 'online' })),
    groups: h.groups.map((g, i) => ({ id: `grp_${i}`, name: wordsOf(g.name), screenIds: g.members.map(idOf), smart: g.smart })),
    // Words past the set are spaces: a query with a leading, doubled or trailing space.
    query: h.query.map((i) => QUERY[i] ?? ' ').join(' '),
    sort: SORTS[h.sort] ?? 'name',
    sentNow: h.sentNow,
    entry: { target, groupId: target === 'group' ? `grp_${h.entry.index}` : null, screenId: target === 'screen' ? idOf(h.entry.index) : null },
    asked: idOf(h.entry.screen),
  };
}

const asCms = (p: Plan) => ({
  screens: p.screens.map((s) => ({ id: s.id, name: s.name, lastSeenAt: s.lastSeenAt, state: { kind: s.kind } })),
  groups: p.groups.map((g) => ({ id: g.id, name: g.name, screenIds: [...g.screenIds], selector: g.smart ? { all: [] } : null })),
});

function driver(plan: Plan, observe: (checkpoint: string, value: unknown) => void) {
  const { screens, groups } = asCms(plan);
  const step = (checkpoint: string, run: () => unknown) => {
    try {
      observe(checkpoint, run());
    } catch (error) {
      observe(checkpoint, { threw: String(error) });
    }
  };
  step('find', () => {
    const f = findTargets(plan.query, screens, groups);
    return { org: f.org, groups: f.groups.map((g) => g.id), screens: f.screens.map((s) => s.id) };
  });
  step('sort', () => sortScreens(screens, plan.sort).map((s) => s.id));
  step('byName', () => screens.toSorted(byName).map((s) => s.id));
  step('reach', () => groups.map((g) => groupReach(g, screens, plan.sentNow)));
  step('names', () => namesOf(plan.groups[0]?.screenIds ?? [], screens));
  step('how', () => howItReaches(plan.entry, plan.asked, groups) ?? null);
}

const model = (plan: Plan) => ({
  find: found(plan.query, plan.screens, plan.groups),
  sort: sorted(plan.screens, plan.sort),
  byName: sorted(plan.screens, 'name'),
  reach: plan.groups.map((g) => reachWords(g, plan.screens, plan.sentNow)),
  names: namesFor(plan.groups[0]?.screenIds ?? [], plan.screens),
  how: reachedHow(plan.entry, plan.asked, plan.groups) ?? null,
});
type Expected = ReturnType<typeof model>;

const seen = (trace: readonly Observation[], checkpoint: string) => trace.find((o) => o.checkpoint === checkpoint)?.value;
const at = (checkpoint: keyof Expected, law: string) => (_plan: Plan, trace: readonly Observation[], expected: Expected) =>
  differs(checkpoint, law, seen(trace, checkpoint), expected[checkpoint]) ?? pass;

/** Swaps the first two items of a checkpoint's list: a wrong order. */
const swapped =
  (checkpoint: string, pick: (v: unknown) => unknown[] | undefined, put: (v: unknown, list: unknown[]) => unknown) => (trace: readonly Observation[]) => {
    const o = trace.find((x) => x.checkpoint === checkpoint);
    const list = o && pick(o.value);
    if (!o || !list || list.length < 2 || list[0] === list[1]) return undefined;
    const wrong = [list[1], list[0], ...list.slice(2)];
    return trace.map((x) => (x === o ? { ...x, value: put(o.value, wrong) } : x));
  };
const asList = (v: unknown) => (Array.isArray(v) ? v : undefined);

const STATES = [
  'names alike',
  'a number by value',
  'a query by a group',
  'every screen found',
  'an unknown id',
  'more than three',
  'never heard',
  'via a group',
] as const;
type State = (typeof STATES)[number];

function reached(plan: Plan): State[] {
  const out = new Set<State>();
  const folded = plan.screens.map((s) => s.name.toLowerCase().replace(/\d+/g, (d) => String(Number(d))));
  if (new Set(folded).size < folded.length) out.add('names alike');
  const word = (s: Screen) => s.name.split(' ')[0]?.toLowerCase();
  if (plan.screens.some((a) => a.name.endsWith(' 10') && plan.screens.some((b) => word(a) === word(b) && /\b0?2$/.test(b.name)))) out.add('a number by value');
  if (plan.entry.target === 'group' && reachedHow(plan.entry, plan.asked, plan.groups) !== undefined) out.add('via a group');
  const f = found(plan.query, plan.screens, plan.groups);
  if (f.screens.some((id) => !found(plan.query, plan.screens, []).screens.includes(id))) out.add('a query by a group');
  if (f.org && plan.query.trim() !== '') out.add('every screen found');
  if (plan.groups[0]?.screenIds.some((id) => !plan.screens.some((s) => s.id === id))) out.add('an unknown id');
  if (plan.groups.some((g) => plan.screens.filter((s) => g.screenIds.includes(s.id)).length > 3)) out.add('more than three');
  if (plan.screens.some((s) => s.lastSeenAt === null) && plan.screens.some((s) => s.lastSeenAt !== null)) out.add('never heard');
  return [...out];
}

const base = (h: History) => ({ name: h.screens[0]?.name ?? [0, 0], kind: 0, seen: 1 });
/** A name: word `w` and number `n`, by index. */
const nm = (w: number, n: number): [number, number] => [w, n];
const constructed = {
  // "Screen 02" and "screen 2".
  'names alike': (h: History): History => ({ ...h, screens: [{ ...base(h), name: nm(0, 2) }, { ...base(h), name: nm(1, 1) }, ...h.screens.slice(2)] }),
  // "Screen 10", "screen 2", "Screen 1".
  'a number by value': (h: History): History => ({
    ...h,
    screens: [{ ...base(h), name: nm(0, 3) }, { ...base(h), name: nm(1, 1) }, { ...base(h), name: nm(0, 0) }, ...h.screens.slice(3)],
  }),
  // "Lobby …" in the group "North …", found by "nor".
  'a query by a group': (h: History): History => ({
    ...h,
    screens: [{ ...base(h), name: nm(2, 0) }, ...h.screens.slice(1)],
    groups: [{ name: nm(5, 0), members: [0], smart: h.sentNow }],
    query: [5],
  }),
  'every screen found': (h: History): History => ({ ...h, query: [h.sort % 2 ? 9 : 10] }),
  'an unknown id': (h: History): History => ({
    ...h,
    screens: [base(h), ...h.screens.slice(1)],
    groups: [{ name: nm(5, 0), members: [0, 6], smart: false }, ...h.groups.slice(1)],
  }),
  'more than three': (h: History): History => ({
    ...h,
    screens: [0, 1, 2, 3, 4].map((i) => ({ ...base(h), name: nm(i % 2 ? 2 : 5, i % 4) })),
    groups: [{ name: nm(5, 0), members: [0, 1, 2, 3, 4], smart: h.sentNow }],
  }),
  'never heard': (h: History): History => ({
    ...h,
    screens: [{ ...base(h), seen: 0 }, { ...base(h), name: nm(2, 0), seen: 3 }, ...h.screens.slice(2)],
    sort: 4 + (h.sort % 2),
  }),
  'via a group': (h: History): History => ({
    ...h,
    groups: [{ name: nm(5, 0), members: [0, 1], smart: h.sentNow }, ...h.groups.slice(1)],
    entry: { target: 1, index: 0, screen: h.entry.screen % 2 },
  }),
} satisfies Record<State, (h: History) => History>;

const campaign = { runs: 100, fixedSeeds: [20261203] };
const histories = (required: readonly State[]) => ({
  arbitrary: historyArb,
  ...campaign,
  states: required,
  measured: STATES.filter((s) => !required.includes(s)),
  constructed: required.map((s) => ({ name: s, enters: [s], build: constructed[s] })),
});
const LIMITS = "Names from a set of English words, one accent, a hyphen and numbers with a leading zero; the runtime's locale as `test` runs it.";
const shared = { resolve, model, reached, driver };

oracleProperty({
  id: 'targets.find',
  law: {
    statement:
      'For every query, screens and groups, the target picker finds every screen exactly when each word of the query, in any case, is in "Every screen" or "all"; the groups whose name holds each word; and the screens whose name or groups\' names hold each word (each word in one of them); groups and screens each in name order.',
    authority: 'src/lib/targets.ts, its header (#180), findTargets, matchesQuery and screenKeywords',
    limits: LIMITS,
  },
  owns: ['src/lib/targets.ts#findTargets'],
  histories: histories(['a query by a group', 'every screen found']),
  ...shared,
  check: at('find', 'find'),
  calibrations: [
    {
      name: 'misses the screen found by its group',
      law: 'find',
      history: { constructed: 'a query by a group' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'find' && typeof o.value === 'object' && o.value !== null ? { ...o, value: { ...o.value, screens: [] } } : o)),
    },
  ],
});

oracleProperty({
  id: 'targets.name-order',
  law: {
    statement:
      'For every list of screens, name order is as people read it: letters in alphabetical order with case aside, a run of digits by its value ("Screen 2" before "Screen 10"); of names that read alike, "Screen 02" and "screen 2" say, the lower id first.',
    authority: 'src/lib/targets.ts, byName ("by name as people read it, then by id, so a tie reads the same every time"); test/targets.test.ts, byName',
    limits: LIMITS,
  },
  owns: ['src/lib/targets.ts#byName'],
  histories: histories(['names alike', 'a number by value']),
  ...shared,
  check: at('byName', 'name order'),
  calibrations: [
    {
      name: 'names alike in the wrong order',
      law: 'name order',
      history: { constructed: 'names alike' },
      corrupt: swapped('byName', asList, (_v, list) => list),
    },
  ],
});

oracleProperty({
  id: 'targets.sort',
  law: {
    statement:
      "For every list of screens and every sort of the Screens table, the screens are in the order of the sort's column (status: needs you, unreachable, updating, online, asleep; heard: the most recent first, one never heard from last; name: none), then in name order; the sort with '-' before its column is the exact reverse of the one without.",
    authority: 'src/lib/targets.ts, SORTS and sortScreens; src/lib/screen-status.ts, URGENCY',
    limits: LIMITS,
  },
  owns: ['src/lib/targets.ts#sortScreens'],
  histories: histories(['never heard', 'names alike']),
  ...shared,
  check: at('sort', 'sort'),
  calibrations: [
    { name: 'never heard from first', law: 'sort', history: { constructed: 'never heard' }, corrupt: swapped('sort', asList, (_v, list) => list) },
  ],
});

oracleProperty({
  id: 'targets.group-reach',
  law: {
    statement:
      'For every group and list of screens, its reach in words names its listed screens (ids no screen has left out): none gives "No screens in it yet", or "Its rule matches no screen now" for a smart group; otherwise "<n> screen(s)" for a listed group, "Its rule matches <n> screen(s) now" for a smart one, and "Reaches this screen now" or "Reaches these <n> screens now" for a smart one sent a takeover now, then ": " and the first three names in name order, and " and <n - 3> more" past three.',
    authority: 'src/lib/targets.ts, groupReach (#186); test/targets.test.ts, groupReach',
    limits: LIMITS,
  },
  owns: ['src/lib/targets.ts#groupReach'],
  histories: histories(['more than three', 'an unknown id']),
  ...shared,
  check: at('reach', 'group reach'),
  calibrations: [
    {
      name: 'counts an id no screen has',
      law: 'group reach',
      history: { constructed: 'more than three' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'reach' && Array.isArray(o.value) ? { ...o, value: o.value.map((t) => String(t).replace('5', '6')) } : o)),
    },
  ],
});

oracleProperty({
  id: 'targets.names-of',
  law: {
    statement: 'For every list of ids, namesOf gives the names of the screens with those ids in name order, an id no screen has named by itself.',
    authority: 'src/lib/targets.ts, namesOf; test/targets.test.ts, namesOf',
    limits: LIMITS,
  },
  owns: ['src/lib/targets.ts#namesOf'],
  histories: histories(['an unknown id', 'names alike']),
  ...shared,
  check: at('names', 'names of'),
  calibrations: [
    {
      name: 'leaves out the unknown id',
      law: 'names of',
      history: { constructed: 'an unknown id' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'names' ? { ...o, value: [] } : o)),
    },
  ],
});

oracleProperty({
  id: 'schedule.how-it-reaches',
  law: {
    statement:
      'For every entry, screen and list of groups, howItReaches says "This screen" for an entry aimed at that screen, "Via group <name>" for one aimed at a group the screen is in, "Every screen" for one aimed at every screen, and nothing for any other.',
    authority: '#181 (Scheduled here: "each with how it gets there (this screen, via group X, or every screen)"); src/lib/schedule.ts, howItReaches',
    limits: LIMITS,
  },
  owns: ['src/lib/schedule.ts#howItReaches'],
  histories: histories(['via a group']),
  ...shared,
  check: at('how', 'how it reaches'),
  calibrations: [
    {
      name: 'says it is aimed at the screen itself',
      law: 'how it reaches',
      history: { constructed: 'via a group' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'how' ? { ...o, value: 'This screen' } : o)),
    },
  ],
});
