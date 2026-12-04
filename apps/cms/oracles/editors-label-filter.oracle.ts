/**
 * This oracle owns the Screens page's label filter (#185): which screens the chips select, the chips the URL keeps,
 * a tick in the Filter menu, the sections of "Group by", and the search. It is checked on what `matchesTerms`,
 * `termsOf(termsParam(…))`, `tickTerm`, `sectionsBy`, `searchFinds` and `typedTerm` return. It owns
 * `src/lib/label-filter.ts`.
 *
 * ```ts
 * matchesTerms(screen, [{ key: 'region', values: ['north', 'south'] }])  // → true when its region is North, north or SOUTH
 * termsOf(termsParam(chips))                                             // → the same chips: a URL shared or reloaded selects the same screens
 * tickTerm(chips, 'region', 'NORTH', true)                               // → region's chip holds NORTH in place of North; a new key's chip goes last
 * sectionsBy(screens, 'store')                                           // → one section per store value, "no store" last, each in the page's order
 * searchFinds(screen, ' NORTH ', groups)                                 // → its name, a label value or a group's name holds "north"
 * ```
 *
 * A chip's value `a,b;c%` must come back from the URL as one value: the URL writes chips as `key:value,value` with `;`
 * between them, so a comma, a semicolon or a percent sign in a value is escaped, and read back unescaped.
 *
 * Two parts decide a selection. The facts: a screen's labels and its system labels (orientation, kind, timezone,
 * locale). The fold: two values are the same when they are, trimmed and lowercased.
 *
 * The laws, from #185 (the filter row, "the URL keeps the filter", "Group by any label key… with a 'no store'
 * section", the search "matching names, label values and group names", "a typed `key=value` becomes a chip"), the
 * comments in src/lib/label-filter.ts (a chip is a selector, one value `eq`, several `in`), the selector module's
 * comment in packages/compiler/src/selector.ts ("Values compare case-insensitively and trimmed. A key a screen lacks
 * equals nothing"), packages/tools/README.md ("Labels": the key grammar, the refused keys, and `list_label_keys`
 * showing a value as most screens spell it), and the owner's decisions in apps/cms/README.md, "Decided rules" (one
 * name order; a typed `key=value` is a chip only for a key a label may have). The tick law's only source is
 * `tickTerm`'s comment (UX audit B4, review of #601): a new law, for the owner to approve.
 *
 * - For every set of screens and chips, a screen is selected exactly when, for every chip, one of its facts has the
 *   chip's key and folds to one of the chip's values.
 * - For every set of chips, reading back the URL they are written to gives the same chips.
 * - For every set of chips and every tick, the chip on the key holds the ticked value once, under the spelling just
 *   ticked, and loses it when unticked; a chip left with no value goes, one for a new key goes last, and every other
 *   chip keeps its place.
 * - For every set of screens and key, the sections hold every screen once: one section per folded value of the key,
 *   named as most of its screens spell it (ties to the first in code-unit order), in name order of the folded values,
 *   and a last section of the screens without the key, a key on every object's prototype included, each section
 *   keeping the screens' order.
 * - For every search, a screen is found when the search, trimmed, is part of its name, a label value or one of its
 *   groups' names, case and accents aside; an empty search finds every screen. A search `key = value` whose key, lowercased, a label may
 *   have is the chip `key: value`, which replaces the chip on its key and goes last; with any other key it is a plain
 *   search.
 *
 * The model computes each answer from the screens, chips and search alone. Screens, keys and values come from small
 * pools so that chips meet screens often, with values that differ only in case or spaces, and that hold the URL's
 * separators.
 *
 * Limits. The search does not reach a screen's playing spot (the screens play nothing). Chips hold values trimmed and
 * non-empty, as the page makes them.
 */
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import fc from 'fast-check';
import { matchesTerms, searchFinds, sectionsBy, termsOf, termsParam, tickTerm, typedTerm, withTerm } from '../src/lib/label-filter';
import { fold, notALabelKey, screenView } from './editors-labels-model';
import { checkAt, replaced, seen } from './editors-shell-model';
import { nameOrder, plain } from './schedule-targets-model';

