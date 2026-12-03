/**
 * This oracle owns what the review of an update from a flyer, photo or link says it changes (#264):
 * the list `fillChanges(fields, before, after)` returns for a spot's data. It owns
 * `src/lib/fill-changes.ts#fillChanges`.
 *
 * ```ts
 * fillChanges(fields, data, data)                     // → []: nothing of what stayed
 * fillChanges(fields, { title: '' }, { title: 'Lunch' }) // → Title: (empty) → Lunch
 * fillChanges(fields, menu, menuWithLatteRepriced)    // → Items: Latte's Price $4.50 → $4.75; Flat white · $4.00 added; Mocha · $5.00 removed
 * fillChanges(fields, menu, menuInAnotherOrder)       // → Items: nothing changed, added or removed, in a new order
 * ```
 *
 * When is a list that differs no change? When its rows differ only in cells the list does not have
 * (a Version move dropped one, #667), or a row lacked a cell the update writes as its default (the
 * sold-out flag, #89): a screen draws both the same, so the review says nothing of them.
 *
 * Two parts decide the review. What a screen shows: a value, empty and missing alike, and a list's
 * rows reduced to the list's own cells, each missing cell at its default. The match: rows told apart
 * by name, trimmed and in any case, each row before matched at most once (a nameless row matches
 * nothing), or by place in a list with no text column.
 *
 * The laws, from the opening comment of src/lib/fill-changes.ts ("so the review shows all of the
 * change and nothing else"), `matchRows`' comment (apps/api/src/agent/inline-shapes.ts) and
 * test/fill-changes.test.ts:
 *
 * - nothing else: a field is in the review exactly when it changes what a screen shows.
 * - all of the change: a value field says its value before and after, in words; a list says each
 *   matched row whose own cells changed (named by its name before, or "Row n", with each changed
 *   cell before and after), each row added and each removed as a menu line, and whether the kept rows
 *   moved.
 *
 * The model (`drafts-fill-model.ts`) computes the review from the two data. Histories fill one
 * template: a text, a link and a number field, a menu list (name, price, a link and a sold-out flag
 * with defaults) and a list with no text column, from small alphabets so rows match, repeat names in
 * other cases and spacing, lack cells, and carry cells the list does not have. The check compares the
 * whole review.
 *
 * Limits. Two rows of one list with the same name are not generated: which of them a row after
 * matches is not stated. No select or date cells, and only this one template. `alsoOn` and
 * `applyRows`, which carry a change to other spots, are not covered.
 */
import { differs, oracleProperty, pass, type Observation, type Verdict } from '@tanstack/oracles';
import fc from 'fast-check';
import { fillChanges } from '../src/lib/fill-changes';
import { type Change, FIELDS, type History, model } from './drafts-fill-model';

// `test` runs on a pinned seed (this repo bans tests that depend on chance); a nightly campaign sets ORACLE_SEED itself.
process.env.ORACLE_SEED ??= '20261204';

const absent = undefined;
const name = fc.constantFrom('Latte', ' latte ', 'LATTE', 'Mocha', 'Scone', '');
const menuRow = fc.record(
  {
    name,
    price: fc.constantFrom('$4.50', '$4.75', '', absent),
    link: fc.constantFrom('', 'https://cafe.example/latte', absent),
    soldOut: fc.constantFrom(false, true, absent),
    // A cell the list does not have, as a Version move leaves one.
    note: fc.constantFrom('Oat milk', absent),
  },
  { requiredKeys: ['name'] },
);
/** Names unique by how people tell them apart, so which row matches is decided. */
const menu = fc.uniqueArray(menuRow, { maxLength: 4, selector: (r) => r.name.trim().toLocaleLowerCase() || Symbol('nameless') });
const marks = fc.array(fc.record({ n: fc.constantFrom(1, 2, absent), done: fc.constantFrom(false, true, absent) }, { requiredKeys: [] }), { maxLength: 3 });
const data = fc.record(
  {
    title: fc.constantFrom('', 'Morning', 'Lunch', null),
    link: fc.constantFrom('', 'https://cafe.example/', null),
    count: fc.constantFrom(0, 1, 2),
    items: menu,
    marks,
  },
  { requiredKeys: [] },
);
const historyArb: fc.Arbitrary<History> = fc.record({ before: data, after: data });

/** The driver calls `fillChanges` with the template and both data, and observes the review, or what it threw. */
function driver(h: History, observe: (checkpoint: string, value: unknown) => void) {
  try {
    observe('review', fillChanges(FIELDS, h.before, h.after));
  } catch (err) {
    observe('review', { threw: String(err) });
  }
}

const review = (trace: readonly Observation[]) => trace.find((o) => o.checkpoint === 'review')?.value;

/** The fields in the review, by name: what `nothing else` judges. */
const fieldsOf = (v: unknown) => (Array.isArray(v) ? v.map((c: unknown) => (typeof c === 'object' && c !== null ? Reflect.get(c, 'field') : c)) : v);

