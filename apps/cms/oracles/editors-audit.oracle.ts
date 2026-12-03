/**
 * This oracle owns two promises of the Audit log (src/lib/audit.ts): a CSV line of its export reads back as its cells,
 * and the page's filters become `list_audit_log`'s input. It is checked on what a CSV reader makes of `csvLine(cells)`
 * and on what `auditInput(filters, search, now)` returns. It owns `csvLine` and `auditInput`.
 *
 * ```ts
 * readCsv(header + csvLine(['=SUM(A1)', 'say "hi", twice']))  // → the cells, the formula read as "'=SUM(A1)"
 * auditInput({ who: 'agents', when: 'week' }, '', now)       // → { actor: { kind: 'agent' }, from: now - 7 days }
 * auditInput({ who: 'usr_1', target: 'screen' }, 'jun', now) // → { actor: { id: 'usr_1' }, target: { kind: 'screen' }, query: 'jun' }
 * ```
 *
 * A cell `-2+3` is a formula to a spreadsheet: the export writes `'-2+3`, and a reader of the file sees the `'`. A cell
 * `'=x` is written `''=x`, so a spreadsheet, which hides one leading `'`, shows it as typed.
 *
 * The laws, from `csvLine`'s comment ("One CSV line (RFC 4180, CRLF). A cell a spreadsheet would run as a formula (`=`,
 * `+`, `-`, `@`, tab or CR first) gets a leading `'`"), the owner's decision in apps/cms/README.md, "Decided rules"
 * (the audit export guards a leading `'` as the label download does), apps/cms/README.md's Audit log (filtered by who,
 * what, target, when and search; the search in the store and a POST body, never a URL), `list_audit_log`'s input in
 * packages/tools (an actor by kind or by id, an action, a target kind with an optional id, `from`, `query`), and the
 * time filter's own words ("Last 24 hours", "Last 7 days", "Last 30 days"):
 *
 * - For every list of cells, its CSV line ends in CRLF and an RFC 4180 reader reads it back as the cells, each that
 *   starts with `=`, `+`, `-`, `@`, a tab, a CR or `'` with a `'` in front.
 * - For every filter and search, the input names the actor kind for People, Agents, Screens or System and the actor's
 *   id for any other who; the action; the target kind, with its id only beside a kind; the start of the span the
 *   filter names, counted back from now; and the search when there is one; and nothing else.
 *
 * The reader is `@signforge/feeds`' `readCsv`, the one the label import uses; the model reads only the cells.
 *
 * Limits. A line is read under a header naming each column, with a first cell that is never blank.
 */
import { readCsv } from '@signforge/feeds';
import { oracleProperty } from '@tanstack/oracles';
import fc from 'fast-check';
import { auditInput, csvLine } from '../src/lib/audit';
import { nameArb } from './editors-labels-model';
import { checkAt, replaced } from './editors-shell-model';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 3, 12);

const historyArb = fc.record({
  cells: fc.array(nameArb, { minLength: 1, maxLength: 5 }),
  who: fc.constantFrom(undefined, '', 'people', 'agents', 'screens', 'system', 'usr_1'),
  what: fc.constantFrom(undefined, '', 'update_screen'),
  target: fc.constantFrom(undefined, '', 'screen', 'playlist'),
  targetId: fc.constantFrom(undefined, '', 'scr_1'),
  when: fc.constantFrom(undefined, 'day' as const, 'week' as const, 'month' as const),
  search: fc.constantFrom('', 'jun', 'jun@example.com'),
});
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;

/** The spans the time filter names: "Last 24 hours", "Last 7 days", "Last 30 days". */
const SPAN = { day: DAY, week: 7 * DAY, month: 30 * DAY };
const KINDS: Record<string, string> = { people: 'user', agents: 'agent', screens: 'device', system: 'system' };

/** What a spreadsheet would run as a formula, or the `'` it would hide: the first characters the export guards. */
const GUARDED = ['=', '+', '-', '@', '\t', '\r', "'"];

function model(h: History) {
  const cells = ['x', ...h.cells];
  const input: Record<string, unknown> = {};
  if (h.who) input.actor = KINDS[h.who] ? { kind: KINDS[h.who] } : { id: h.who };
  if (h.what) input.action = h.what;
  if (h.target) input.target = h.targetId ? { kind: h.target, id: h.targetId } : { kind: h.target };
  if (h.when) input.from = NOW - SPAN[h.when];
  if (h.search) input.query = h.search;
  return { line: { crlf: true, cells: cells.map((c) => (GUARDED.includes(c.charAt(0)) ? `'${c}` : c)) }, input };
}
type Owed = ReturnType<typeof model>;

