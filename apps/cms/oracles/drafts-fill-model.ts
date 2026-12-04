/**
 * The model of `drafts-fill.oracle.ts`: what a review of an update from a flyer, photo or link (#264)
 * says changed, from the template's fields and the spot's data before and after. Written from #264,
 * the owner's decisions of 2026-12-03 on matching rows of one name and on empty against missing, and
 * how a screen gets a value (the compiler's `withDefaults`, template-sdk's `bind`); it imports nothing
 * from the CMS.
 *
 * What a screen draws: a value or cell left out, or null, takes the template's default; `''` is drawn
 * empty. With no default, a value left out is not set, and the template's own words stay.
 */

/** The template every history fills: three value fields (one with a default), a menu list told apart by name, and a list with no text column. */
export const FIELDS = {
  title: { label: 'Headline', type: 'text', default: 'Today' },
  link: { label: 'Web link', type: 'url' },
  count: { label: 'How many', type: 'number' },
  items: {
    label: 'Menu',
    type: 'list',
    item: {
      name: { label: 'Item', type: 'text' },
      price: { label: 'Cost', type: 'text' },
      link: { label: 'Order link', type: 'url', default: '' },
      soldOut: { label: 'Gone for today', type: 'boolean', default: false },
    },
  },
  marks: { label: 'Tallies', type: 'list', item: { n: { label: 'Tally', type: 'number' }, done: { label: 'Counted', type: 'boolean', default: false } } },
} as const;

type Row = Record<string, unknown>;
type Data = Record<string, unknown>;
export interface History {
  before: Data;
  after: Data;
}

/** A changed row of a list: its name before, the key people tell it by, and each cell that changed. */
interface RowLine {
  name: string;
  key: string;
  cells: { column: string; label: string; before: string; after: string }[];
}
/** One line of the review: a value's before and after, or a list's rows. */
export type Change =
  | { kind: 'value'; field: string; label: string; before: string; after: string }
  | { kind: 'rows'; field: string; label: string; changed: RowLine[]; added: string[]; removed: string[]; reordered: boolean };

/** A value in words, as a screen draws it: not set, empty, text as it is, anything else as JSON. */
function words(v: unknown): string {
  if (v === undefined) return '(not set)';
  if (v === '') return '(empty)';
  return typeof v === 'string' ? v : JSON.stringify(v);
}
/** A value as a screen gets it: its own, unless left out or null, else the template's default. */
const drawn = (v: unknown, def: object): unknown => (v !== undefined && v !== null ? v : 'default' in def ? def.default : undefined);
/** Two drawn values are the same when they are equal. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** A list's rows: only the objects in it. */
function rows(v: unknown): Row[] {
  const out: Row[] = [];
  if (Array.isArray(v)) for (const r of v) if (typeof r === 'object' && r !== null && !Array.isArray(r)) out.push(Object.fromEntries(Object.entries(r)));
  return out;
}
/** How people tell items apart: the name, trimmed, in any case; no name tells nothing apart. */
const key = (r: Row) => (typeof r.name === 'string' ? r.name.trim().toLocaleLowerCase() : '');

export function model({ before, after }: History): Change[] {
  return Object.entries(FIELDS).flatMap(([field, def]): Change[] => {
    const from = drawn(before[field], def);
    const to = drawn(after[field], def);
    if (same(from, to)) return [];
    if (def.type !== 'list') return [{ field, label: def.label, kind: 'value', before: words(from), after: words(to) }];
    const columns = Object.entries(def.item);
    /** A row as a screen draws it: only the list's own cells, each drawn. */
    const own = (r: Row) => Object.fromEntries(columns.map(([c, d]) => [c, drawn(r[c], d)]));
    const was = rows(from);
    const now = rows(to);
    if (same(was.map(own), now.map(own))) return [];
    const named = columns.some(([c]) => c === 'name');
    // Matched as people tell items apart: by name (a nameless row matches none), the nth row of a name with the nth
    // before it of that name (owner, 2026-12-03); or by place in a list without names.
    const free = was.map((_, i) => i);
    const pairs: [number, number][] = [];
    const added: number[] = [];
    now.forEach((r, j) => {
      const at = named ? (key(r) ? free.findIndex((i) => key(was[i] ?? {}) === key(r)) : -1) : free.indexOf(j);
      const i = free[at];
      if (at < 0 || i === undefined) added.push(j);
      else {
        free.splice(at, 1);
        pairs.push([i, j]);
      }
    });
    /** A row in words, as a menu line: its text and number cells that hold something. */
    const line = (r: Row) =>
      columns
        .filter(([c, d]) => (d.type === 'text' || d.type === 'number') && r[c] !== '' && r[c] !== undefined)
        .map(([c]) => words(r[c]))
        .join(' · ');
    return [
      {
        field,
        label: def.label,
        kind: 'rows',
        changed: pairs.flatMap(([i, j]) => {
          const a = own(was[i] ?? {});
          const b = own(now[j] ?? {});
          const cells = columns.filter(([c]) => !same(a[c], b[c])).map(([c, d]) => ({ column: c, label: d.label, before: words(a[c]), after: words(b[c]) }));
          return cells.length ? [{ name: named ? words(was[i]?.name) : `Row ${i + 1}`, key: named ? key(was[i] ?? {}) : '', cells }] : [];
        }),
        added: added.map((j) => line(now[j] ?? {})),
        removed: free.map((i) => line(was[i] ?? {})),
        // Kept rows in another order: some row of `after` matches a row of `before` above one an earlier row matched.
        reordered: pairs.some(([i], n) => pairs.slice(0, n).some(([earlier]) => earlier > i)),
      },
    ];
  });
}