const SOURCE = 'src/lib/fill-changes.ts, opening comment; apps/api/src/agent/inline-shapes.ts, matchRows; test/fill-changes.test.ts';
const LIMITS = 'One template; no two rows of a list with one name; no select or date cells; alsoOn and applyRows are not covered.';

const item = (r: object) => r;
const base: History = { before: {}, after: {} };
const constructed = [
  {
    name: 'a row repriced, one added, one removed',
    enters: ['rows changed, added and removed'],
    build: (h: History): History => ({
      before: { ...h.before, items: [item({ name: 'Latte', price: '$4.50' }), item({ name: 'Mocha', price: '$4.50' })] },
      after: { ...h.before, items: [item({ name: 'Latte', price: '$4.75' }), item({ name: 'Scone', price: '' })] },
    }),
  },
  {
    name: 'the same rows in another order',
    enters: ['reordered'],
    build: (h: History): History => ({
      before: { ...h.before, items: [item({ name: 'Latte' }), item({ name: 'Mocha' })] },
      after: { ...h.before, items: [item({ name: 'Mocha' }), item({ name: 'Latte' })] },
    }),
  },
  {
    name: 'only a cell the list does not have, or a default written',
    enters: ['a list that differs and changes nothing'],
    build: (h: History): History => ({
      before: { ...h.before, items: [item({ name: 'Latte', note: 'Oat milk' })] },
      after: { ...h.before, items: [item({ name: 'Latte', soldOut: false, link: '' })] },
    }),
  },
  {
    name: 'a value emptied',
    enters: ['a value changed'],
    build: (h: History): History => ({ before: { ...h.before, title: 'Morning' }, after: { ...h.before, title: '' } }),
  },
];
const reached = (h: History, _trace: readonly Observation[], expected: Change[]) => {
  const states: string[] = [];
  const rows = expected.filter((c) => c.kind === 'rows');
  if (rows.some((c) => c.changed.length && c.added.length && c.removed.length)) states.push('rows changed, added and removed');
  if (rows.some((c) => c.reordered)) states.push('reordered');
  if (expected.some((c) => c.kind === 'value')) states.push('a value changed');
  if (['items', 'marks'].some((f) => JSON.stringify(h.before[f] ?? null) !== JSON.stringify(h.after[f] ?? null) && !expected.some((c) => c.field === f)))
    states.push('a list that differs and changes nothing');
  return states;
};
const histories = {
  arbitrary: historyArb,
  runs: 200,
  fixedSeeds: [20261203],
  states: constructed.flatMap((c) => c.enters),
  constructed,
  fixed: [{ name: 'empty', history: base }],
};

/** A corrupted review: the first change's field renamed, or its first row's cells emptied. */
const corruptReview = (change: (c: Change[]) => unknown) => (trace: readonly Observation[]) =>
  trace.map((o) =>
    o.checkpoint === 'review' && Array.isArray(o.value) ? { ...o, value: change(o.value.filter((c): c is Change => typeof c === 'object' && c !== null)) } : o,
  );

oracleProperty({
  id: 'fill.nothing-else',
  law: {
    statement:
      'A field is in the review exactly when it changes what a screen shows: a value, empty and missing alike; a list’s rows, each reduced to the list’s own cells with every missing cell at its default.',
    authority: `${SOURCE} ("the review shows all of the change and nothing else"; #667; #89)`,
    limits: LIMITS,
  },
  owns: ['src/lib/fill-changes.ts#fillChanges'],
  histories,
  model,
  driver,
  reached,
  check: (_h, trace, expected): Verdict =>
    differs(
      'review',
      'nothing else',
      fieldsOf(review(trace)),
      expected.map((c) => c.field),
    ) ?? pass,
  calibrations: [
    {
      name: 'a list that changes nothing shown',
      law: 'nothing else',
      history: { constructed: 'only a cell the list does not have, or a default written' },
      corrupt: corruptReview((c) => [...c, { field: 'items', label: 'Items', kind: 'rows', changed: [], added: [], removed: [], reordered: false }]),
    },
  ],
});

oracleProperty({
  id: 'fill.all-of-it',
  law: {
    statement:
      'Each field in the review says all of its change: a value field its value before and after in words; a list each matched row whose own cells changed, named by its name before (or "Row n"), with each changed cell before and after, each row added and removed as a menu line, and whether the kept rows moved. Rows match by name, trimmed and in any case, each row before at most once; a nameless row matches none; a list with no text column matches by place.',
    authority: SOURCE,
    limits: LIMITS,
  },
  owns: ['src/lib/fill-changes.ts#fillChanges'],
  histories,
  model,
  driver,
  reached,
  check: (_h, trace, expected): Verdict => differs('review', 'all of it', review(trace), expected) ?? pass,
  calibrations: [
    {
      name: 'a repriced row said without its price',
      law: 'all of it',
      history: { constructed: 'a row repriced, one added, one removed' },
      corrupt: corruptReview((c) => c.map((x) => (x.kind === 'rows' ? { ...x, changed: x.changed.map((r) => ({ ...r, cells: [] })) } : x))),
    },
  ],
});
