/**
 * This oracle owns a screen's label editor and the bulk Labels dialog (#185): the rows the editor opens on, the change
 * a save sends, why a row cannot be saved, the selection's labels by key, and the typo guard. It is checked on what
 * `labelRows`, `labelChange`, `labelProblems`, `labelsReady`, `labelsAcross`, `acrossWords` and `lonelyValue` return.
 * It owns `src/lib/labels.ts`.
 *
 * ```ts
 * labelChange(saved, rows)                       // → { set, remove } that turn saved into what the rows hold; null when they already are
 * labelProblems(rows)                            // → per row: no key, no value, or a key an earlier row has; nothing for an empty row
 * acrossWords(labelsAcross(selection)[0])        // → "north (6), south (2), none (4)"
 * lonelyValue(keys, { key: 'region', value: 'nrth' }, own)  // → "nrth: no other screen has this value"
 * ```
 *
 * Editing `Region` to ` north ` on a screen whose saved label is `region: north` must save nothing: a key is
 * lowercased and a value trimmed, so the rows hold what is saved.
 *
 * Two parts decide a save. What the rows hold: each row's key trimmed and lowercased and its value trimmed, a row with
 * no key or no value left out as one being typed, and the later of two rows with one key standing. The difference:
 * the labels to set are those whose value is new or another, and the labels to remove are those the rows no longer
 * hold.
 *
 * The laws, from the comments in src/lib/labels.ts (`labelsOf`, `labelProblems` with review of #597, `labelChange`,
 * `lonelyValue`, `labelsAcross`), #185 (the Labels section and its Edit button, bulk Labels… listing "region: north
 * (6), south (2), none (4)", the typo guard "nrth: no screen has this value") and the selector module's fold:
 *
 * - For every saved labels and every editing of their rows, the editor opens on one row per label in key order, and
 *   the change it would save turns the saved labels into what the rows hold, setting only labels that are new or
 *   another and removing only labels the rows no longer hold; it is null exactly when they already are.
 * - For every rows, a row has a problem exactly when it has a key but no value, a value but no key, or a key an
 *   earlier row has once lowercased; the editor is ready exactly when none has one.
 * - For every selection, each key any screen has is listed once, in code-unit order, with each of its values folded
 *   and counted, named as most of its screens spell it, most screens first, and the screens without it as none.
 * - For every typed row, the guard warns exactly when the key is a known, non-system key, the value is not empty, and
 *   no other screen has the value folded; the screen's own saved value does not count for it.
 *
 * The first two laws' row rules (key order, a half-filled row left out, the later of two rows on one key, the problems
 * a row can have) come from src/lib/labels.ts's comments alone: new laws, for the owner to approve.
 *
 * The model reads only the history. The driver opens the editor on `labelRows(saved)` and applies the history's
 * edits to those rows, as a person typing; the model applies the same edits to its own rows in key order.
 *
 * Limits. Keys and values come from small pools, raw ones padded or in capitals. The keys list for the guard is built
 * from the org's screens as `list_label_keys` counts them.
 */
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import fc from 'fast-check';
import { acrossWords, labelChange, labelProblems, labelRows, labelsAcross, labelsReady, lonelyValue, type LabelKey, type LabelRow } from '../src/lib/labels';
import { fold } from './editors-labels-model';
import { checkAt, replaced, seen } from './editors-shell-model';

const KEYS = ['region', 'store', 'note'];
const VALUES = ['north', 'North', 'south', '0142', 'x'];
const RAW_KEYS = ['region', ' Region ', 'STORE', 'note', 'new', '', '  '];
const RAW_VALUES = ['north', ' north ', 'North', 'south', '0142', '', '  ', 'nrth'];

const pairsArb = fc.array(fc.tuple(fc.constantFrom(...KEYS), fc.constantFrom(...VALUES)), { maxLength: 3 });
const editArb = fc.oneof(
  fc.record({ kind: fc.constant('add' as const), key: fc.constantFrom(...RAW_KEYS), value: fc.constantFrom(...RAW_VALUES) }),
  fc.record({ kind: fc.constant('key' as const), at: fc.nat(3), key: fc.constantFrom(...RAW_KEYS) }),
  fc.record({ kind: fc.constant('value' as const), at: fc.nat(3), value: fc.constantFrom(...RAW_VALUES) }),
  fc.record({ kind: fc.constant('drop' as const), at: fc.nat(3) }),
);
const historyArb = fc.record({
  /** The org's screens' labels; the first is the screen being edited. */
  org: fc.array(pairsArb, { minLength: 1, maxLength: 5 }),
  edits: fc.array(editArb, { maxLength: 4 }),
  typed: fc.record({ key: fc.constantFrom(...RAW_KEYS, 'orientation'), value: fc.constantFrom(...RAW_VALUES) }),
});
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;
type Labels = Record<string, string>;