/** Label keys, `constructor` among them: a key every object's prototype has, which no screen has unless labelled so. */
const KEYS = ['region', 'store', 'type', 'constructor'];
/**
 * Values that fold together (`north`, `North`, ` NORTH`), the URL's separators, letters whose lowercase is not one
 * letter, and values a selector tells apart that name order does not (`cafe`, `café`) or reads by number.
 */
const VALUES = [
  'north',
  'North',
  'NORTH',
  'south',
  '0142',
  'a,b;c%',
  '50%2C',
  'x:y',
  'İ',
  String.fromCodePoint(0x212a),
  'k',
  'Store 10',
  'store 9',
  'café',
  'cafe',
  "O'Brien-2",
  'St. Ann',
];
const SEARCHES = [
  '',
  'north',
  ' NORTH ',
  'till',
  'Till 1',
  'front',
  'x',
  'region=north',
  ' Region = North ',
  '=x',
  'a=',
  'bad key=x',
  'x==y',
  'k',
  'cafe',
  'CAFÉ',
  "o'brien",
  'st. a',
];
/** Keys typed before `=`: ones a label may have, refused words, a system key, and short generated ones, some not keys at all. */
const TYPED_KEYS = fc.oneof(
  fc.constantFrom('region', 'Store', 'name', 'id', 'status', 'screen_id', 'Screen_ID', 'sf.x', 'orientation', 'constructor'),
  fc.string({ unit: fc.constantFrom(...'aR0._- '), minLength: 1, maxLength: 4 }),
);

const screenArb = fc.record({
  name: fc.constantFrom('Lobby north', 'Till 2', 'Till 10', 'Kiosk', 'Front door', 'Café 2', "O'Brien-2", 'St. Ann'),
  labels: fc.array(fc.tuple(fc.constantFrom(...KEYS), fc.constantFrom(...VALUES)), { maxLength: 3 }),
  orientation: fc.constantFrom('landscape', 'portrait', 'Portrait'),
  inFront: fc.boolean(),
});
const chipArb = fc.record({
  key: fc.constantFrom(...KEYS, 'orientation'),
  values: fc.array(fc.constantFrom(...VALUES, 'landscape'), { minLength: 1, maxLength: 3 }),
});
const historyArb = fc.record({
  screens: fc.array(screenArb, { maxLength: 6 }),
  chips: fc.uniqueArray(chipArb, { selector: (c) => c.key, maxLength: 3 }),
  tick: fc.record({ key: fc.constantFrom(...KEYS, 'orientation'), value: fc.constantFrom(...VALUES), ticked: fc.boolean() }),
  groupBy: fc.constantFrom(...KEYS, 'orientation', 'toString', '__proto__'),
  search: fc.constantFrom(...SEARCHES),
  /** A key typed before the search, as `key = search`; null for the search alone. */
  typedKey: fc.option(TYPED_KEYS),
});
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;
type Screen = History['screens'][number];
type Chip = { key: string; values: string[] };

const GROUP = 'Front of house';
/** A screen's facts by key: its system labels, then its labels (a later pair for one key stands). A key it lacks has none. */
const factsOf = (s: Screen) => new Map([['orientation', s.orientation], ['kind', 'device'], ['timezone', 'UTC'], ...s.labels]);
/** What the search box holds: the search, or a key typed before it. */
const searchOf = (h: History) => (h.typedKey === null ? h.search : `${h.typedKey} = ${h.search}`);
const viewOf = (s: Screen, i: number) =>
  screenView({
    id: `scr_${i}`,
    name: s.name,
    labels: Object.fromEntries(s.labels),
    systemLabels: { orientation: s.orientation, kind: 'device', timezone: 'UTC' },
  });

/** The screens a chip set selects, by position. */
const selected = (h: History) =>
  h.screens.flatMap((s, i) =>
    h.chips.every((c) => {
      const v = factsOf(s).get(c.key);
      return v !== undefined && c.values.some((w) => fold(w) === fold(v));
    })
      ? [i]
      : [],
  );

/** The chips after the tick, by the Filter menu's rule. */
function ticked(chips: readonly Chip[], { key, value, ticked: on }: History['tick']): Chip[] {
  const at = chips.findIndex((c) => c.key === key);
  const kept = (chips[at]?.values ?? []).filter((v) => fold(v) !== fold(value));
  const values = on ? [...kept, value] : kept;
  if (at < 0) return values.length ? [...chips, { key, values }] : [...chips];
  return values.length ? chips.map((c, i) => (i === at ? { key, values } : c)) : chips.filter((_, i) => i !== at);
}

