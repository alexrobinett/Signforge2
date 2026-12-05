/**
 * This oracle owns the Screens page's label file (#188): the download, read back as an import reads it, and the plan
 * an import of a download makes. It is checked on what `readLabelCsv(labelsCsv(screens))` returns and on the plan
 * `importPlan` returns for it. It owns `src/lib/label-csv.ts`.
 *
 * ```ts
 * readLabelCsv(labelsCsv(screens))                      // → screen_id, name, then every key; one row per screen, each cell as it was
 * importPlan(readLabelCsv(labelsCsv(a)), b, 'replace')  // → each screen's labels become a's: added, changed, removed
 * importPlan(readLabelCsv(labelsCsv(a)), b, 'merge')    // → a's non-empty cells over b's labels, nothing removed
 * importPlan(readLabelCsv(fileAPersonWrote), org, mode)  // → rows found by screen_id, else name; skipped and refused rows said
 * ```
 *
 * A label `'=1+1` and a label `=1+1` must both come back as written: the download guards a formula's first character
 * with a `'`, so the guard and a `'` the person typed are told apart only because the download guards that `'` too.
 *
 * Two parts decide the file. The guard: a cell that starts with `=`, `+`, `-`, `@`, a tab, a CR or `'` gets a `'` in
 * front, which a read drops. The quoting: a cell with a quote, a comma, a line break or an edge space is quoted, and
 * read back by `@signforge/feeds`' RFC 4180 reader.
 *
 * The laws, from #188 ("Download CSV writes `screen_id, name, <every label key…>`", "Merge ignores empty cells;
 * Replace makes empty cells remove the label", rows matched "by `screen_id`, else by exact name"), the module comment
 * in src/lib/label-csv.ts ("a download is read back by the same parser"), the review of #612 (the formula guard), and
 * the owner's decisions in apps/cms/README.md, "Decided rules" (the key columns in code-unit order; one name order;
 * `screen_id` is no label key, #802; a refused column said once):
 *
 * - For every set of screens, reading their download gives the columns `screen_id`, `name` and each key any screen
 *   has in code-unit order, and one row per screen, in order, with its id, its name and each key's value, empty where
 *   it has none.
 * - For every two sets of labels on the same screens, importing the first's download onto the second refuses and
 *   skips nothing, and plans for each screen exactly the labels to add, change and remove (Replace) or add and change
 *   (Merge) that make its labels the file's; a screen whose labels already are the file's is not in the plan; the
 *   plan's screens are in name order (English, numbers by value, case ignored), then by id.
 * - For every file a person writes, an import says a file it cannot read is unreadable; otherwise it finds each row's
 *   screen by the first `screen_id` column in any case, else by its trimmed name; skips, and says, a row whose screen
 *   it cannot find, whose name two screens have, or whose screen an earlier row found; reports every column the tools
 *   would refuse once (another `screen_id` column among them), and every cell they would refuse under a column they
 *   take; and, with nothing refused, plans the labels that make each screen the file's.
 *
 * For the first two laws, the model works the file out from the screens alone: the keys are the union of their labels, a missing label is
 * an empty cell, and the plan is a key-by-key comparison of the file's cell with the screen's label. The driver calls
 * the real functions; the check compares the read cell by cell and the plan screen by screen.
 *
 * Limits. A download's labels are ones the tools accept. A hand-written file is imported into one org of four
 * screens; its problems and skipped rows are compared by what they name, not by their words.
 */
import { differs, oracleProperty, pass, type Verdict } from '@tanstack/oracles';
import fc from 'fast-check';
import { importPlan, labelsCsv, readLabelCsv } from '../src/lib/label-csv';
import { nameArb, notALabelKey, SYSTEM_KEYS, screenView, unit } from './editors-labels-model';
import { nameOrder } from './schedule-targets-model';
import { seen } from './editors-shell-model';

type Labels = Record<string, string>;

/**
 * A label key: the words the tests and docs use, a few that sit at the grammar's edges (one character, `.` and `-`
 * inside, digits only), and short generated ones; never one the tools refuse.
 */