function driver(h: History, observe: (checkpoint: string, value: unknown) => void) {
  try {
    const cells = ['x', ...h.cells];
    const line = csvLine(cells);
    const header = cells.map((_, i) => `c${i}`).join(',');
    observe('line', { crlf: line.endsWith('\r\n'), cells: readCsv(`${header}\r\n${line}`).rows[0] });
    observe('input', auditInput({ who: h.who, what: h.what, target: h.target, targetId: h.targetId, when: h.when }, h.search, NOW));
  } catch (error) {
    observe('threw', String(error));
  }
}

function reached(h: History): string[] {
  const states = [
    h.cells.some((c) => GUARDED.includes(c.charAt(0))) && 'a formula-led cell',
    h.cells.some((c) => /[",\r\n]/.test(c)) && 'a quoted cell',
    h.who === 'usr_1' && 'one actor',
    Boolean(h.target && h.targetId) && 'a target with its id',
    !h.target && Boolean(h.targetId) && 'an id without a target',
    h.when !== undefined && 'a time span',
  ];
  return states.filter((x) => typeof x === 'string');
}

const constructed = [
  { name: 'formulas', enters: ['a formula-led cell'], build: (g: History): History => ({ ...g, cells: ['-2+3', '\tx', "'=x", ...g.cells].slice(0, 5) }) },
  {
    name: 'quotes and line breaks',
    enters: ['a quoted cell'],
    build: (g: History): History => ({ ...g, cells: ['say "hi", x', 'a\r\nb', ...g.cells].slice(0, 5) }),
  },
  {
    name: 'one member, a screen, a week',
    enters: ['one actor', 'a target with its id', 'a time span'],
    build: (g: History): History => ({ ...g, who: 'usr_1', target: 'screen', targetId: 'scr_1', when: 'week' }),
  },
  { name: 'an id left from another kind', enters: ['an id without a target'], build: (g: History): History => ({ ...g, target: '', targetId: 'scr_1' }) },
];
const histories = {
  arbitrary: historyArb,
  runs: 300,
  fixedSeeds: [20261203],
  states: ['a formula-led cell', 'a quoted cell', 'one actor', 'a target with its id', 'an id without a target', 'a time span'],
  constructed,
};
const common = { histories, model, reached, driver };
oracleProperty({
  ...common,
  owns: ['src/lib/audit.ts#csvLine'],
  id: 'audit.csv-line',
  law: {
    statement:
      "For every list of cells, its CSV line ends in CRLF and an RFC 4180 reader reads it back as the cells, each that starts with =, +, -, @, a tab, a CR or ' with a ' in front.",
    authority:
      'src/lib/audit.ts csvLine comment (RFC 4180, CRLF, the formula guard); apps/cms/README.md "Decided rules" (a leading \' guarded as the label download guards it)',
    limits: 'Read under a header naming each column, after a first cell that is never blank.',
  },
  check: checkAt<Owed>('line', 'a CSV line reads back as its cells'),
  calibrations: [
    {
      name: 'a formula unguarded',
      law: 'a CSV line reads back as its cells',
      history: { constructed: 'formulas' },
      corrupt: (trace, h) => replaced('line', { crlf: true, cells: ['x', ...h.cells] })(trace),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/audit.ts#auditInput'],
  id: 'audit.filters',
  law: {
    statement:
      'For every filter and search, the input names the actor kind for People, Agents, Screens or System and the actor’s id for any other who; the action; the target kind, with its id only beside a kind; the start of the span the filter names, counted back from now; and the search when there is one; and nothing else.',
    authority:
      'apps/cms/README.md Audit log (filters: who, what, target, when, search; the search never in a URL); packages/tools list_audit_log input (actor by kind or id, action, target kind with an optional id, from, query); the time filter’s words (Last 24 hours, Last 7 days, Last 30 days)',
    limits: 'Filters as the page’s URL can carry them: the kinds and spans listed, one member id, two target kinds.',
  },
  check: checkAt<Owed>('input', 'the filters become the tool’s input'),
  calibrations: [
    {
      name: 'a week counted as a day',
      law: 'the filters become the tool’s input',
      history: { constructed: 'one member, a screen, a week' },
      corrupt: (trace, h) => replaced('input', { ...model(h).input, from: NOW - DAY })(trace),
    },
  ],
});