/** The sections by a key: each folded value's screens and the spelling most of them have, the screens without it last. */
function sections(h: History) {
  const by = new Map<string, { screens: number[]; spellings: string[] }>();
  const none: number[] = [];
  h.screens.forEach((s, i) => {
    const v = factsOf(s).get(h.groupBy);
    if (v === undefined) return void none.push(i);
    const section = by.get(fold(v)) ?? { screens: [], spellings: [] };
    by.set(fold(v), { screens: [...section.screens, i], spellings: [...section.spellings, v] });
  });
  const named = [...by.values()].map(({ screens, spellings }) => {
    const count = (v: string) => spellings.filter((w) => w === v).length;
    const value = spellings.reduce((best, v) => (count(v) > count(best) || (count(v) === count(best) && v < best) ? v : best));
    return { value, screens };
  });
  // In name order of their folded values (apps/cms/README.md, "Decided rules"); the screens without the key last.
  return [...named.toSorted((a, b) => nameOrder(fold(a.value), fold(b.value))), ...(none.length ? [{ value: null, screens: none }] : [])];
}

/** The screens a search finds, by position: in its name, a label value or its group's name. */
const found = (h: History) =>
  h.screens.flatMap((s, i) => {
    const needle = plain(searchOf(h).trim());
    const hay = [s.name, ...Object.values(Object.fromEntries(s.labels)), ...(s.inFront ? [GROUP] : [])];
    return !needle || hay.some((t) => plain(t).includes(needle)) ? [i] : [];
  });

/**
 * The chip a typed `key = value` is: a key, lowercased, that a label may have (system keys included, as chips take
 * them), and a value; any other search is a plain search (apps/cms/README.md, "Decided rules").
 */
function typed(search: string): Chip | undefined {
  const at = search.indexOf('=');
  const key = search.slice(0, at).trim().toLowerCase();
  const value = search.slice(at + 1).trim();
  return at >= 0 && !notALabelKey(key) && value ? { key, values: [value] } : undefined;
}

/** The chips once a typed `key = value` is made one: any chip on its key goes, as a key has one value per screen, and it goes last. */
function withTyped(h: History): Chip[] {
  const chip = typed(searchOf(h));
  return chip ? [...h.chips.filter((c) => c.key !== chip.key), chip] : h.chips;
}

const model = (h: History) => ({
  selected: selected(h),
  url: h.chips,
  tick: ticked(h.chips, h.tick),
  sections: sections(h),
  found: found(h),
  typed: typed(searchOf(h)),
  withTyped: withTyped(h),
});
type Owed = ReturnType<typeof model>;

function driver(h: History, observe: (checkpoint: string, value: unknown) => void) {
  try {
    const views = h.screens.map(viewOf);
    observe(
      'selected',
      views.flatMap((s, i) => (matchesTerms(s, h.chips) ? [i] : [])),
    );
    observe('url', termsOf(termsParam(h.chips)));
    observe('tick', tickTerm(h.chips, h.tick.key, h.tick.value, h.tick.ticked));
    const indexed = views.map((s, i) => ({ ...s, i }));
    observe(
      'sections',
      sectionsBy(indexed, h.groupBy).map((s) => ({ value: s.value, screens: s.screens.map((x) => x.i) })),
    );
    observe(
      'found',
      views.flatMap((s, i) => (searchFinds(s, searchOf(h), h.screens[i]?.inFront ? [GROUP] : []) ? [i] : [])),
    );
    const chip = typedTerm(searchOf(h));
    observe('typed', chip);
    observe('withTyped', chip ? withTerm(h.chips, chip) : h.chips);
  } catch (error) {
    observe('threw', String(error));
  }
}