const keyArb = fc
  .oneof(
    fc.constantFrom('region', 'store', 'type', 'note', 'floor_2', 'a', 'x.y', 'drive-thru', '0142'),
    fc.string({ unit: fc.constantFrom(...'abxyz019._-'), minLength: 1, maxLength: 6 }),
  )
  .filter((k) => !notALabelKey(k) && !SYSTEM_KEYS.includes(k));
/** A label value as the tools store it: trimmed, 1 to 63 UTF-16 code units (at most 24 here), printable. */
const valueArb = fc.string({ unit, minLength: 1, maxLength: 12 }).filter((v) => v.length > 0 && v === v.trim());
/** Labels as pairs. */
const pairsArb = fc.array(fc.tuple(keyArb, valueArb), { maxLength: 4 });
/** Each screen's name, the labels its download is made of (`file`), and the labels it has when the file comes back (`now`, null for the same). */
const screenArb = fc.record({ name: nameArb, file: pairsArb, now: fc.option(pairsArb) });
const historyArb = fc.record({ screens: fc.array(screenArb, { maxLength: 5 }), mode: fc.constantFrom('merge' as const, 'replace' as const) });
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;
type Screen = History['screens'][number];

/** Screen `i`'s id: `scr_0`, `scr_1`, …, one per screen as the tools give them. */
const idOf = (i: number) => `scr_${i}`;
/** The labels pairs hold: a repeated key is one label, the later value standing. */
const fileOf = (s: Screen): Labels => Object.fromEntries(s.file);
const nowOf = (s: Screen): Labels => Object.fromEntries(s.now ?? s.file);

/** The keys the download has columns for: every key any screen's labels have. */
const fileKeys = (h: History) => [...new Set(h.screens.flatMap((s) => Object.keys(fileOf(s))))];

/** A read file as the laws compare it: its columns in order, each row by column. */
function readShape(read: unknown) {
  if (typeof read !== 'object' || read === null || !('ok' in read) || read.ok !== true || !('columns' in read) || !('rows' in read)) return read;
  const columns: string[] = Array.isArray(read.columns) ? read.columns : [];
  const rows: string[][] = Array.isArray(read.rows) ? read.rows : [];
  return {
    ok: true,
    lead: columns.slice(0, 2),
    keys: columns.slice(2),
    rows: rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))),
    rowAt: 'rowAt' in read ? read.rowAt : undefined,
  };
}

/** The download read back, as the model owes it: the keys in code-unit order, every screen's row, each key's cell its value or empty. */
function readOwed(h: History) {
  const keys = fileKeys(h).toSorted();
  return {
    ok: true,
    lead: ['screen_id', 'name'],
    keys,
    rows: h.screens.map((s, i) => ({ screen_id: idOf(i), name: s.name, ...Object.fromEntries(keys.map((k) => [k, fileOf(s)[k] ?? ''])) })),
    // Each row's number as a spreadsheet shows the file: the header is row 1, a quoted line break is no new row.
    rowAt: h.screens.map((_, i) => i + 2),
  };
}

/** One screen's planned change, as the laws compare it: each list as a sorted set. */
interface Change {
  name: string;
  added: string[];
  changed: string[];
  removed: string[];
  set: Labels;
  remove: string[];
}

/** A plan as the laws compare it: each change by screen id, and the screens in the plan's order. */
function planShape(plan: ReturnType<typeof importPlan>) {
  const changes: Record<string, Change> = {};
  for (const c of plan.changes)
    changes[c.screenId] = {
      name: c.name,
      added: c.added.map((a) => JSON.stringify(a)).toSorted(),
      changed: c.changed.map((a) => JSON.stringify(a)).toSorted(),
      removed: c.removed.map((a) => JSON.stringify(a)).toSorted(),
      set: c.set,
      remove: c.remove.toSorted(),
    };
  return { changes, order: plan.changes.map((c) => c.screenId), problems: plan.problems, skipped: plan.skipped };
}

/**
 * The plan owed: for each screen and each key the file has, the file's cell against the screen's label now. A value
 * is added where the screen has none, changed where it has another (as stored: another spelling is another value),
 * and an empty cell removes the label in Replace and leaves it in Merge.
 */
