/**
 * This oracle owns what ⌘K finds and offers (src/lib/command-menu.ts): the screens and groups a search lists, in
 * order; when the agent's row goes first; which item stays selected; and what a found screen or group offers. It is
 * checked on what `foundValues`, `asksFirst` with `askEntry`, `selectedItem` and `targetActions` return.
 *
 * ```ts
 * foundValues('0157', screens, groups)  // → the 0157 screens by name, then the groups named 0157: "Screen 2" before "Screen 10"
 * asksFirst('why are two screens behind', names)  // → true: a sentence, and no name is or starts with it
 * asksFirst('Lobby', names)             // → false: one word finds, never asks
 * selectedItem(selection, found, moved) // → the member's own pick stays; cmdk's pick among other results gives way to the first found
 * targetActions({ kind: 'screen', screen }, tools, checked)  // → Open, and what the role and the screen allow
 * ```
 *
 * Which comes first, `Front 01` or `Front 1`? Sorted as people read them, the numbers are equal, so the ids decide;
 * sorted as text, `0` comes before `1` and the id never matters.
 *
 * Two parts decide a search. The match: every word of the search is in the screen's name or one of its groups'
 * names, in any case. The order: names as people read them (numbers by value, case ignored), then ids.
 *
 * The laws, from #180 ("Typing 0157 lists the 0157 screens", "Search covers names and group names", "Sort screens by
 * name everywhere"), src/lib/targets.ts (`matchesQuery`, `byName`: "Screen 2" before "Screen 10", "then by id, so a
 * tie reads the same every time"), #270 and the comments of `readsAsSentence` and `asksFirst` (a sentence asks; "a
 * five-word screen name is found, not asked about"; review of #406), `selectedItem`'s comment, and `targetActions`'
 * comment with #181 and #253:
 *
 * - For every search over screens and groups, ⌘K lists the screens a search matches, then the groups whose name it
 *   matches, each in name order as people read it and then by id; a blank search lists nothing.
 * - For every typed text and listed names, the agent's row goes first exactly when the text reads as a sentence and
 *   no listed name is it or starts with it; the row asks the text, trimmed.
 * - For every selection, the selected item is the member's own pick when they moved to it, cmdk's pick when it was
 *   made among the items found now, and otherwise the first found, else the pick, else nothing.
 * - For every found screen and role, Open is always offered; Play a playlist here needs save_schedule_entry, Take
 *   over needs start_takeover and publish, Identify needs screen_command and a read since the menu opened, Restart
 *   needs that and a screen that can be reached; a revoked screen offers only Open; a group offers only its screens;
 *   each action is for the screen or group it was offered on.
 *
 * The model works from the history alone. Names come from a pool that holds numbers of different lengths, leading
 * zeros and case; typed texts come from the comments' own examples, each marked as a sentence or not by its source.
 *
 * Limits. Names are ASCII letters, digits, spaces and `-`, where reading order is plain. Typed texts are the
 * sources' examples and their neighbours: a two-word text ending in `?` is not in the pool. The order of a screen's
 * actions is not checked.
 */
import { oracleProperty } from '@tanstack/oracles';
import fc from 'fast-check';
import { askEntry, asksFirst, foundValues, selectedItem, targetActions, type ToolListing } from '../src/lib/command-menu';
import type { GroupView, ScreenView } from '../src/lib/screen-types';
import { screenView } from './editors-labels-model';
import { checkAt, replaced } from './editors-shell-model';

// `test` runs the random campaign at a pinned seed, so a run is repeatable; a nightly run sets ORACLE_SEED itself.
process.env.ORACLE_SEED ??= '20261204';