function reached(h: History): string[] {
  const sel = selected(h);
  const groupedBy = (s: Screen) => factsOf(s).get(h.groupBy);
  const states = [
    h.chips.length > 0 && sel.length > 0 && sel.length < h.screens.length && 'a chip selects some screens',
    h.chips.some((c) => c.values.some((v) => /[,;%]/.test(v))) && 'a separator in a chip value',
    h.chips.some((c) => c.key === h.tick.key && c.values.some((v) => fold(v) === fold(h.tick.value) && v !== h.tick.value)) && 'a tick respelling a value',
    h.screens.some((s) => groupedBy(s) === undefined) && h.screens.some((s) => groupedBy(s) !== undefined) && 'a section without the key',
    h.screens.some((s, i) =>
      h.screens.some((t, j) => j !== i && groupedBy(s) !== undefined && groupedBy(s) !== groupedBy(t) && fold(groupedBy(s) ?? '') === fold(groupedBy(t) ?? '')),
    ) && 'two spellings in a section',
    found(h).length > 0 && found(h).length < h.screens.length && 'a search finds some screens',
    ['toString', '__proto__', 'constructor'].includes(h.groupBy) && h.screens.some((s) => groupedBy(s) === undefined) && 'a prototype key grouped by',
    sections(h).filter((x) => x.value !== null && /\d/.test(x.value)).length > 1 && 'numbered sections',
    h.typedKey !== null && h.search.trim() !== '' && notALabelKey(h.typedKey.trim().toLowerCase()) && 'a typed key no label has',
  ];
  return states.filter((x) => typeof x === 'string');
}

const scr = (name: Screen['name'], labels: Screen['labels'], orientation: Screen['orientation'] = 'landscape', inFront = false): Screen => ({
  name,
  labels,
  orientation,
  inFront,
});
const constructed = [
  {
    name: 'a region chip over north and south screens',
    enters: ['a chip selects some screens'],
    build: (g: History): History => ({
      ...g,
      screens: [scr('Lobby north', [['region', 'North']]), scr('Kiosk', [['region', 'south']])],
      chips: [{ key: 'region', values: ['north'] }],
    }),
  },
  {
    name: 'a value with every separator',
    enters: ['a separator in a chip value'],
    build: (g: History): History => ({ ...g, chips: [{ key: 'store', values: ['a,b;c%', '50%2C'] }] }),
  },
  {
    name: 'North ticked as NORTH',
    enters: ['a tick respelling a value'],
    build: (g: History): History => ({
      ...g,
      chips: [{ key: 'region', values: ['North', 'south'] }],
      tick: { key: 'region', value: 'NORTH', ticked: g.tick.ticked },
    }),
  },
  {
    name: 'a store section, two spellings, and screens without a store',
    enters: ['a section without the key', 'two spellings in a section'],
    build: (g: History): History => ({
      ...g,
      groupBy: 'store',
      screens: [scr('Till 2', [['store', 'North']]), scr('Till 10', []), scr('Kiosk', [['store', 'north']]), scr('Lobby north', [['store', 'north']])],
    }),
  },
  {
    name: 'a search in names and a group',
    enters: ['a search finds some screens'],
    build: (g: History): History => ({
      ...g,
      search: 'front',
      typedKey: null,
      screens: [scr('Kiosk', [], 'landscape', true), scr('Till 2', []), scr('Front door', [])],
    }),
  },
  {
    name: 'grouped by a prototype key',
    enters: ['a prototype key grouped by'],
    build: (g: History): History => ({ ...g, groupBy: 'constructor', screens: [scr('Kiosk', [['constructor', 'north']]), scr('Till 2', [])] }),
  },
  {
    name: 'store 9 and Store 10',
    enters: ['numbered sections'],
    build: (g: History): History => ({ ...g, groupBy: 'store', screens: [scr('Till 2', [['store', 'Store 10']]), scr('Kiosk', [['store', 'store 9']])] }),
  },
  {
    name: 'a refused key typed',
    enters: ['a typed key no label has'],
    build: (g: History): History => ({ ...g, typedKey: 'Screen_ID', search: 'north' }),
  },
];

const histories = {
  arbitrary: historyArb,
  runs: 300,
  fixedSeeds: [20261203],
  states: [
    'a chip selects some screens',
    'a separator in a chip value',
    'a tick respelling a value',
    'a section without the key',
    'two spellings in a section',
    'a search finds some screens',
    'a prototype key grouped by',
    'numbered sections',
    'a typed key no label has',
  ],
  constructed,
};
const SOURCE =
  '#185 (the filter row, the URL keeps the filter, group by any label key with a "no <key>" section, the search, a typed key=value becomes a chip); src/lib/label-filter.ts comments (chips are a selector); packages/compiler/src/selector.ts module comment (values compare case-insensitively and trimmed; a key a screen lacks equals nothing); packages/tools/README.md "Labels" (the key grammar and refused keys; list_label_keys shows a value as most screens spell it); apps/cms/README.md "Decided rules" (one name order; search sets case and accents aside; a typed key=value is a chip only for a key a label may have)';