const labelsOfPairs = (pairs: readonly (readonly [string, string])[]): Labels => Object.fromEntries(pairs);
const saved = (h: History): Labels => labelsOfPairs(h.org[0] ?? []);

/** The history's typing applied to rows: a row added, a row's key or value retyped, a row removed (an `at` past the end changes nothing). */
function edited(rows: readonly LabelRow[], edits: History['edits']): LabelRow[] {
  let out = [...rows];
  for (const e of edits) {
    if (e.kind === 'add') out = [...out, { key: e.key, value: e.value }];
    else if (e.at >= out.length) continue;
    else if (e.kind === 'drop') out = out.filter((_, i) => i !== e.at);
    else out = out.map((r, i) => (i !== e.at ? r : e.kind === 'key' ? { ...r, key: e.key } : { ...r, value: e.value }));
  }
  return out;
}

/** The rows the editor opens on: one per saved label, in code-unit order of keys. */
const openRows = (labels: Labels): LabelRow[] =>
  Object.keys(labels)
    .toSorted()
    .map((key) => ({ key, value: labels[key] ?? '' }));

/** What rows hold: keys trimmed and lowercased, values trimmed, a row missing either left out, the later of one key standing. */
function held(rows: readonly LabelRow[]): Labels {
  const out: Labels = {};
  for (const r of rows) if (r.key.trim() && r.value.trim()) out[r.key.trim().toLowerCase()] = r.value.trim();
  return out;
}

/** Each row's problem, by kind. */
const problems = (rows: readonly LabelRow[]) =>
  rows.map((r, i) => {
    const key = r.key.trim().toLowerCase();
    const value = r.value.trim();
    if (!key && !value) return null;
    if (!key) return 'no key';
    if (!value) return 'no value';
    return rows.slice(0, i).some((q) => q.key.trim().toLowerCase() === key) ? 'key taken' : null;
  });

/** Each key across the org's screens: its values folded and counted, named as most spell them, and the screens without it. */
function across(org: Labels[]) {
  const keys = [...new Set(org.flatMap((l) => Object.keys(l)))].toSorted();
  return keys.map((key) => {
    const spellings = org.flatMap((l) => (l[key] === undefined ? [] : [l[key]]));
    const folded = [...new Set(spellings.map(fold))];
    const values = folded.map((f) => {
      const mine = spellings.filter((v) => fold(v) === f);
      const count = (v: string) => mine.filter((w) => w === v).length;
      return { value: mine.reduce((best, v) => (count(v) > count(best) || (count(v) === count(best) && v < best) ? v : best)), screens: mine.length };
    });
    const sorted = values.toSorted((a, b) => b.screens - a.screens || (a.value < b.value ? -1 : 1));
    const none = org.length - spellings.length;
    return { key, values: sorted, none, words: [...sorted.map((v) => `${v.value} (${v.screens})`), ...(none ? [`none (${none})`] : [])].join(', ') };
  });
}

/** The keys list `list_label_keys` would give for the org: each label key with its folded values' counts, and a system key. */
function keysList(org: Labels[]): LabelKey[] {
  const listed = across(org).map(({ key, values }) => ({
    key,
    system: false,
    screens: values.reduce((n, v) => n + v.screens, 0),
    values: values.map(({ value, screens }) => ({ value, screens })),
  }));
  return [...listed, { key: 'orientation', system: true, screens: org.length, values: [{ value: 'landscape', screens: org.length }] }];
}

/** Whether the guard warns: a known label key, a value, and no screen but this one's saved label has it, folded. */
function lonely(h: History): boolean {
  const key = h.typed.key.trim().toLowerCase();
  const value = h.typed.value.trim();
  const org = h.org.map(labelsOfPairs);
  if (!value || key === 'orientation' || !org.some((l) => l[key] !== undefined)) return false;
  return !org.slice(1).some((l) => l[key] !== undefined && fold(l[key]) === fold(value));
}

function model(h: History) {
  const before = saved(h);
  const rows = edited(openRows(before), h.edits);
  const after = held(rows);
  const set = Object.fromEntries(Object.entries(after).filter(([k, v]) => before[k] !== v));
  const remove = Object.keys(before)
    .filter((k) => after[k] === undefined)
    .toSorted();
  const org = h.org.map(labelsOfPairs);
  return {
    opened: openRows(before),
    change: Object.keys(set).length || remove.length ? { set, remove } : null,
    problems: { each: problems(rows), ready: problems(rows).every((p) => p === null) },
    across: across(org),
    lonely: lonely(h),
  };
}
type Owed = ReturnType<typeof model>;

