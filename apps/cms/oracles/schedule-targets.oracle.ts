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
 * lower id comes first, on every read, and in every locale: `i 2` and `I 2` read alike too, though Turkish sorts them apart.
 *
 * Two parts decide the answers. The match: every word of a query, case and accents aside, inside one of a thing's texts. The name
 * order: case and accents aside, digit runs by value, then id; the sorts order by their column first.
 *
 * The laws, from #180, #186, #181 and the CMS README's Decided rules (One name order, Search). Where a law's detail has no
 * source but the code, its authority says "new law, owner approves":
 *
 * - For every query, the picker finds every screen exactly when each word is in "Every screen" or "all", the groups
 *   whose name holds each word, and the screens whose name or groups' names hold each word, case and accents aside,
 *   each list in name order.
 * - For every list of screens and sort, the order is the sort's column (status by urgency, heard most recent first and
 *   never heard last), then name order; the `-` sort is the exact reverse.
 * - For every group, its reach in words counts the listed screens in it, names the first three by name, and leads with
 *   the words for a listed group, a smart one, or a smart one sent a takeover now.
 * - For every list of ids, `namesOf` names them in name order, an id no screen has by itself.
 * - For every entry and screen, `howItReaches` says this screen, via which group, every screen, or nothing.
 *
 * The model (`schedule-targets-model.ts`, the one model of names the oracles share) reads names and ids only. A name is
 * a word, a separator and a number: the words differ in their first letter, in case alone (`i` and `I` among them) or
 * in an accent alone (`Café` and `cafe`), and hold a hyphen, an apostrophe, a full stop and a space; the separator is a
 * space, `-`, `.` or nothing; the numbers include one with a leading zero. Queries are words, parts of words and
 * numbers, with and without the accent, with stray spaces.
 *
 * Limits. Names are ASCII and accented Latin letters, digits, spaces, `-`, `'` and `.`. The order is one English order
 * whatever the process's locale; the oracle config is run under `LANG=C` and `LANG=tr_TR.UTF-8` to check it.
 */
import { type Observation, oracleProperty } from '@tanstack/oracles';
import fc from 'fast-check';
import { howItReaches } from '../src/lib/schedule';
import { byName, findTargets, groupReach, namesOf, type ScreenSort, sortScreens } from '../src/lib/targets';
import { histories as declare, stepper, whole } from './checkpoints';
import { found, type Group, nameOrder, namesFor, reachedHow, reachWords, type Screen, sorted } from './schedule-targets-model';

/**
 * Names: a word, a separator and a number. The words differ in their first letter, in case alone, or in an accent
 * alone, and hold `-`, `'`, `.` and spaces; the separator is a space, `-`, `.` or nothing, so a mark meets a digit.
 */
const WORDS = ['Screen', 'screen', 'Lobby', 'Café', 'Drive-thru', 'North', 'i', 'I', 'cafe', "O'Brien", 'St. Ann', 'Front desk', 'Zoë'];
const SEPARATORS = [' ', '-', '', '.'];
const NUMBERS = ['1', '2', '02', '10'];
/** Query words: words, parts of words, numbers, a word without its accent, and the words for every screen. */
const QUERY = ['screen', 'LOBBY', 'café', 'cafe', 'drive', 'thru', 'nor', '2', '10', '0', 'every', 'all', "o'brien", 'st.', 'desk-', 'zoe', 'CAFÉ'];
const KINDS = ['online', 'updating', 'asleep', 'unreachable', 'needs_you'] as const;
const SORTS: ScreenSort[] = ['name', '-name', 'status', '-status', 'heard', '-heard'];
const SEEN = [null, 100, 200, 300];

const name = fc.tuple(
  fc.integer({ min: 0, max: WORDS.length - 1 }),
  fc.integer({ min: 0, max: NUMBERS.length - 1 }),
  fc.integer({ min: 0, max: SEPARATORS.length - 1 }),
);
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