const NAMES = ['Screen 2', 'Screen 10', 'screen 3', '0157 Drive-thru L', '0157 Lobby', 'Deli', 'deli 2', 'Front 01', 'Front 1', 'Front-1'];
const GROUP_NAMES = ['North', 'Front of house', 'Drive-thrus 10', 'Drive-thrus 9', '0157'];
const SEARCHES = ['', '  ', '0157', 'front', 'FRONT 1', 'screen', 'deli 2', 'drive', 'thrus 9', 'x', 'house 0157', 'north screen'];
/**
 * Typed texts with whether their source says they read as a sentence: the comment's own examples ("why are two
 * screens behind", "show me what plays" ask; "pair a screen", "take over Bayside now" do not), a question of three
 * words or more, and one word with or without `?`.
 */
const TYPED: [text: string, sentence: boolean][] = [
  ['why are two screens behind', true],
  ['show me what plays', true],
  ['what plays now', true],
  ['  Which screens went quiet today?  ', true],
  ['is the lobby screen on?', true],
  ['pair a screen', false],
  ['take over Bayside now', false],
  ['0157', false],
  ['Lobby', false],
  ['why?', false],
  ['why', false],
];
const TOOLS = ['save_schedule_entry', 'start_takeover', 'publish', 'screen_command'];
const state = (kind: ScreenView['state']['kind'], reason: ScreenView['state']['reason'] = null): ScreenView['state'] => ({
  kind,
  reason,
  wakesAt: null,
  filesMissing: null,
});
/** What a screen is doing: two it cannot be reached in (unreachable, behind a publish) and three it can. */
const STATES = [state('online'), state('unreachable'), state('needs_you', 'behind'), state('needs_you', 'nothing_published'), state('asleep')];
const UNREACHABLE = [1, 2];

const historyArb = fc.record({
  screens: fc.uniqueArray(fc.record({ name: fc.constantFrom(...NAMES), groups: fc.array(fc.nat(GROUP_NAMES.length - 1), { maxLength: 2 }) }), {
    maxLength: 6,
    selector: (s) => s.name,
  }),
  groups: fc.uniqueArray(fc.nat(GROUP_NAMES.length - 1), { maxLength: 3 }),
  search: fc.constantFrom(...SEARCHES),
  typed: fc.nat(TYPED.length - 1),
  /** Names listed beside the found screens: none, the typed text's start, or another. */
  listed: fc.constantFrom('none', 'starts', 'other'),
  selection: fc.record({ pick: fc.option(fc.nat(5)), amongNow: fc.boolean(), moved: fc.boolean() }),
  target: fc.record({ group: fc.boolean(), tools: fc.subarray(TOOLS), checked: fc.boolean(), revoked: fc.boolean(), state: fc.nat(STATES.length - 1) }),
});
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;

/** Screen `i`'s id, and group `g`'s. */
const screenId = (i: number) => `scr_${i}`;
const groupId = (g: number) => `grp_${g}`;

/** Every word of the search, any case, in one of the texts. */
const matches = (search: string, texts: string[]) =>
  search
    .toLowerCase()
    .split(' ')
    .filter((w) => w)
    .every((w) => texts.some((t) => t.toLowerCase().includes(w)));