const LIMITS = 'Small pools of names, keys and values. No screen plays a spot. Chip values are trimmed and non-empty.';
const common = { histories, model, reached, driver };
oracleProperty({
  ...common,
  owns: ['src/lib/label-filter.ts'],
  id: 'label-filter.chips-select',
  law: {
    statement:
      'For every set of screens and chips, a screen is selected exactly when, for every chip, one of its facts has the chip’s key and folds to one of the chip’s values.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: checkAt<Owed>('selected', 'the chips select their screens'),
  calibrations: [
    {
      name: 'case-sensitive values',
      law: 'the chips select their screens',
      history: { constructed: 'a region chip over north and south screens' },
      corrupt: replaced('selected', []),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/label-filter.ts'],
  id: 'label-filter.url-keeps-chips',
  law: { statement: 'For every set of chips, reading back the URL they are written to gives the same chips.', authority: SOURCE, limits: LIMITS },
  check: checkAt<Owed>('url', 'the URL keeps the chips'),
  calibrations: [
    {
      name: 'a comma that splits a value',
      law: 'the URL keeps the chips',
      history: { constructed: 'a value with every separator' },
      corrupt: replaced('url', [{ key: 'store', values: ['a', 'b;c%', '50,'] }]),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/label-filter.ts'],
  id: 'label-filter.tick',
  law: {
    statement:
      'For every set of chips and every tick, the chip on the key holds the ticked value once, under the spelling just ticked, and loses it when unticked; a chip left with no value goes, one for a new key goes last, and every other chip keeps its place.',
    authority: `New law, owner approves: tickTerm's comment in src/lib/label-filter.ts (UX audit B4, review of #601) is its only source. ${SOURCE}`,
    limits: LIMITS,
  },
  check: checkAt<Owed>('tick', 'a tick changes its own chip'),
  calibrations: [
    {
      name: 'a respelled value ticked twice',
      law: 'a tick changes its own chip',
      history: { constructed: 'North ticked as NORTH' },
      corrupt: replaced('tick', [{ key: 'region', values: ['North', 'south', 'NORTH'] }]),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/label-filter.ts'],
  id: 'label-filter.sections',
  law: {
    statement:
      'For every set of screens and key, the sections hold every screen once: one section per folded value of the key, named as most of its screens spell it (ties to the first in code-unit order), in name order of the folded values (English, numbers by value), and a last section of the screens without the key, a key on every object’s prototype included, each section keeping the screens’ order.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: checkAt<Owed>('sections', 'group by sections the screens'),
  calibrations: [
    {
      name: 'a section per spelling',
      law: 'group by sections the screens',
      history: { constructed: 'a store section, two spellings, and screens without a store' },
      corrupt: replaced('sections', [
        { value: 'North', screens: [0] },
        { value: 'north', screens: [2, 3] },
        { value: null, screens: [1] },
      ]),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/label-filter.ts'],
  id: 'label-filter.search',
  law: {
    statement:
      'For every search, a screen is found when the search, trimmed, is part of its name, a label value or one of its groups’ names, case and accents aside; an empty search finds every screen. A search key = value whose key, lowercased, a label may have is the chip key: value, which replaces the chip on its key and goes last; with any other key it is a plain search.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: (_h, trace, o: Owed) =>
    differs('found', 'the search finds its screens', seen(trace, 'found'), o.found) ??
    differs('typed', 'the search finds its screens', seen(trace, 'typed'), o.typed) ??
    differs('withTyped', 'the search finds its screens', seen(trace, 'withTyped'), o.withTyped) ??
    pass,
  calibrations: [
    {
      name: 'group names not searched',
      law: 'the search finds its screens',
      history: { constructed: 'a search in names and a group' },
      corrupt: replaced('found', [2]),
    },
  ],
});