const wordsOf = ([w, n, sep]: readonly [number, number, number]) => `${WORDS[w] ?? 'Screen'}${SEPARATORS[sep] ?? ' '}${NUMBERS[n] ?? '1'}`;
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
  const step = stepper(observe);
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
const at = (checkpoint: keyof Expected, law: string) => whole<Expected>(checkpoint, law);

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
  'i and I',
  'alike but an accent',
  'found without its accent',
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
  if (plan.screens.some((a, i) => plan.screens.some((b, j) => i < j && nameOrder(a.name, b.name) === 0))) out.add('names alike');
  const lower = plan.screens.filter((s) => s.name.startsWith('i ')).map((s) => s.name.slice(2));
  if (plan.screens.some((s) => s.name.startsWith('I ') && lower.includes(s.name.slice(2)))) out.add('i and I');
  const plainCafe = plan.screens.filter((s) => s.name.startsWith('cafe')).map((s) => s.name.slice(4));
  if (plan.screens.some((s) => s.name.startsWith('Café') && plainCafe.includes(s.name.slice(4)))) out.add('alike but an accent');
  if (/\bcafe\b/.test(plan.query) && found(plan.query, plan.screens, plan.groups).screens.length > 0) out.add('found without its accent');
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

const base = (h: History) => ({ name: h.screens[0]?.name ?? nm(0, 0), kind: 0, seen: 1 });
/** A name: word `w`, a space and number `n`, by index. */
function nm(w: number, n: number): [number, number, number] {
  return [w, n, 0];
}
const constructed = {
  // "Screen 02" and "screen 2".
  'names alike': (h: History): History => ({ ...h, screens: [{ ...base(h), name: nm(0, 2) }, { ...base(h), name: nm(1, 1) }, ...h.screens.slice(2)] }),
  // "i 2" then "I 2": alike in English, so by id; Turkish puts "I 2" (dotless) first.
  'i and I': (h: History): History => ({ ...h, screens: [{ ...base(h), name: nm(6, 1) }, { ...base(h), name: nm(7, 1) }, ...h.screens.slice(2)] }),
  // "Café 1" then "cafe 1": alike, so by id; an order that weighs accents puts "cafe 1" first.
  'alike but an accent': (h: History): History => ({ ...h, screens: [{ ...base(h), name: nm(3, 0) }, { ...base(h), name: nm(8, 0) }, ...h.screens.slice(2)] }),
  // "Café 1", found by "cafe".
  'found without its accent': (h: History): History => ({ ...h, screens: [{ ...base(h), name: nm(3, 0) }, ...h.screens.slice(1)], query: [3] }),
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
    query: [6],
  }),
  'every screen found': (h: History): History => ({ ...h, query: [h.sort % 2 ? 10 : 11] }),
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

const histories = declare(historyArb, STATES, constructed);
const LIMITS =
  "Names from a set of English words with accents, `-`, `'`, `.` and spaces, a separator and numbers with a leading zero; no other characters.";
const RULES = 'apps/cms/README.md, Decided rules (One name order; Search; owner, 2026-12-03, #807)';
const shared = { resolve, model, reached, driver };

oracleProperty({
  id: 'targets.find',
  law: {
    statement:
      'For every query, screens and groups, the target picker finds every screen exactly when each word of the query is in "Every screen" or "all"; the groups whose name holds each word; and the screens whose name or groups\' names hold each word (each word in one of them); case and accents aside; groups and screens each in name order.',
    authority: `#180 ("Search covers names and group names"; "Typing 0157 lists the 0157 screens"; sort by name in every picker); ${RULES}; new law, owner approves: every word of a query must match, and "every" or "all" finds Every screen`,
    limits: LIMITS,
  },
  owns: ['src/lib/targets.ts#findTargets'],
  histories: histories(['a query by a group', 'every screen found', 'found without its accent']),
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
      'For every list of screens, in every locale, name order is one English order as people read it: letters in alphabetical order with case aside, a run of digits by its value ("Screen 2" before "Screen 10"); of names that read alike, "Screen 02" and "screen 2" or "i 2" and "I 2" say, the lower id first.',
    authority: `${RULES}; #180 ("Sort screens by name everywhere")`,
    limits: LIMITS,
  },
  owns: ['src/lib/targets.ts#byName'],
  histories: histories(['names alike', 'a number by value', 'i and I', 'alike but an accent']),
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
    authority: `#180 ("sortable columns: name, status, last heard"); ${RULES} for name order; new law, owner approves: the status order (most urgent first, asleep last, as the Screens page's rollup ranks them), heard most recent first and never heard last, ties by name, and '-' reversing the whole order`,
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
    authority: `#180 ("Picking a group shows 'N screens: 0142 Drive-thru L, …'"); #186 (a smart group's screens are those its rule matches; "Reaches these 6 screens now"); ${RULES} for name order; new law, owner approves: three names then " and <n> more", ids no screen has left out, and the words for an empty group and for a smart one not sent now`,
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
    authority: `${RULES} for name order; new law, owner approves: namesOf, and an id no screen has named by itself`,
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