function planOwed(h: History) {
  const keys = fileKeys(h);
  const changes: Record<string, Change> = {};
  h.screens.forEach((s, i) => {
    const now = nowOf(s);
    const c: Change = { name: s.name, added: [], changed: [], removed: [], set: {}, remove: [] };
    for (const k of keys) {
      const cell = fileOf(s)[k];
      const was = now[k];
      if (cell === undefined) {
        if (h.mode === 'replace' && was !== undefined) {
          c.removed.push(JSON.stringify([k, was]));
          c.remove.push(k);
        }
      } else if (was === undefined) {
        c.added.push(JSON.stringify([k, cell]));
        c.set[k] = cell;
      } else if (was !== cell) {
        c.changed.push(JSON.stringify([k, was, cell]));
        c.set[k] = cell;
      }
    }
    if (c.added.length || c.changed.length || c.removed.length)
      changes[idOf(i)] = { ...c, added: c.added.toSorted(), changed: c.changed.toSorted(), removed: c.removed.toSorted(), remove: c.remove.toSorted() };
  });
  const order = Object.keys(changes).toSorted((a, b) => nameOrder(changes[a]?.name ?? '', changes[b]?.name ?? '') || (a < b ? -1 : 1));
  return { changes, order, problems: [], skipped: [] };
}

/** The download of the screens' `file` labels, read back. */
const readOf = (h: History) => readLabelCsv(labelsCsv(h.screens.map((s, i) => ({ id: idOf(i), name: s.name, labels: fileOf(s) }))).text);

/** The plan for importing a read download onto the screens' labels `now`. */
const planOf = (h: History, read: Parameters<typeof importPlan>[0], mode: History['mode']) =>
  planShape(
    importPlan(
      read,
      h.screens.map((s, i) => screenView({ id: idOf(i), name: s.name, labels: nowOf(s) })),
      mode,
    ),
  );

/** Downloads the screens' `file` labels, reads the file back, and plans its import onto their labels `now`. */
function driver(h: History, observe: (checkpoint: string, value: unknown) => void) {
  try {
    const read = readOf(h);
    observe('read', readShape(read));
    if (read.ok) observe('plan', planOf(h, read, h.mode));
  } catch (error) {
    // A throw is an answer too: the laws owe a read and a plan, so a crash is a violation at the missing checkpoint.
    observe('threw', String(error));
  }
}

