/**
 * Finding screens and groups (#180): the order people read them in, a search over their names, and
 * how many screens a group reaches. The target picker, ⌘K and the Screens page share it. The tools
 * list both by id, which the Screens page's poll relies on, so they are sorted where they are shown.
 */
import { URGENCY } from './screen-status';
import type { StateKind } from './screen-types';

interface Named {
  id: string;
  name: string;
}
interface ScreenLike extends Named {
  lastSeenAt: number | null;
  state: { kind: StateKind };
}
interface GroupLike extends Named {
  screenIds: string[];
  /** A smart group's rule (#186): its `screenIds` are the screens it matched when the list was read. */
  selector?: object | null;
}

/**
 * Names as people read them ("Screen 2" before "Screen 10", case ignored), in English whatever the browser's locale,
 * so every list, browser and person sees one order (owner's decision, 2026-12-03, in the README).
 */
export const compareNames = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare;

/** By name as people read it, then by id, so a tie reads the same every time. */
export const byName = (a: Named, b: Named) => compareNames(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Text with case and accents set aside: "Café" reads as "cafe". */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Whether the query, trimmed, is part of one of the texts, case and accents aside, as every search does (README); an
 * empty query finds everything.
 */
export const finds = (query: string, texts: readonly string[]) => {
  const needle = fold(query.trim());
  return !needle || texts.some((t) => fold(t).includes(needle));
};

/** Whether every word of the query is in one of the texts, case and accents aside (README). An empty query matches. */
export const matchesQuery = (query: string, texts: string[]) => {
  const words = fold(query).split(/\s+/).filter(Boolean);
  const hay = texts.map(fold);
  return words.every((w) => hay.some((t) => t.includes(w)));
};

/** What a screen is found by: its name and its groups' names. */
export const screenKeywords = (screen: Named, groups: readonly GroupLike[]) => [
  screen.name,
  ...groups.filter((g) => g.screenIds.includes(screen.id)).map((g) => g.name),
];

/** What a query finds, by name: every screen (as "every" or "all"), the groups by name, the screens by name or group. */
export function findTargets<S extends ScreenLike, G extends GroupLike>(query: string, screens: readonly S[], groups: readonly G[]) {
  return {
    org: matchesQuery(query, ['Every screen', 'all']),
    groups: groups.filter((g) => matchesQuery(query, [g.name])).sort(byName),
    screens: screens.filter((s) => matchesQuery(query, screenKeywords(s, groups))).sort(byName),
  };
}

const NAMED = 3;

/**
 * "3 screens: 0142 Drive-thru L, 0157 Drive-thru R, 0157 Lobby promo": whom picking a group reaches. A smart group's
 * screens are the ones its rule matches now (#186); a takeover (`sentNow`) reaches those when sent, and keeps them.
 */
export function groupReach(group: GroupLike, screens: readonly Named[], sentNow = false): string {
  const members = screens.filter((s) => group.screenIds.includes(s.id)).sort(byName);
  const rule = Boolean(group.selector);
  if (!members.length) return rule ? 'Its rule matches no screen now' : 'No screens in it yet';
  const named = members
    .slice(0, NAMED)
    .map((s) => s.name)
    .join(', ');
  const more = members.length > NAMED ? ` and ${members.length - NAMED} more` : '';
  const n = `${members.length} ${members.length === 1 ? 'screen' : 'screens'}`;
  const lead = !rule ? n : sentNow ? `Reaches ${members.length === 1 ? 'this screen' : `these ${n}`} now` : `Its rule matches ${n} now`;
  return `${lead}: ${named}${more}`;
}

/** The names of the screens with these ids, by name, as a list of them reads; an id no screen has is named by itself. */
export const namesOf = (ids: readonly string[], screens: readonly Named[]) =>
  ids
    .map((id) => screens.find((s) => s.id === id) ?? { id, name: id })
    .sort(byName)
    .map((s) => s.name);

type Compare = (a: ScreenLike, b: ScreenLike) => number;
const NAME: Compare = () => 0;
// Most urgent first, as the rollup ranks them; asleep is on purpose, so it is last.
const STATUS: Compare = (a, b) => URGENCY.indexOf(a.state.kind) - URGENCY.indexOf(b.state.kind);
// Most recently heard first, as the column's "ago" reads up; never heard from last. Two never heard from tie (NaN).
const HEARD: Compare = (a, b) => (b.lastSeenAt ?? Number.NEGATIVE_INFINITY) - (a.lastSeenAt ?? Number.NEGATIVE_INFINITY) || 0;

/** The Screens page's sorts: a column, and `-` before it for the other way. */
const SORTS = {
  name: { order: NAME, desc: false },
  '-name': { order: NAME, desc: true },
  status: { order: STATUS, desc: false },
  '-status': { order: STATUS, desc: true },
  heard: { order: HEARD, desc: false },
  '-heard': { order: HEARD, desc: true },
} satisfies Record<string, { order: Compare; desc: boolean }>;
export type ScreenSort = keyof typeof SORTS;

/** Whether a value read from the URL is a sort. */
export const isScreenSort = (v: unknown): v is ScreenSort => typeof v === 'string' && Object.hasOwn(SORTS, v);

/** The screens in a sort's order, by name within it; the other way reverses the whole order. */
export function sortScreens<S extends ScreenLike>(screens: readonly S[], sort: ScreenSort): S[] {
  const { order, desc } = SORTS[sort];
  const sorted = [...screens].sort((a, b) => order(a, b) || byName(a, b));
  return desc ? sorted.reverse() : sorted;
}
