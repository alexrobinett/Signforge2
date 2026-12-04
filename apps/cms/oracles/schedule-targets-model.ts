/**
 * Finding and ordering screens and groups, as #180, #186, #181 and the CMS README's Decided rules state it, written from them
 * and not from `src/`: a search over names, name order as people read it, the sorts of the Screens table, and whom a
 * group or an entry reaches. No clock, no randomness, and no `Intl`.
 */

/** A text with case and accents set aside: "Café" reads as "cafe" (README, Decided rules: One name order, Search). */
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Every word of the query is in one of the texts, case and accents aside; an empty query matches. */
function matches(query: string, texts: readonly string[]): boolean {
  const lower = texts.map(plain);
  return plain(query)
    .split(/\s+/)
    .filter((w) => w !== '')
    .every((w) => lower.some((t) => t.includes(w)));
}

/** A name with case set aside. */
const fold = (name: string) => name.toLowerCase();
const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';

/**
 * Name order as people read it, one English order whatever the locale (README, Decided rules: One name order, Search): character by
 * character with case aside, a run of digits by its value ("Screen 2" before "Screen 10"); of names that read alike,
 * the lower id. So `i 2` and `I 2` read alike, as English reads them and Turkish does not. Only names of a word and a
 * number are generated, so no other kind of character meets a letter or a digit.
 */
function nameOrder(a: { id: string; name: string }, b: { id: string; name: string }): number {
  const x = fold(a.name);
  const y = fold(b.name);
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (isDigit(x[i]) && isDigit(y[j])) {
      let m = i;
      let n = j;
      while (isDigit(x[m])) m++;
      while (isDigit(y[n])) n++;
      const diff = Number(x.slice(i, m)) - Number(y.slice(j, n));
      if (diff) return diff;
      i = m;
      j = n;
      continue;
    }
    const diff = x.charCodeAt(i) - y.charCodeAt(j);
    if (diff) return diff;
    i++;
    j++;
  }
  return x.length - i - (y.length - j) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const byName = <T extends { id: string; name: string }>(list: readonly T[]) => list.toSorted(nameOrder);

/** A screen as the Screens table and the pickers read it. */
export interface Screen {
  id: string;
  name: string;
  lastSeenAt: number | null;
  kind: 'online' | 'updating' | 'asleep' | 'unreachable' | 'needs_you';
}

export interface Group {
  id: string;
  name: string;
  screenIds: readonly string[];
  /** A smart group, whose screens are those its rule matched when the list was read. */
  smart: boolean;
}

/**
 * What a query finds (#180): every screen when every word is in "Every screen" or "all"; the groups by their name; the
 * screens by their name or the names of their groups. Each list in name order.
 */
export function found(query: string, screens: readonly Screen[], groups: readonly Group[]) {
  return {
    org: matches(query, ['Every screen', 'all']),
    groups: byName(groups.filter((g) => matches(query, [g.name]))).map((g) => g.id),
    screens: byName(screens.filter((s) => matches(query, [s.name, ...groups.filter((g) => g.screenIds.includes(s.id)).map((g) => g.name)]))).map((s) => s.id),
  };
}

/** Most urgent first; asleep is on purpose, so last (`URGENCY`). */
const URGENT = ['needs_you', 'unreachable', 'updating', 'online', 'asleep'];

/** The Screens table's order for a sort: by its column, then by name; `-` reverses the whole order. */
export function sorted(screens: readonly Screen[], sort: string): string[] {
  const column = sort.replace(/^-/, '');
  const key = (s: Screen) => (column === 'status' ? URGENT.indexOf(s.kind) : column === 'heard' ? -(s.lastSeenAt ?? Number.NEGATIVE_INFINITY) : 0);
  const order = screens.toSorted((a, b) => (key(a) === key(b) ? nameOrder(a, b) : key(a) < key(b) ? -1 : 1)).map((s) => s.id);
  return sort.startsWith('-') ? order.reverse() : order;
}

/**
 * Whom picking a group reaches, in words (`groupReach`, #186): its screens among those listed, how many, and the first
 * three by name. "3 screens: A, B, C" for a listed group, "Its rule matches 2 screens now: …" for a smart one, "Reaches
 * these 2 screens now: …" (or "this screen") for a smart one a takeover is sent to now; past three, " and N more".
 */
export function reachWords(group: Group, screens: readonly Screen[], sentNow: boolean): string {
  const members = byName(screens.filter((s) => group.screenIds.includes(s.id)));
  if (!members.length) return group.smart ? 'Its rule matches no screen now' : 'No screens in it yet';
  const n = members.length === 1 ? '1 screen' : `${members.length} screens`;
  const lead = !group.smart ? n : sentNow ? `Reaches ${members.length === 1 ? 'this screen' : `these ${n}`} now` : `Its rule matches ${n} now`;
  const more = members.length > 3 ? ` and ${members.length - 3} more` : '';
  return `${lead}: ${members
    .slice(0, 3)
    .map((s) => s.name)
    .join(', ')}${more}`;
}

/** The names of the screens with these ids in name order; an id no screen has is named by itself (`namesOf`). */
export const namesFor = (ids: readonly string[], screens: readonly Screen[]) =>
  byName(ids.map((id) => screens.find((s) => s.id === id) ?? { id, name: id })).map((s) => s.name);

/** How an entry reaches one screen (#181, "Scheduled here"): this screen, via one of its groups, every screen, or not at all. */
export function reachedHow(
  e: { target: 'org' | 'group' | 'screen'; groupId: string | null; screenId: string | null },
  screenId: string,
  groups: readonly Group[],
) {
  if (e.target === 'org') return 'Every screen';
  if (e.target === 'screen') return e.screenId === screenId ? 'This screen' : undefined;
  const group = groups.find((g) => g.id === e.groupId);
  return group?.screenIds.includes(screenId) ? `Via group ${group.name}` : undefined;
}