/** Names as people read them: runs of digits by value, the rest in lowercase, then ids. */
function readingOrder(a: { name: string; id: string }, b: { name: string; id: string }): number {
  const runs = (s: string) => s.toLowerCase().match(/\d+|\D+/g) ?? [];
  const x = runs(a.name);
  const y = runs(b.name);
  for (let k = 0; k < Math.min(x.length, y.length); k++) {
    const p = x[k] ?? '';
    const q = y[k] ?? '';
    const numbers = /^\d/.test(p) && /^\d/.test(q);
    if (numbers && Number(p) !== Number(q)) return Number(p) - Number(q);
    if (!numbers && p !== q) return p < q ? -1 : 1;
  }
  if (x.length !== y.length) return x.length - y.length;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The groups that exist: each a name and the screens in it. */
const groupsOf = (h: History) =>
  h.groups.map((g) => ({ id: groupId(g), name: GROUP_NAMES[g] ?? '', screenIds: h.screens.flatMap((s, i) => (s.groups.includes(g) ? [screenId(i)] : [])) }));

function found(h: History): string[] {
  if (!h.search.trim()) return [];
  const groups = groupsOf(h);
  const screens = h.screens
    .map((s, i) => ({ id: screenId(i), name: s.name }))
    .filter((s) => matches(h.search, [s.name, ...groups.filter((g) => g.screenIds.includes(s.id)).map((g) => g.name)]))
    .toSorted(readingOrder);
  return [
    ...screens.map((s) => `screen:${s.id}`),
    ...groups
      .filter((g) => matches(h.search, [g.name]))
      .toSorted(readingOrder)
      .map((g) => `group:${g.id}`),
  ];
}

const typedOf = (h: History) => TYPED[h.typed] ?? ['', false];
/** The names listed beside the typed text: one that is the text's start, one that is not, or none. */
const listedOf = (h: History) => {
  const text = typedOf(h)[0].trim();
  return h.listed === 'starts' ? [`${text} and more`.toUpperCase()] : h.listed === 'other' ? ['Kiosk'] : [];
};

/** The item the selection is, from the found items now. */
function selected(h: History, now: string[]) {
  const pick = h.selection.pick === null ? null : (now[h.selection.pick] ?? `screen:gone_${h.selection.pick}`);
  if (pick !== null && (h.selection.moved || h.selection.amongNow)) return pick;
  return now[0] ?? pick ?? '';
}

/** What a found screen or group offers, by kind. */
function offered(h: History): string[] {
  const t = h.target;
  // Each action is for the target it was offered on: the group, or the screen by id (and name, for a command's toast).
  if (t.group) return [`open-group ${GROUP_FOR_TARGET}`];
  if (t.revoked) return ['open-screen scr_t'];
  const has = (tool: string) => t.tools.includes(tool);
  const reach = !UNREACHABLE.includes(t.state);
  return [
    'open-screen scr_t',
    ...(has('save_schedule_entry') ? ['play-here scr_t'] : []),
    ...(has('start_takeover') && has('publish') ? ['take-over scr_t'] : []),
    ...(t.checked && has('screen_command') ? ['identify scr_t Target'] : []),
    ...(t.checked && has('screen_command') && reach ? ['restart scr_t Target'] : []),
  ].toSorted();
}

function model(h: History) {
  const [text, sentence] = typedOf(h);
  const first = sentence && h.listed !== 'starts';
  return {
    found: found(h),
    ask: { first, entry: { label: `Ask agent: ${text.trim()}`, question: text.trim(), id: first ? 'ask:typed' : 'ask:typed:last' } },
    selected: selected(h, found(h)),
    offered: offered(h),
  };
}
type Owed = ReturnType<typeof model>;

/** The group a group target is. */
const GROUP_FOR_TARGET = 'grp_t';
const toolListing = (name: string): ToolListing => ({ name, description: name, mutates: true });

function driver(h: History, observe: (checkpoint: string, value: unknown) => void) {
  try {
    const screens = h.screens.map((s, i) => screenView({ id: screenId(i), name: s.name, labels: {} }));
    const groups: GroupView[] = groupsOf(h).map((g) => ({ ...g, selector: null, version: 1, createdAt: 0, updatedAt: 0 }));
    const now = foundValues(h.search, screens, groups);
    observe('found', now);
    const [text] = typedOf(h);
    const first = asksFirst(text, listedOf(h));
    const entry = askEntry(text, first);
    observe('ask', { first, entry: { label: entry.label, question: entry.kind === 'ask' ? entry.question : undefined, id: entry.id } });
    // A pick the member made: one of the found items now, or one found by an earlier search ("gone").
    const pick = h.selection.pick === null ? null : (now[h.selection.pick] ?? `screen:gone_${h.selection.pick}`);
    const among = h.selection.amongNow ? JSON.stringify(now) : JSON.stringify(['screen:before']);
    observe('selected', selectedItem(pick === null ? null : { value: pick, among }, now, h.selection.moved));
    const t = h.target;
    const screen: ScreenView = {
      ...screenView({ id: 'scr_t', name: 'Target', labels: {} }),
      status: t.revoked ? 'revoked' : 'active',
      state: STATES[t.state] ?? state('online'),
    };
    const group: GroupView = { id: GROUP_FOR_TARGET, name: 'Group', screenIds: [], selector: null, version: 1, createdAt: 0, updatedAt: 0 };
    const target = t.group ? { kind: 'group' as const, group } : { kind: 'screen' as const, screen };
    const actions = targetActions(target, t.tools.map(toolListing), t.checked);
    observe(
      'offered',
      actions
        .map((a) =>
          a.kind === 'command' ? `${a.command} ${a.screenId} ${a.screenName}` : a.kind === 'open-group' ? `${a.kind} ${a.groupId}` : `${a.kind} ${a.screenId}`,
        )
        .toSorted(),
    );
  } catch (error) {
    observe('threw', String(error));
  }
}

function reached(h: History): string[] {
  const list = found(h);
  const names = h.screens.map((s) => s.name);
  const states = [
    names.includes('Front 01') && names.includes('Front 1') && matches(h.search, ['Front 01']) && 'a tie read as numbers',
    names.includes('Screen 2') &&
      names.includes('Screen 10') &&
      list.includes(`screen:${screenId(names.indexOf('Screen 10'))}`) &&
      list.includes(`screen:${screenId(names.indexOf('Screen 2'))}`) &&
      'numbers of different lengths',
    list.some((v) => v.startsWith('group:')) && list.some((v) => v.startsWith('screen:')) && 'screens and groups found',
    typedOf(h)[1] && h.listed === 'starts' && 'a sentence a name starts with',
    typedOf(h)[1] && h.listed !== 'starts' && 'a sentence asked first',
    h.selection.pick !== null && !h.selection.moved && !h.selection.amongNow && list.length > 0 && 'cmdk’s pick gives way',
    !h.target.group &&
      !h.target.revoked &&
      h.target.checked &&
      h.target.tools.includes('screen_command') &&
      UNREACHABLE.includes(h.target.state) &&
      'a screen that cannot restart',
  ];
  return states.filter((x) => typeof x === 'string');
}

const constructed = [
  {
    name: 'Front 01 and Front 1',
    enters: ['a tie read as numbers'],
    build: (g: History): History => ({
      ...g,
      search: 'front',
      screens: [
        { name: 'Front 1', groups: [] },
        { name: 'Front 01', groups: [] },
        { name: 'Front-1', groups: [] },
      ],
    }),
  },
  {
    name: 'Screen 10 and Screen 2 in a group 0157',
    enters: ['numbers of different lengths', 'screens and groups found'],
    build: (g: History): History => ({
      ...g,
      search: '0157',
      groups: [4],
      screens: [
        { name: 'Screen 10', groups: [4] },
        { name: 'Screen 2', groups: [4] },
        { name: 'screen 3', groups: [] },
      ],
    }),
  },
  {
    name: 'a sentence that is a screen’s name',
    enters: ['a sentence a name starts with'],
    build: (g: History): History => ({ ...g, typed: 0, listed: 'starts' }),
  },
  { name: 'a question asked', enters: ['a sentence asked first'], build: (g: History): History => ({ ...g, typed: 2, listed: 'other' }) },
  {
    name: 'a pick from an earlier search',
    enters: ['cmdk’s pick gives way'],
    build: (g: History): History => ({
      ...g,
      search: 'deli 2',
      screens: [{ name: 'deli 2', groups: [] }],
      selection: { pick: 3, amongNow: false, moved: false },
    }),
  },
  {
    name: 'an unreachable screen, checked',
    enters: ['a screen that cannot restart'],
    build: (g: History): History => ({ ...g, target: { group: false, tools: ['screen_command'], checked: true, revoked: false, state: 1 } }),
  },
];

const histories = {
  arbitrary: historyArb,
  runs: 300,
  fixedSeeds: [20261203],
  states: [
    'a tie read as numbers',
    'numbers of different lengths',
    'screens and groups found',
    'a sentence a name starts with',
    'a sentence asked first',
    'cmdk’s pick gives way',
    'a screen that cannot restart',
  ],
  constructed,
};
const SOURCE =
  '#180 (⌘K finds screens and groups; search covers names and group names; sort by name everywhere); src/lib/targets.ts matchesQuery and byName; #270 with readsAsSentence and asksFirst (review of #406); selectedItem comment; targetActions comment with #181 and #253';
const LIMITS =
  'Names are ASCII letters, digits, spaces and -. Typed texts are the sources’ examples; no two-word text ending in ?. The order of a screen’s actions is not checked.';
const common = { histories, model, reached, driver };
oracleProperty({
  ...common,
  owns: ['src/lib/command-menu.ts#foundValues', 'src/lib/targets.ts#findTargets'],
  id: 'command-menu.found',
  law: {
    statement:
      'For every search over screens and groups, ⌘K lists the screens a search matches, then the groups whose name it matches, each in name order as people read it and then by id; a blank search lists nothing.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: checkAt<Owed>('found', 'a search lists its screens and groups in reading order'),
  calibrations: [
    {
      name: 'names sorted as text',
      law: 'a search lists its screens and groups in reading order',
      history: { constructed: 'Screen 10 and Screen 2 in a group 0157' },
      corrupt: replaced('found', ['screen:scr_0', 'screen:scr_1', 'group:grp_4']),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/command-menu.ts#asksFirst', 'src/lib/command-menu.ts#askEntry'],
  id: 'command-menu.agent-first',
  law: {
    statement:
      'For every typed text and listed names, the agent’s row goes first exactly when the text reads as a sentence and no listed name is it or starts with it; the row asks the text, trimmed.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: checkAt<Owed>('ask', 'the agent’s row goes first for a sentence nothing listed matches'),
  calibrations: [
    {
      name: 'a screen name asked about',
      law: 'the agent’s row goes first for a sentence nothing listed matches',
      history: { constructed: 'a sentence that is a screen’s name' },
      corrupt: replaced('ask', {
        first: true,
        entry: { label: 'Ask agent: why are two screens behind', question: 'why are two screens behind', id: 'ask:typed' },
      }),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/command-menu.ts#selectedItem'],
  id: 'command-menu.selection',
  law: {
    statement:
      'For every selection, the selected item is the member’s own pick when they moved to it, cmdk’s pick when it was made among the items found now, and otherwise the first found, else the pick, else nothing.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: checkAt<Owed>('selected', 'a stale pick gives way to the first found'),
  calibrations: [
    {
      name: 'a stale pick kept',
      law: 'a stale pick gives way to the first found',
      history: { constructed: 'a pick from an earlier search' },
      corrupt: replaced('selected', 'screen:gone_3'),
    },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/lib/command-menu.ts#targetActions'],
  id: 'command-menu.target-actions',
  law: {
    statement:
      'For every found screen and role, Open is always offered; Play a playlist here needs save_schedule_entry, Take over needs start_takeover and publish, Identify needs screen_command and a read since the menu opened, Restart needs that and a screen that can be reached; a revoked screen offers only Open; a group offers only its screens; each action is for the screen or group it was offered on.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: checkAt<Owed>('offered', 'a screen offers what the role and the screen allow'),
  calibrations: [
    {
      name: 'restart offered to an unreachable screen',
      law: 'a screen offers what the role and the screen allow',
      history: { constructed: 'an unreachable screen, checked' },
      corrupt: replaced('offered', ['identify scr_t Target', 'open-screen scr_t', 'restart scr_t Target']),
    },
  ],
});