const kindOf = (p: string | undefined) =>
  p === undefined ? null : /give it a key/i.test(p) ? 'no key' : /give it a value/.test(p) ? 'no value' : /another row/.test(p) ? 'key taken' : p;

function driver(h: History, observe: (checkpoint: string, value: unknown) => void) {
  try {
    const opened = labelRows(saved(h));
    observe('opened', opened);
    const rows = edited(opened, h.edits);
    const change = labelChange(saved(h), rows);
    observe('change', change && { set: change.set, remove: change.remove.toSorted() });
    observe('problems', { each: labelProblems(rows).map(kindOf), ready: labelsReady(rows) });
    const org = h.org.map(labelsOfPairs);
    observe(
      'across',
      labelsAcross(org.map((labels) => ({ labels }))).map((k) => ({ ...k, words: acrossWords(k) })),
    );
    const warning = lonelyValue(keysList(org), h.typed, saved(h));
    observe('lonely', warning === undefined ? false : warning === `${h.typed.value.trim()}: no other screen has this value` || warning);
  } catch (error) {
    observe('threw', String(error));
  }
}

function reached(h: History): string[] {
  const o = model(h);
  const before = saved(h);
  const rows = edited(openRows(before), h.edits);
  const states = [
    o.change === null && h.edits.length > 0 && 'edits that save nothing',
    o.change !== null && o.change.remove.length > 0 && Object.keys(o.change.set).length > 0 && 'a change that sets and removes',
    o.problems.each.includes('key taken') && 'a key twice',
    o.problems.each.includes('no value') && 'a key with no value',
    o.problems.each.includes('no key') && 'a value with no key',
    rows.some((r) => !r.key.trim() && !r.value.trim()) && o.problems.ready && 'an empty row',
    o.across.some((k) => k.none > 0 && k.values.length > 1) && 'a key some screens lack',
    o.lonely && 'a lonely value',
    o.lonely && fold(before[h.typed.key.trim().toLowerCase()] ?? '') === fold(h.typed.value) && 'the own value only',
  ];
  return states.filter((x) => typeof x === 'string');
}

const constructed = [
  {
    name: 'a key respelled and a value padded',
    enters: ['edits that save nothing'],
    build: (g: History): History => ({
      ...g,
      org: [[['region', 'north']], ...g.org.slice(1)],
      edits: [
        { kind: 'key', at: 0, key: ' Region ' },
        { kind: 'value', at: 0, value: ' north ' },
      ],
    }),
  },
  {
    name: 'one label changed, one dropped',
    enters: ['a change that sets and removes'],
    build: (g: History): History => ({
      ...g,
      org: [
        [
          ['note', 'x'],
          ['region', 'north'],
        ],
        ...g.org.slice(1),
      ],
      edits: [
        { kind: 'drop', at: 0 },
        { kind: 'value', at: 0, value: 'south' },
      ],
    }),
  },
  {
    name: 'two rows of one key',
    enters: ['a key twice'],
    build: (g: History): History => ({
      ...g,
      edits: [
        { kind: 'add', key: ' Region ', value: 'north' },
        { kind: 'add', key: 'region', value: 'south' },
      ],
    }),
  },
  {
    name: 'a key typed first',
    enters: ['a key with no value'],
    build: (g: History): History => ({ ...g, edits: [...g.edits.slice(0, 3), { kind: 'add', key: 'new', value: '  ' }] }),
  },
  {
    name: 'a value typed first',
    enters: ['a value with no key'],
    build: (g: History): History => ({ ...g, edits: [...g.edits.slice(0, 3), { kind: 'add', key: '', value: 'north' }] }),
  },
  {
    name: 'a row not typed in yet',
    enters: ['an empty row'],
    build: (g: History): History => ({ ...g, org: [[]], edits: [{ kind: 'add', key: '  ', value: '' }] }),
  },
  {
    name: 'a selection where some lack a key',
    enters: ['a key some screens lack'],
    build: (g: History): History => ({ ...g, org: [[['region', 'north']], [['region', 'North']], [['region', 'south']], []] }),
  },
  {
    name: 'a typo of a known value',
    enters: ['a lonely value'],
    build: (g: History): History => ({ ...g, org: [[], [['region', 'north']]], typed: { key: 'region', value: 'nrth' } }),
  },
  {
    name: 'a value only this screen has',
    enters: ['the own value only', 'a lonely value'],
    build: (g: History): History => ({ ...g, org: [[['store', '0142']], [['store', 'x']]], typed: { key: 'STORE', value: '0142' } }),
  },
];