const model = (h: History) => ({ read: readOwed(h), plan: planOwed(h) });
type Owed = ReturnType<typeof model>;
/** The states the laws turn on, read from the history: what a cell holds, and how the file and the screen differ. */
function reached(h: History): string[] {
  const cells = h.screens.flatMap((s) => [s.name, ...Object.values(fileOf(s))]);
  const keys = fileKeys(h);
  const has = (s: Screen, k: string) => fileOf(s)[k] !== undefined;
  const states = [
    cells.some((c) => /^[=+\-@\t\r']/.test(c)) && 'formula-led cell',
    cells.some((c) => /[",\r\n]|^\s|\s$/.test(c)) && 'quoted cell',
    h.screens.some((s) => keys.some((k) => !has(s, k))) && 'empty cell',
    cells.some((c) => /[^\x20-\x7e]/.test(c)) && 'non-ASCII cell',
    h.screens.some((s) => keys.some((k) => has(s, k) && nowOf(s)[k] !== undefined && nowOf(s)[k] !== fileOf(s)[k])) && 'changed label',
    h.screens.some((s) => keys.some((k) => !has(s, k) && nowOf(s)[k] !== undefined)) && 'empty cell over a label',
    planOwed(h).order.length > 1 && 'two screens planned',
  ];
  return states.filter((x) => typeof x === 'string');
}

const STATES = ['formula-led cell', 'quoted cell', 'empty cell', 'non-ASCII cell', 'changed label', 'empty cell over a label', 'two screens planned'];

/** The generated history with `extra` screens first, cut to the grammar's five screens. */
const lead =
  (...extra: Screen[]) =>
  (g: History): History => ({ ...g, screens: [...extra, ...g.screens].slice(0, 5) });

const nbsp = String.fromCodePoint(0xa0);
const zwsp = String.fromCodePoint(0x200b);
const constructed = [
  {
    name: 'a formula and a typed guard',
    enters: ['formula-led cell'],
    build: lead({
      name: '=1+1',
      file: [
        ['note', "'=x"],
        ['type', '+SUM(1)'],
      ],
      now: null,
    }),
  },
  { name: 'quotes, commas and a line break', enters: ['quoted cell'], build: lead({ name: 'Till\r\n"A",b', file: [['note', 'say "hi",x']], now: null }) },
  {
    name: 'a key one screen lacks',
    enters: ['empty cell'],
    build: lead({ name: 'One', file: [['region', 'north']], now: null }, { name: 'Two', file: [['store', '0142']], now: null }),
  },
  {
    name: 'other scripts and invisible spaces',
    enters: ['non-ASCII cell'],
    build: lead({ name: 'İstanbul 北', file: [['note', `a${nbsp}b${zwsp}`]], now: null }),
  },
  {
    name: 'a label respelled',
    enters: ['changed label'],
    build: lead({
      name: 'Lobby',
      file: [['region', 'North']],
      now: [
        ['region', 'north'],
        ['store', '1'],
      ],
    }),
  },
  {
    name: 'a label the file leaves empty, in either mode',
    enters: ['empty cell', 'empty cell over a label'],
    build: lead({ name: 'One', file: [['region', 'north']], now: null }, { name: 'Two', file: [], now: [['region', 'south']] }),
  },
  {
    name: 'Screen 10 and screen 2, both changed',
    enters: ['two screens planned'],
    build: lead({ name: 'Screen 10', file: [['region', 'north']], now: [] }, { name: 'screen 2', file: [['region', 'south']], now: [] }),
  },
] satisfies { name: string; enters: string[]; build: (g: History) => History }[];

const histories = { arbitrary: historyArb, runs: 200, fixedSeeds: [20261203], states: STATES, constructed };

const AUTHORITY =
  '#188 (Download CSV writes `screen_id, name, <every label key…>`; Merge ignores empty cells, Replace makes empty cells remove the label; rows match by screen_id); src/lib/label-csv.ts module comment ("a download is read back by the same parser") and `cell` (the formula guard, review of #612); packages/tools/README.md "Labels" and src/fields.ts `labelKey` and `labelValue` (the labels a screen can have); apps/cms/README.md "Decided rules" (key columns in code-unit order, one name order, screen_id is no label key, #802)';
const LIMITS = 'Rows are matched by screen_id, not name. Labels are ones the tools accept.';

oracleProperty({
  id: 'label-csv.download-reads-back',
  law: {
    statement:
      'For every set of screens, reading their download gives the columns screen_id, name and each key any screen has in code-unit order, and one row per screen, in order, with its id, its name and each key’s value, empty where it has none.',
    authority: AUTHORITY,
    limits: LIMITS,
  },
  owns: ['src/lib/label-csv.ts#labelsCsv', 'src/lib/label-csv.ts#readLabelCsv'],
  histories,
  model,
  reached,
  driver,
  check: (_h, trace, owed: Owed): Verdict => differs('read', 'the download reads back', seen(trace, 'read'), owed.read) ?? pass,
  calibrations: [
    {
      name: 'a guard left on',
      law: 'the download reads back',
      history: { constructed: 'a formula and a typed guard' },
      // The first screen's name, `=1+1`, read back with its guard: what a read that kept the `'` would return.
      corrupt: (trace, h) => {
        const guarded = readShape(readOf({ ...h, screens: h.screens.map((s, i) => (i === 0 ? { ...s, name: `'${s.name}` } : s)) }));
        return trace.map((o) => (o.checkpoint === 'read' ? { ...o, value: guarded } : o));
      },
    },
  ],
});

oracleProperty({
  id: 'label-csv.import-of-a-download',
  law: {
    statement:
      'For every two sets of labels on the same screens, importing the first’s download onto the second refuses and skips nothing, and plans for each screen exactly the labels to add, change and remove (Replace) or add and change (Merge) that make its labels the file’s; a screen whose labels already are the file’s is not in the plan; the plan’s screens are in name order (English, numbers by value, case ignored), then by id.',
    authority: AUTHORITY,
    limits: LIMITS,
  },
  owns: ['src/lib/label-csv.ts#importPlan', 'src/lib/label-csv.ts#readLabelCsv'],
  histories,
  model,
  reached,
  driver,
  check: (_h, trace, owed: Owed): Verdict => differs('plan', 'an import plans the file’s labels', seen(trace, 'plan'), owed.plan) ?? pass,
  calibrations: [
    {
      name: 'Merge and Replace swapped',
      law: 'an import plans the file’s labels',
      history: { constructed: 'a label the file leaves empty, in either mode' },
      corrupt: (trace, h) => {
        const read = readOf(h);
        if (!read.ok) return undefined;
        const swapped = planOf(h, read, h.mode === 'merge' ? 'replace' : 'merge');
        return trace.map((o) => (o.checkpoint === 'plan' ? { ...o, value: swapped } : o));
      },
    },
  ],
});

/*
 * A file a person wrote: the third law. The org has four screens, two of them named `Till` and one named ` Edge `
 * with spaces at its edges. A file has a `screen_id` column, a `name` column, both or neither, headed as a person
 * might type them (` Screen_ID `, `NAME`), maybe a last `SCREEN_ID` column too, and label columns from a pool that
 * holds a system key (`orientation`), a reserved one (`sf.x`), one that is not a key (`bad key`) and two that are one
 * key once lowercased (`region`, `REGION`). Each row names a screen by an id (one of the four, or one no screen has)
 * and a name (unique, shared, spaced, unknown or empty), with cells that are valid, padded, empty, blank, too long or
 * hold a character that is not printable (a C0 or C1 control, a line separator, a lone surrogate).
 *
 * The model follows #188 and the comments of `importPlan`: a row finds its screen by `screen_id`, else by exact name
 * (trimmed, as a cell is); a name two screens have, a screen no row can find and a screen an earlier row found are
 * skipped and said; a header is a key as the editor takes one (trimmed, lowercased); a column the tools would refuse
 * is one problem, and a cell value they would refuse under a column they take is another. While there is any problem nothing is written, so the
 * plan's changes are owed only for a file with none. The driver writes the file with every cell quoted, so the
 * reader keeps each cell's spaces for the import to trim.
 */

/** The org the file is imported into. */
const ORG: { id: string; name: string; labels: Labels }[] = [
  { id: 'scr_0', name: 'Lobby', labels: { region: 'north' } },
  { id: 'scr_1', name: 'Till', labels: {} },
  { id: 'scr_2', name: 'Till', labels: { store: '0142' } },
  { id: 'scr_3', name: ' Edge ', labels: { region: 'south', note: 'x' } },
];

const tooLong = 'x'.repeat(64);
const bell = `a${String.fromCodePoint(7)}b`;
/** Characters `LABEL_VALUE` refuses beyond C0: a C1 control (NEL), a line separator, a lone surrogate. */
const unprintable = ['a\u0085b', 'a\u2028b', 'a\ud800b'];
const fileArb = fc.record({
  idColumn: fc.constantFrom(null, 'screen_id', ' Screen_ID '),
  nameColumn: fc.constantFrom(null, 'name', 'NAME'),
  /** A last column `SCREEN_ID`, holding each row's id: the file's screen column when it has no other, else another (#802). */
  twinId: fc.boolean(),
  keys: fc.uniqueArray(fc.constantFrom('region', 'store', 'note', 'Region ', 'REGION', 'orientation', 'sf.x', 'bad key', 'new-key'), {
    minLength: 1,
    maxLength: 3,
    selector: (k) => k.trim(),
  }),
  rows: fc.array(
    fc.record({
      id: fc.constantFrom('scr_0', 'scr_1', 'scr_2', 'scr_3', 'scr_9', '', ' scr_0 '),
      name: fc.constantFrom('Lobby', 'Till', 'Edge', ' Lobby ', 'Nobody', ''),
      cells: fc.array(fc.constantFrom('north', ' South ', '', '   ', 'x', tooLong, bell, ...unprintable), { minLength: 3, maxLength: 3 }),
    }),
    { maxLength: 5 },
  ),
  mode: fc.constantFrom('merge' as const, 'replace' as const),
  /** A quote opened at the end and never closed: a file the reader refuses. */
  broken: fc.boolean(),
});
type File = typeof fileArb extends fc.Arbitrary<infer F> ? F : never;

const quoted = (cell: string) => `"${cell.replaceAll('"', '""')}"`;

/** The file as text: the header, then each row, every cell quoted, LF lines. */
function fileText(f: File): string {
  const header = [
    ...(f.idColumn === null ? [] : [f.idColumn]),
    ...(f.nameColumn === null ? [] : [f.nameColumn]),
    ...f.keys,
    ...(f.twinId ? ['SCREEN_ID'] : []),
  ];
  const rows = f.rows.map((r) => [
    ...(f.idColumn === null ? [] : [r.id]),
    ...(f.nameColumn === null ? [] : [r.name]),
    ...f.keys.map((_, k) => r.cells[k] ?? ''),
    ...(f.twinId ? [r.id] : []),
  ]);
  return [header, ...rows].map((line) => line.map(quoted).join(',')).join('\n') + (f.broken ? '\n"' : '');
}

/** Why the tools would refuse a key: its grammar, a refused word, `sf.`, a system key. */
const keyRefused = (k: string) => notALabelKey(k) || SYSTEM_KEYS.includes(k);
/**
 * Why the tools would refuse a non-empty trimmed value: longer than 63 code units, or a character that is not
 * printable, as packages/compiler's `LABEL_VALUE` words it: a control (C0, DEL or C1), a line or paragraph
 * separator, or a lone surrogate (which D1 reads back as U+FFFD).
 */
const valueRefused = (v: string) =>
  v.length > 63 ||
  [...v].some((c) => {
    const at = c.codePointAt(0) ?? 0;
    return at < 0x20 || (at >= 0x7f && at <= 0x9f) || at === 0x2028 || at === 0x2029 || (at >= 0xd800 && at <= 0xdfff);
  });

/** What an import of a hand-written file owes: the problems, the rows skipped and why, and (with no problem) each screen's change. */
function fileOwed(f: File) {
  // A file the reader refuses is said to be unreadable, and nothing is planned.
  if (f.broken) return { unreadable: true };
  const problems = new Set<string>();
  // The screen's id is in the first column named screen_id in any case; a second such column is a refused key.
  const ids = f.idColumn !== null || f.twinId;
  if (!ids && f.nameColumn === null) problems.add('no screen column');
  if (f.idColumn !== null && f.twinId) problems.add('column screen_id');
  const keys = f.keys.map((k) => k.trim().toLowerCase());
  const refused = keys.map((k, i) => keys.indexOf(k) !== i || keyRefused(k));
  keys.forEach((k, i) => {
    if (refused[i]) problems.add(`column ${k}`);
  });
  const skipped: string[] = [];
  const found = new Set<string>();
  const changes: Record<string, { set: Labels; remove: string[] }> = {};
  f.rows.forEach((r, i) => {
    const line = i + 2;
    const id = ids ? r.id.trim() : '';
    const name = f.nameColumn === null ? '' : r.name.trim();
    // A record whose every cell is blank is no row at all to the reader, though it is still a line of the file.
    if (!id && !name && f.keys.every((_, k) => !(r.cells[k] ?? '').trim())) return;
    const named = ORG.filter((s) => s.name.trim() === name);
    const screen = id ? ORG.find((s) => s.id === id) : named.length === 1 ? named[0] : undefined;
    if (!screen) return void skipped.push(`${line} ${!id && named.length > 1 ? 'a shared name' : 'no such screen'}`);
    if (found.has(screen.id)) return void skipped.push(`${line} named twice`);
    found.add(screen.id);
    const now: Labels = screen.labels;
    const change: { set: Labels; remove: string[] } = { set: {}, remove: [] };
    keys.forEach((k, c) => {
      // A refused column is one problem, its cells none (apps/cms/README.md, "Decided rules").
      if (refused[c]) return;
      const v = (r.cells[c] ?? '').trim();
      if (!v) {
        if (f.mode === 'replace' && now[k] !== undefined) change.remove.push(k);
      } else if (valueRefused(v)) problems.add(`row ${line} ${k}`);
      else if (now[k] !== v) change.set[k] = v;
    });
    if (Object.keys(change.set).length || change.remove.length) changes[screen.id] = { set: change.set, remove: change.remove.toSorted() };
  });
  return { problems: [...problems].toSorted(), skipped, changes: problems.size ? 'not written' : changes };
}

/** An import's plan as the third law reads it: what each problem is about, each skipped row's number and why, and the changes. */
function fileShape(plan: ReturnType<typeof importPlan>) {
  const about = (p: string) => {
    const column = /^Column (.+?): /.exec(p)?.[1];
    const cell = /^Row (\d+), (.+?): /.exec(p);
    return column !== undefined ? `column ${column}` : cell ? `row ${cell[1]} ${cell[2]}` : /^The file needs/.test(p) ? 'no screen column' : p;
  };
  const why = (s: string) => (/screens are named/.test(s) ? 'a shared name' : /earlier row/.test(s) ? 'named twice' : 'no such screen');
  const changes = Object.fromEntries(plan.changes.map((c) => [c.screenId, { set: c.set, remove: c.remove.toSorted() }]));
  return {
    problems: [...new Set(plan.problems.map(about))].toSorted(),
    skipped: plan.skipped.map((s) => `${/^Row (\d+)/.exec(s)?.[1]} ${why(s)}`),
    changes: plan.problems.length ? 'not written' : changes,
  };
}

function fileDriver(f: File, observe: (checkpoint: string, value: unknown) => void) {
  try {
    const read = readLabelCsv(fileText(f));
    if (!read.ok) return void observe('plan', { unreadable: read.error.startsWith('The file cannot be read: ') });
    observe('plan', fileShape(importPlan(read, ORG.map(screenView), f.mode)));
  } catch (error) {
    observe('threw', String(error));
  }
}

function fileReached(f: File): string[] {
  if (f.broken) return ['an unreadable file'];
  const keys = f.keys.map((k) => k.trim().toLowerCase());
  const ids = f.idColumn !== null || f.twinId;
  const names = f.nameColumn !== null;
  const states = [
    names && f.rows.some((r) => (!ids || !r.id.trim()) && r.name.trim() === 'Till') && 'a shared name',
    names && f.rows.some((r) => (!ids || !r.id.trim()) && r.name.trim() === 'Edge') && 'a spaced name',
    f.rows.some(
      (r, i) =>
        f.rows.findIndex(
          (q) => (ids && q.id.trim() ? q.id.trim() : names ? q.name.trim() : '') === (ids && r.id.trim() ? r.id.trim() : names ? r.name.trim() : ''),
        ) < i,
    ) && 'a row repeated',
    keys.some((k, i) => keys.indexOf(k) !== i || keyRefused(k)) && 'a refused column',
    f.rows.some((r) => keys.some((_, c) => valueRefused((r.cells[c] ?? '').trim()) && (r.cells[c] ?? '').trim() !== '')) && 'a refused value',
    !ids && !names && 'no screen column',
    f.idColumn !== null && f.twinId && 'two screen_id columns',
    f.rows.some((r) => keys.some((k, c) => !keyRefused(k) && keys.indexOf(k) === c && unprintable.includes(r.cells[c] ?? ''))) && 'an unprintable value',
  ];
  return states.filter((x) => typeof x === 'string');
}

type Row = File['rows'][number];
const row = (id: Row['id'], name: Row['name'], cells: string[]): Row => ({ id, name, cells });
const fileConstructed = [
  {
    name: 'a name two screens have',
    enters: ['a shared name'],
    build: (g: File): File => ({ ...g, broken: false, idColumn: null, nameColumn: 'name', rows: [row('', 'Till', ['x', '', '']), ...g.rows].slice(0, 5) }),
  },
  {
    name: 'a name found trimmed',
    enters: ['a spaced name'],
    build: (g: File): File => ({ ...g, broken: false, nameColumn: 'NAME', rows: [row('', 'Edge', ['north', '', '']), ...g.rows].slice(0, 5) }),
  },
  {
    name: 'one screen in two rows',
    enters: ['a row repeated'],
    build: (g: File): File => ({
      ...g,
      broken: false,
      idColumn: 'screen_id',
      rows: [row('scr_0', 'Lobby', ['x', '', '']), row(' scr_0 ', 'Till', ['north', '', '']), ...g.rows].slice(0, 5),
    }),
  },
  { name: 'two columns one key', enters: ['a refused column'], build: (g: File): File => ({ ...g, broken: false, keys: ['region', 'REGION'] }) },
  {
    name: 'a value too long',
    enters: ['a refused value'],
    build: (g: File): File => ({
      ...g,
      broken: false,
      idColumn: 'screen_id',
      keys: g.keys.length ? g.keys : ['note'],
      rows: [row('scr_1', '', [tooLong, bell, '']), ...g.rows].slice(0, 5),
    }),
  },
  {
    name: 'no column to find a screen by',
    enters: ['no screen column'],
    build: (g: File): File => ({ ...g, broken: false, idColumn: null, nameColumn: null, twinId: false }),
  },
  { name: 'a quote never closed', enters: ['an unreadable file'], build: (g: File): File => ({ ...g, broken: true }) },
  {
    name: 'screen_id and SCREEN_ID',
    enters: ['two screen_id columns'],
    build: (g: File): File => ({ ...g, broken: false, idColumn: 'screen_id', twinId: true }),
  },
  {
    name: 'a value that is not printable',
    enters: ['an unprintable value', 'a refused value'],
    build: (g: File): File => ({
      ...g,
      broken: false,
      idColumn: 'screen_id',
      twinId: false,
      keys: ['note', 'region', 'store'],
      rows: [row('scr_1', '', unprintable), ...g.rows].slice(0, 5),
    }),
  },
];

oracleProperty({
  id: 'label-csv.import-of-a-file',
  law: {
    statement:
      'For every file a person writes, an import says a file it cannot read is unreadable and plans nothing; otherwise it finds each row’s screen by the first screen_id column in any case, else by its trimmed name; skips, and says, a row whose screen no row can find, whose name two screens have, or whose screen an earlier row found; reports once every column the tools would refuse, another screen_id column among them, and every cell they would refuse under a column they take; and, with nothing refused, plans for each screen the labels that make it the file’s.',
    authority: `${AUTHORITY}; src/lib/label-csv.ts importPlan comment (a header is a key as the editor takes one; rows find their screen by screen_id, else by exact name); #802 (a second screen_id column, in any case, is refused)`,
    limits:
      'One org of four screens. The only unreadable file is one with a quote never closed. Problems are compared by the column or the row and key they name, skipped rows by row number and reason kind, not by their words. With any problem, the plan’s changes are not compared: nothing is written. No quoted line break in the file, so row numbers are line numbers.',
  },
  owns: ['src/lib/label-csv.ts#importPlan', 'src/lib/label-csv.ts#readLabelCsv'],
  histories: {
    arbitrary: fileArb,
    runs: 300,
    fixedSeeds: [20261203],
    states: [
      'a shared name',
      'a spaced name',
      'a row repeated',
      'a refused column',
      'a refused value',
      'no screen column',
      'an unreadable file',
      'two screen_id columns',
      'an unprintable value',
    ],
    constructed: fileConstructed,
  },
  model: fileOwed,
  reached: fileReached,
  driver: fileDriver,
  check: (_f, trace, owed): Verdict => differs('plan', 'an import reads a hand-written file', seen(trace, 'plan'), owed) ?? pass,
  calibrations: [
    {
      name: 'a shared name matched to the first screen',
      law: 'an import reads a hand-written file',
      history: { constructed: 'a name two screens have' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'plan' ? { ...o, value: { problems: [], skipped: [], changes: { scr_1: { set: { region: 'x' }, remove: [] } } } } : o,
        ),
    },
  ],
});
