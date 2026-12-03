/**
 * This oracle owns what the review of an update from a flyer, photo or link says it changes (#264):
 * the list `fillChanges(fields, before, after)` returns for a spot's data. It owns
 * `src/lib/fill-changes.ts#fillChanges`.
 *
 * ```ts
 * fillChanges(fields, data, data)                     // → []: nothing of what stayed
 * fillChanges(fields, { title: '' }, { title: 'Lunch' }) // → Title: (empty) → Lunch
 * fillChanges(fields, { title: '' }, {})              // → Title: (empty) → its default; (not set) with none
 * fillChanges(fields, {}, { title: its default })     // → []: a screen drew the default already
 * fillChanges(fields, menu, menuWithLatteRepriced)    // → Items: Latte's Price $4.50 → $4.75; Flat white · $4.00 added; Mocha · $5.00 removed
 * fillChanges(fields, menu, menuInAnotherOrder)       // → Items: nothing changed, added or removed, in a new order
 * ```
 *
 * When is a list that differs no change? When its rows differ only in cells the list does not have
 * (a Version move dropped one, #667), or a row lacked a cell the update writes as its default (the
 * sold-out flag, #89): a screen draws both the same, so the review says nothing of them.
 *
 * Two parts decide the review. What a screen draws: a value or cell left out, or null, takes the
 * template's default, while `''` is drawn empty (the compiler's `withDefaults` fills `value ??
 * default`; template-sdk's `bind` writes `''` and leaves a value it was not given), so empty and
 * missing differ; a list's rows are reduced to the list's own cells. The match: rows told apart by
 * name, trimmed and in any case, the nth row of a name matching the nth before it of that name (a
 * nameless row matches nothing), or by place in a list with no text column.
 *
 * The laws, from #264 ("show what would change before anything is kept: changed, added and removed
 * rows") and the owner's decisions of 2026-12-03 on empty against missing (decision 4) and on rows of
 * one name (decision 2):
 *
 * - nothing else: a field is in the review exactly when it changes what a screen draws. New law,
 *   owner approves: #264 asks for the change; "nothing else" is the module's own promise.
 * - all of the change: a value field says its value before and after as a screen draws it, in words;
 *   a list says each matched row whose own cells changed (named by its name before, or "Row n", with
 *   each changed cell before and after), each row added and each removed as a menu line, and whether
 *   the kept rows moved. Whether the kept rows moved is new law, owner approves.
 *
 * The model (`drafts-fill-model.ts`) computes the review from the two data. Histories fill one
 * template: a text, a link and a number field, a menu list (name, price, a link and a sold-out flag
 * with defaults) and a list with no text column, from small alphabets so rows match, repeat names in
 * other cases and spacing, repeat a name in one list, lack values and cells, and carry cells the list
 * does not have. The check compares the whole review.
 *
 * Limits. No select or date cells, and only this one template. `alsoOn` and `applyRows`, which carry
 * a change to other spots, are not covered.
 */
import { differs, oracleProperty, pass, type Observation, type Verdict } from '@tanstack/oracles';
import fc from 'fast-check';
import { fillChanges } from '../src/lib/fill-changes';
import { type Change, FIELDS, type History, model } from './drafts-fill-model';

// `test` pins ORACLE_SEED, but a bare `vitest run --config vitest.oracle.config.ts` draws a new one each run (checked
// 2026-12-03): this keeps that run the same; a nightly campaign sets ORACLE_SEED itself.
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
const menu = fc.array(menuRow, { maxLength: 4 });
const marks = fc.array(fc.record({ n: fc.constantFrom(1, 2, absent), done: fc.constantFrom(false, true, absent) }, { requiredKeys: [] }), { maxLength: 3 });
const data = fc.record(
  {
    title: fc.constantFrom('', 'Morning', 'Today', null),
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

const SOURCE =
  '#264; owner’s decisions of 2026-12-03 (2: rows of one name; 4: empty against missing, as packages/compiler withDefaults and template-sdk bind draw them)';
const LIMITS = 'One template; no select or date cells; alsoOn and applyRows are not covered.';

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
    name: 'two rows of one name, the second repriced',
    enters: ['rows of one name'],
    build: (h: History): History => ({
      before: { ...h.before, items: [item({ name: 'Latte', price: '$4.50' }), item({ name: 'Latte', price: '$4.75' })] },
      after: { ...h.before, items: [item({ name: 'Latte', price: '$4.50' }), item({ name: ' latte ', price: '' })] },
    }),
  },
  {
    name: 'a value emptied that had been left out',
    enters: ['empty against missing'],
    build: (h: History): History => {
      const { title: _, link: __, ...rest } = h.before;
      return { before: rest, after: { ...rest, title: '', link: '' } };
    },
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
  const missing = (v: unknown) => v === undefined || v === null;
  if (['title', 'link'].some((f) => (h.before[f] === '' && missing(h.after[f])) || (missing(h.before[f]) && h.after[f] === '')))
    states.push('empty against missing');
  const named = (d: unknown) => (Array.isArray(d) ? d.map((r: unknown) => (typeof r === 'object' && r !== null ? Reflect.get(r, 'name') : undefined)) : []);
  const keys = (d: unknown) => named(d).flatMap((n) => (typeof n === 'string' && n.trim() ? [n.trim().toLocaleLowerCase()] : []));
  if ([h.before.items, h.after.items].some((d) => new Set(keys(d)).size < keys(d).length)) states.push('rows of one name');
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
      'A field is in the review exactly when it changes what a screen draws: a value left out or null as its default, and empty as empty, so empty and missing differ; a list’s rows, each reduced to the list’s own cells, drawn the same way.',
    authority: `${SOURCE}; "nothing else" (src/lib/fill-changes.ts): new law, owner approves`,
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
      'Each field in the review says all of its change: a value field its value before and after as a screen draws it, in words, "(not set)" for none; a list each matched row whose own cells changed, named by its name before (or "Row n"), with each changed cell before and after, each row added and removed as a menu line, and whether the kept rows moved. Rows match by name, trimmed and in any case, the nth row of a name with the nth before it of that name; a nameless row matches none; a list with no text column matches by place.',
    authority: `${SOURCE}; whether the kept rows moved: new law, owner approves`,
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