const histories = {
  arbitrary: historyArb,
  runs: 300,
  fixedSeeds: [20261203],
  states: [
    'edits that save nothing',
    'a change that sets and removes',
    'a key twice',
    'a key with no value',
    'a value with no key',
    'an empty row',
    'a key some screens lack',
    'a lonely value',
    'the own value only',
  ],
  constructed,
};
const SOURCE =
  'src/lib/labels.ts comments (labelRows, labelsOf, labelProblems and review of #597, labelChange, lonelyValue, labelsAcross, acrossWords); #185 (Labels section and Edit, bulk Labels… "region: north (6), south (2), none (4)", typo guard); packages/compiler/src/selector.ts (values fold trimmed and lowercased); packages/tools/README.md "Labels" (update_screen_labels is a merge; list_label_keys shows a value as most screens spell it)';
/** The laws whose rules come from src/lib/labels.ts's comments alone, beside #185's merge: for the owner to approve. */
const NEW_LAW =
  'New law, owner approves: the rows’ rules (key order, a half-filled row left out, the later of two rows on one key) come from src/lib/labels.ts’s comments alone.';
const LIMITS =
  'Small pools of keys and values. The guard’s keys list is built from the org as list_label_keys counts it. Problems are compared by kind, not by their words.';
const common = { histories, model, reached, driver };
oracleProperty({
  ...common,
  owns: ['src/lib/labels.ts#labelChange', 'src/lib/labels.ts#labelRows'],
  id: 'labels.change',
  law: {
    statement:
      'For every saved labels and every editing of their rows, the editor opens on one row per label in key order, and the change it would save turns the saved labels into what the rows hold, setting only labels that are new or another and removing only labels the rows no longer hold; it is null exactly when they already are.',
    authority: `${NEW_LAW} ${SOURCE}`,
    limits: LIMITS,
  },
  check: (_h, trace, o: Owed) =>
    differs('opened', 'a save sends what the rows hold', seen(trace, 'opened'), o.opened) ??
    differs('change', 'a save sends what the rows hold', seen(trace, 'change'), o.change) ??
    pass,
  calibrations: [
    {
      name: 'a respelled key sent as a change',
      law: 'a save sends what the rows hold',
      history: { constructed: 'a key respelled and a value padded' },
      corrupt: replaced('change', { set: { region: 'north' }, remove: [] }),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/labels.ts#labelProblems', 'src/lib/labels.ts#labelsReady'],
  id: 'labels.problems',
  law: {
    statement:
      'For every rows, a row has a problem exactly when it has a key but no value, a value but no key, or a key an earlier row has once lowercased; the editor is ready exactly when none has one.',
    authority: `${NEW_LAW} ${SOURCE}`,
    limits: LIMITS,
  },
  check: checkAt<Owed>('problems', 'a row says why it cannot be saved'),
  calibrations: [
    {
      name: 'a key twice let through',
      law: 'a row says why it cannot be saved',
      history: { constructed: 'two rows of one key' },
      corrupt: (trace, h) =>
        replaced('problems', { each: problems(edited(openRows(saved(h)), h.edits)).map((p) => (p === 'key taken' ? null : p)), ready: true })(trace),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/labels.ts#labelsAcross', 'src/lib/labels.ts#acrossWords'],
  id: 'labels.across',
  law: {
    statement:
      'For every selection, each key any screen has is listed once, in code-unit order, with each of its values folded and counted, named as most of its screens spell it, most screens first, and the screens without it as none.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: checkAt<Owed>('across', 'the selection’s labels are counted'),
  calibrations: [
    {
      name: 'spellings counted apart',
      law: 'the selection’s labels are counted',
      history: { constructed: 'a selection where some lack a key' },
      corrupt: replaced('across', [
        {
          key: 'region',
          values: [
            { value: 'North', screens: 1 },
            { value: 'north', screens: 1 },
            { value: 'south', screens: 1 },
          ],
          none: 1,
          words: 'North (1), north (1), south (1), none (1)',
        },
      ]),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/labels.ts#lonelyValue'],
  id: 'labels.typo-guard',
  law: {
    statement:
      'For every typed row, the guard warns exactly when the key is a known, non-system key, the value is not empty, and no other screen has the value folded; the screen’s own saved value does not count for it.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: checkAt<Owed>('lonely', 'the guard warns of a value no other screen has'),
  calibrations: [
    {
      name: 'the own value counted',
      law: 'the guard warns of a value no other screen has',
      history: { constructed: 'a value only this screen has' },
      corrupt: replaced('lonely', false),
    },
  ],
});
