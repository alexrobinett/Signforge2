/**
 * This oracle owns the playlist editor's drafts (src/state/playlist-editor.ts): what a page shows after each edit, and
 * what reaches the server. It is checked on the draft each playlist shows and on what `save_playlist` holds after
 * every step. It owns `createPlaylistEditorSlice`'s edits, Undo and saves.
 *
 * ```ts
 * removeSpotFromPlaylist(org, a, 2, 's3') // → the order without its third spot, and a toast whose Undo puts s3 back at 2
 * undo()                                   // → s3 back at its place in the order as it is by then; nothing once another playlist is edited
 * moveSpotByButton(org, a, 1, 0, 's2')     // → s2 first, and "s2, 1 of 3" said
 * (one second after the last edit)         // → save_playlist holds the order shown, sent with the version it builds on
 * editPlaylist(org, b, …)                  // → a's edit still waiting is saved first
 * editPlaylist(org, a, (d) => ({ ...d, transition: { type: 'fade', ms: 0 } }))  // → shown, and not sent until it is edited again
 * ```
 *
 * What does Undo do after the order has changed under it? Remove `s3` at 2 from `s1 s2 s3`, move `s2` to the front,
 * then Undo: `s3` goes back at 2 of `s2 s1`, giving `s2 s1 s3`. The edit made since stays.
 *
 * Two parts decide what is kept. The draft: each playlist's order, name and transition as edited, which the page
 * shows at once. The save: a draft is sent a second after its last edit, on Publish, or when another playlist is edited, with the version the
 * last save returned as `ifVersion`; a server refuses any other version, so a save that builds on the wrong version
 * is lost.
 *
 * The laws, from the module comment of src/state/playlist-editor.ts ("Every edit… changes the draft here at once";
 * the save "waits a second after the last edit and sends the whole order with the version the editor opened with as
 * ifVersion"; "a draft waiting to be saved is sent before another playlist is edited"; "A removed spot can be put back
 * from the toast"), `unsaveable` ("no name, or a transition length a screen would refuse": 1 to 10,000 ms in the
 * contract's validate.ts), the comments on `removeSpotFromPlaylist`'s Undo ("Back at its place in the order as it is by then,
 * so what was done since stays; only while this playlist is open"), `moveSpotByButton` and `moved`, and
 * docs/research/cms-ux.md:
 *
 * - For every run of adds, removes, moves by drag, by button or by index, renames, transition changes, Undos, waits
 *   and Publishes on two playlists, each playlist shows its order, name and transition with every edit applied in
 *   turn, an Undo putting its spot back at its index, or at the end when the order is shorter, and doing nothing once
 *   another playlist was edited.
 * - For every such run, after each step the server holds each playlist's order, name (trimmed) and transition as they
 *   stood at its last save: a second after its last edit, at its Publish, or when another playlist was edited; a
 *   draft with no name, or a transition length a screen refuses, is not sent until it is edited again; and no save
 *   is refused.
 * - A move by button says where the spot went, "name, position of count", and keeps focus on the button pressed, or
 *   on the other one where the spot reached an end; a remove says "Removed name".
 *
 * The model keeps each playlist's draft, the playlist edited last, each toast's spot and index, and what each save
 * sent. The driver runs the real app store with a TanStack router on a memory history in one org, a Query
 * cache holding both playlists, and a fake `save_playlist` that keeps each playlist's order and version and refuses
 * a stale `ifVersion` as the server does.
 *
 * Limits. The server answers at once and refuses only a stale version, so a refused save, a deleted playlist and a
 * second tab are not reached. Undo is pressed at most once per toast. The stage, creating and deleting playlists, and
 * Reload are not reached.
 */
// Oracles' controlled clock is no React hook, though Biome's hook rule reads any `use…` call as one.
import { type Observation, oracleProperty, useOracleClock as controlledClock } from '@tanstack/oracles';
import { QueryClient } from '@tanstack/react-query';
import fc from 'fast-check';
import { vi } from 'vitest';
import type { Transition } from '@signforge/contract';
import type { PlaylistView } from '../src/lib/playlists';
import { playlistQuery } from '../src/queries/playlists';
import { createAppStore } from '../src/state/store';
import { shown } from '../src/state/versioned-draft';
import { checkAll, ORG, settle, shell } from './editors-shell-model';

// The page's server functions and the tab's org header need a running app; the store reaches neither here.
vi.mock('~/lib/tab-org', () => ({ tabOrgHeaders: async () => ({}) }));
vi.mock('~/server/playlists.functions', () => ({ getPlaylists: vi.fn(), getPlaylist: vi.fn() }));
vi.mock('~/server/spots.functions', () => ({ getBrandKits: vi.fn(), getSpot: vi.fn(), getSpotPreview: vi.fn(), getSpots: vi.fn(), getTemplates: vi.fn() }));
vi.mock('~/server/assets.functions', () => ({ getAssets: vi.fn() }));
// The Worker's bindings, which the store's server modules import and never reach here.
vi.mock('cloudflare:workers', () => ({ env: {} }));
/** The toasts sonner was asked for, with each Undo. */
const toasts: { message: string; undo: () => void }[] = [];
vi.mock('sonner', () => ({
  toast: (message: string, opts: { action: { onClick: () => void } }) => toasts.push({ message, undo: opts.action.onClick }),
}));

// `test` runs the random campaign at a pinned seed, so a run is repeatable; a nightly run sets ORACLE_SEED itself.
process.env.ORACLE_SEED ??= '20261204';

const SPOTS = ['s1', 's2', 's3', 's4'];
const PLAYLISTS = { a: 'pls_a', b: 'pls_b' } as const;
type Which = keyof typeof PLAYLISTS;

/** Transitions by index: the first three a screen plays, the last two a length it refuses (1 to 10,000 ms). */
const TRANSITIONS: Transition[] = [
  { type: 'cut' },
  { type: 'fade', ms: 500 },
  { type: 'crossfade', ms: 10_000 },
  { type: 'fade', ms: 0 },
  { type: 'crossfade', ms: 10_001 },
];
const NAMES = ['Morning', ' Lunch ', '', '  '];

const which = fc.constantFrom<Which>('a', 'b');
const at = fc.nat(4);
const actionArb = fc.oneof(
  fc.record({ kind: fc.constant('add' as const), p: which, spot: fc.constantFrom(...SPOTS) }),
  fc.record({ kind: fc.constant('remove' as const), p: which, at }),
  fc.record({ kind: fc.constant('move' as const), p: which, from: at, to: at }),
  fc.record({ kind: fc.constant('button' as const), p: which, at, up: fc.boolean() }),
  fc.record({ kind: fc.constant('drag' as const), p: which, from: at, to: at }),
  fc.record({ kind: fc.constant('undo' as const), toast: fc.nat(5) }),
  fc.record({ kind: fc.constant('wait' as const) }),
  fc.record({ kind: fc.constant('publish' as const), p: which }),
  fc.record({ kind: fc.constant('rename' as const), p: which, name: fc.constantFrom(...NAMES) }),
  fc.record({ kind: fc.constant('transition' as const), p: which, t: fc.nat(TRANSITIONS.length - 1) }),
);
const historyArb = fc.record({
  a: fc.array(fc.constantFrom(...SPOTS), { maxLength: 4 }),
  b: fc.array(fc.constantFrom(...SPOTS), { maxLength: 3 }),
  actions: fc.array(actionArb, { maxLength: 12 }),
});
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;
type Action = History['actions'][number];

/** What one step does to the orders, as the laws state it; also what makes a step legal. */
interface Edits {
  orders: Record<Which, string[]>;
  /** Each draft's name as typed and its transition, by index. */
  meta: Record<Which, { name: string; t: number }>;
  /** The playlist edited last: an Undo acts only while it is its toast's. */
  open: Which | null;
  toasts: { p: Which; spot: string; index: number; used: boolean }[];
}

/**
 * The order change a step makes, or null for a step the page cannot take: an index past the order, a button that
 * is disabled at its end, an Undo of a toast that is not there or was pressed.
 */
function change(e: Edits, a: Action): { p: Which; order: string[]; toast?: Edits['toasts'][number]; meta?: Edits['meta'][Which] } | null | 'no edit' {
  if (a.kind === 'wait' || a.kind === 'publish') return 'no edit';
  if (a.kind === 'rename') return { p: a.p, order: e.orders[a.p], meta: { ...e.meta[a.p], name: a.name } };
  if (a.kind === 'transition') return { p: a.p, order: e.orders[a.p], meta: { ...e.meta[a.p], t: a.t } };
  if (a.kind === 'undo') {
    const t = e.toasts[a.toast];
    if (!t || t.used) return null;
    if (e.open !== t.p) return 'no edit';
    const order = e.orders[t.p];
    return { p: t.p, order: order.toSpliced(Math.min(t.index, order.length), 0, t.spot) };
  }
  const order = e.orders[a.p];
  if (a.kind === 'add') return { p: a.p, order: [...order, a.spot] };
  if (a.kind === 'remove') {
    const spot = order[a.at];
    return spot === undefined ? null : { p: a.p, order: order.toSpliced(a.at, 1), toast: { p: a.p, spot, index: a.at, used: false } };
  }
  const from = a.kind === 'button' ? a.at : a.from;
  const to = a.kind === 'button' ? a.at + (a.up ? -1 : 1) : a.to;
  const spot = order[from];
  if (spot === undefined || to < 0 || to >= order.length) return null;
  // A drop where it was picked up is no edit.
  if (a.kind === 'drag' && from === to) return 'no edit';
  return { p: a.p, order: order.toSpliced(from, 1).toSpliced(to, 0, spot) };
}

/** Steps one action; a step the page cannot take leaves everything as it was. */
function apply(e: Edits, a: Action): Edits {
  const c = change(e, a);
  if (c === null) return e;
  if (c === 'no edit') return a.kind === 'undo' ? { ...e, toasts: e.toasts.map((t, i) => (i === a.toast ? { ...t, used: true } : t)) } : e;
  const used = a.kind === 'undo' ? e.toasts.map((t, i) => (i === a.toast ? { ...t, used: true } : t)) : e.toasts;
  return {
    orders: { ...e.orders, [c.p]: c.order },
    meta: c.meta ? { ...e.meta, [c.p]: c.meta } : e.meta,
    open: c.p,
    toasts: c.toast ? [...used, c.toast] : used,
  };
}

/** Each playlist starts named by its id, with a cut. */
const START_META: Edits['meta'] = { a: { name: 'pls_a', t: 0 }, b: { name: 'pls_b', t: 0 } };

/** A playlist as the page shows its draft and the server holds it. */
const drafted = (e: Edits, q: Which) => ({ spotIds: e.orders[q], name: e.meta[q].name, transition: TRANSITIONS[e.meta[q].t] });

/** The legal run: each step the page could take, as a person can only press what is there. */
function resolve(h: History): History {
  let e: Edits = { orders: { a: h.a, b: h.b }, meta: START_META, open: null, toasts: [] };
  const actions: Action[] = [];
  for (const a of h.actions) {
    if (change(e, a) === null) continue;
    actions.push(a);
    e = apply(e, a);
  }
  return { ...h, actions };
}

/**
 * What the page shows and the server holds after each step. A playlist's draft waits to be saved from its first
 * edit after its last save; it is sent a second after (a wait), at its Publish, or when another playlist is edited.
 */
function model(h: History) {
  let e: Edits = { orders: { a: h.a, b: h.b }, meta: START_META, open: null, toasts: [] };
  const server: Record<Which, unknown> = { a: { ...drafted(e, 'a') }, b: { ...drafted(e, 'b') } };
  const waiting: Record<Which, boolean> = { a: false, b: false };
  /**
   * A waiting draft's save: it reaches the server, its name trimmed, unless the server would refuse it (no name, or
   * a transition length a screen refuses); then it is held, unsent, until it is edited again.
   */
  const send = (q: Which) => {
    if (!waiting[q]) return;
    waiting[q] = false;
    const { name, t } = e.meta[q];
    if (name.trim() && t < 3) server[q] = { ...drafted(e, q), name: name.trim() };
  };
  const owed = new Map<string, unknown>();
  h.actions.forEach((a, i) => {
    const c = change(e, a);
    if (c !== null && c !== 'no edit') {
      for (const q of ['a', 'b'] as const) if (q !== c.p) send(q);
      waiting[c.p] = true;
    }
    e = apply(e, a);
    if (a.kind === 'wait') for (const q of ['a', 'b'] as const) send(q);
    if (a.kind === 'publish') send(a.p);
    owed.set(`shown ${i}`, { a: drafted(e, 'a'), b: drafted(e, 'b') });
    owed.set(`server ${i}`, { ...server });
    if (a.kind === 'button' && c !== null && c !== 'no edit') {
      const to = a.at + (a.up ? -1 : 1);
      const count = e.orders[a.p].length;
      owed.set(`said ${i}`, `${e.orders[a.p][to]}, ${to + 1} of ${count}`);
      // Focus stays on the button pressed, unless the spot reached that end, where it is disabled: then the other.
      owed.set(`focus ${i}`, to === 0 ? 'down' : to === count - 1 ? 'up' : a.up ? 'up' : 'down');
    }
    if (a.kind === 'remove' && c !== null && c !== 'no edit' && c.toast) owed.set(`said ${i}`, `Removed ${c.toast.spot}`);
  });
  return owed;
}

const playlistView = (id: string, version: number, spotIds: string[]): PlaylistView => ({
  id,
  name: id,
  transition: { type: 'cut' },
  spotIds,
  version,
  isDefault: false,
  published: false,
  draftChanged: true,
  publishedSpotCount: 0,
  publishedAt: null,
  createdAt: 0,
  updatedAt: 0,
});

async function driver(h: History, observe: (checkpoint: string, value: unknown) => void) {
  const clock = controlledClock();
  toasts.length = 0;
  // The server: each playlist's order and version; a save at another version is refused as stale.
  const held: Record<string, { version: number; spotIds: string[]; name: string; transition: Transition }> = {
    pls_a: { version: 1, spotIds: h.a, name: 'pls_a', transition: { type: 'cut' } },
    pls_b: { version: 1, spotIds: h.b, name: 'pls_b', transition: { type: 'cut' } },
  };
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const input: unknown = JSON.parse(init.body);
    if (typeof input !== 'object' || input === null || !('playlistId' in input) || typeof input.playlistId !== 'string')
      return new Response('{}', { status: 400 });
    const now = held[input.playlistId];
    if (!now || !('ifVersion' in input) || input.ifVersion !== now.version)
      return new Response(JSON.stringify({ error: 'conflict', message: 'stale', details: { version: now?.version ?? 0 } }), { status: 409 });
    const spotIds = 'spotIds' in input && Array.isArray(input.spotIds) ? input.spotIds.filter((s): s is string => typeof s === 'string') : now.spotIds;
    const name = 'name' in input && typeof input.name === 'string' ? input.name : now.name;
    const sent = 'transition' in input ? JSON.stringify(input.transition) : undefined;
    // A transition is kept as one of the history's, so a wrong one shows; one that is none of them is kept as sent.
    const transition = TRANSITIONS.find((t) => JSON.stringify(t) === sent) ?? now.transition;
    held[input.playlistId] = { version: now.version + 1, spotIds, name, transition };
    return new Response(JSON.stringify({ playlist: { ...playlistView(input.playlistId, now.version + 1, spotIds), name, transition } }));
  });
  try {
    const queryClient = new QueryClient();
    const store = createAppStore({ router: await shell('/playlists'), queryClient });
    for (const [p, ids] of [
      ['pls_a', h.a],
      ['pls_b', h.b],
    ] as const)
      queryClient.setQueryData(playlistQuery(ORG, p).queryKey, playlistView(p, 1, ids));
    const showing = (p: string) => {
      const cached = queryClient.getQueryData(playlistQuery(ORG, p).queryKey);
      if (!cached) return undefined;
      const { spotIds, name, transition } = shown(store.getState().playlistEditor.drafts[p], cached.version) ?? cached;
      return { spotIds, name, transition };
    };
    for (const [i, a] of h.actions.entries()) {
      const s = store.getState();
      const toastsBefore = toasts.length;
      if (a.kind === 'add') s.addSpotToPlaylist(ORG, PLAYLISTS[a.p], a.spot);
      else if (a.kind === 'remove') s.removeSpotFromPlaylist(ORG, PLAYLISTS[a.p], a.at, showing(PLAYLISTS[a.p])?.spotIds[a.at] ?? '');
      else if (a.kind === 'move') s.moveSpotInPlaylist(ORG, PLAYLISTS[a.p], a.from, a.to);
      else if (a.kind === 'button') s.moveSpotByButton(ORG, PLAYLISTS[a.p], a.at, a.at + (a.up ? -1 : 1), showing(PLAYLISTS[a.p])?.spotIds[a.at] ?? '');
      else if (a.kind === 'drag') {
        s.startDragSpot(a.from);
        store.getState().dropSpot(ORG, PLAYLISTS[a.p], a.to);
      } else if (a.kind === 'undo') toasts[a.toast]?.undo();
      else if (a.kind === 'rename') s.editPlaylist(ORG, PLAYLISTS[a.p], (d) => ({ ...d, name: a.name }));
      else if (a.kind === 'transition') s.editPlaylist(ORG, PLAYLISTS[a.p], (d) => ({ ...d, transition: TRANSITIONS[a.t] ?? d.transition }));
      else if (a.kind === 'wait') await vi.advanceTimersByTimeAsync(1000);
      else await s.savePlaylistDraft(PLAYLISTS[a.p]);
      await settle();
      observe(`shown ${i}`, { a: showing('pls_a'), b: showing('pls_b') });
      const holds = (p: string) => held[p] && { spotIds: held[p].spotIds, name: held[p].name, transition: held[p].transition };
      observe(`server ${i}`, { a: holds('pls_a'), b: holds('pls_b') });
      if (a.kind === 'button') {
        observe(`said ${i}`, store.getState().playlistEditor.moved);
        observe(`focus ${i}`, store.getState().playlistEditor.focusAfterMove?.button);
      }
      if (a.kind === 'remove' && toasts.length > toastsBefore) observe(`said ${i}`, toasts.at(-1)?.message);
    }
  } catch (error) {
    observe('threw', String(error));
  } finally {
    vi.unstubAllGlobals();
    clock.release();
  }
}

function reached(h: History): string[] {
  let e: Edits = { orders: { a: h.a, b: h.b }, meta: START_META, open: null, toasts: [] };
  const states = new Set<string>();
  for (const a of h.actions) {
    const c = change(e, a);
    const t = a.kind === 'undo' ? e.toasts[a.toast] : undefined;
    if (t) states.add(e.open !== t.p ? 'an undo after another playlist' : t.index > e.orders[t.p].length ? 'an undo past the end' : 'an undo');
    if (a.kind !== 'wait' && a.kind !== 'publish' && a.kind !== 'undo' && c !== null && c !== 'no edit' && e.open !== null && e.open !== c.p)
      states.add('another playlist edited');
    if (a.kind === 'button' && c !== null && c !== 'no edit') states.add('a move by button');
    if (a.kind === 'wait') states.add('a wait');
    const invalid = (q: Which) => !e.meta[q].name.trim() || e.meta[q].t >= 3;
    if (a.kind === 'wait' && (invalid('a') || invalid('b'))) states.add('a draft held back');
    if (a.kind === 'wait' && (['a', 'b'] as const).some((q) => !invalid(q) && e.meta[q].name !== e.meta[q].name.trim())) states.add('a padded name saved');
    e = apply(e, a);
  }
  return [...states];
}

const act = {
  remove: (p: Which, i: number): Action => ({ kind: 'remove', p, at: i }),
  move: (p: Which, from: number, to: number): Action => ({ kind: 'move', p, from, to }),
  add: (p: Which, spot: string): Action => ({ kind: 'add', p, spot }),
  undo: (toast: number): Action => ({ kind: 'undo', toast }),
  wait: (): Action => ({ kind: 'wait' }),
  button: (p: Which, i: number, up: boolean): Action => ({ kind: 'button', p, at: i, up }),
  rename: (p: Which, name: string): Action => ({ kind: 'rename', p, name }),
  transition: (p: Which, t: number): Action => ({ kind: 'transition', p, t }),
};
const constructed = [
  {
    name: 'undo after a move',
    enters: ['an undo'],
    build: (g: History): History => ({
      ...g,
      a: ['s1', 's2', 's3'],
      actions: [act.remove('a', 2), act.move('a', 1, 0), act.undo(0), ...g.actions].slice(0, 12),
    }),
  },
  {
    name: 'undo after the order got shorter',
    enters: ['an undo past the end'],
    build: (g: History): History => ({
      ...g,
      a: ['s1', 's2', 's3'],
      actions: [act.remove('a', 2), act.remove('a', 0), act.undo(0), ...g.actions].slice(0, 12),
    }),
  },
  {
    name: 'undo after editing the other playlist',
    enters: ['an undo after another playlist', 'another playlist edited'],
    build: (g: History): History => ({ ...g, a: ['s1', 's2'], actions: [act.remove('a', 0), act.add('b', 's4'), act.undo(0), ...g.actions].slice(0, 12) }),
  },
  {
    name: 'a waiting edit saved when the other playlist is edited',
    enters: ['another playlist edited', 'a wait'],
    build: (g: History): History => ({ ...g, a: ['s1', 's2'], actions: [act.move('a', 0, 1), act.add('b', 's3'), act.wait(), ...g.actions].slice(0, 12) }),
  },
  {
    name: 'a move by button',
    enters: ['a move by button'],
    build: (g: History): History => ({ ...g, a: ['s1', 's2', 's3'], actions: [act.button('a', 1, true), ...g.actions].slice(0, 12) }),
  },
  {
    name: 'a fade too long held back, then fixed',
    enters: ['a draft held back', 'a wait'],
    build: (g: History): History => ({ ...g, actions: [act.transition('a', 4), act.wait(), act.transition('a', 1), act.wait(), ...g.actions].slice(0, 12) }),
  },
  {
    name: 'a name cleared, then typed with spaces',
    enters: ['a draft held back', 'a padded name saved', 'a wait'],
    build: (g: History): History => ({ ...g, actions: [act.rename('b', '  '), act.wait(), act.rename('b', ' Lunch '), act.wait(), ...g.actions].slice(0, 12) }),
  },
];

const histories = {
  arbitrary: historyArb,
  runs: 100,
  fixedSeeds: [20261203],
  states: [
    'an undo',
    'an undo past the end',
    'an undo after another playlist',
    'another playlist edited',
    'a move by button',
    'a wait',
    'a draft held back',
    'a padded name saved',
  ],
  constructed,
};
const SOURCE =
  'src/state/playlist-editor.ts module comment (edits change the draft at once; the save waits a second, sends the whole order with ifVersion; a waiting draft is sent before another playlist is edited; a removed spot can be put back from the toast), removeSpotFromPlaylist’s Undo comment, moveSpotByButton and moved; docs/research/cms-ux.md';
const LIMITS =
  'One org, two playlists, a server that answers at once and refuses only a stale ifVersion. Each toast’s Undo at most once. The stage, creating and deleting playlists, and Reload are not reached.';
const common = { histories, resolve, model, reached, driver };
const shiftShown = (trace: readonly Observation[]) => {
  const i = trace.findIndex((o) => o.checkpoint.startsWith('shown '));
  return i < 0 ? undefined : trace.map((o, j) => (j === i ? { ...o, value: { shifted: o.value } } : o));
};

oracleProperty({
  ...common,
  owns: ['src/state/playlist-editor.ts#createPlaylistEditorSlice', 'src/state/playlist-editor.ts#moved'],
  id: 'playlist-editor.order-shown',
  law: {
    statement:
      'For every run of adds, removes, moves by drag, by button or by index, renames, transition changes, Undos, waits and Publishes on two playlists, each playlist shows its order, name and transition with every edit applied in turn, an Undo putting its spot back at its index, or at the end when the order is shorter, and doing nothing once another playlist was edited; a move by button says “name, position of count” and keeps focus on the button pressed, or the other one at an end; a remove says “Removed name”.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: checkAll(['shown', 'said', 'focus'], 'each playlist shows its edits'),
  calibrations: [
    { name: 'an order shown one step late', law: 'each playlist shows its edits', history: { constructed: 'undo after a move' }, corrupt: shiftShown },
  ],
});

oracleProperty({
  ...common,
  owns: ['src/state/playlist-editor.ts#createPlaylistEditorSlice'],
  id: 'playlist-editor.order-saved',
  law: {
    statement:
      'For every such run, after each step the server holds each playlist’s order, name (trimmed) and transition as they stood at its last save: a second after its last edit, at its Publish, or when another playlist was edited; a draft with no name, or a transition length a screen refuses, is not sent until it is edited again; and no save is refused.',
    authority: SOURCE,
    limits: LIMITS,
  },
  check: checkAll(['server'], 'the server holds each order as last saved'),
  calibrations: [
    {
      name: 'a waiting edit left behind',
      law: 'the server holds each order as last saved',
      history: { constructed: 'a waiting edit saved when the other playlist is edited' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'server 1' ? { ...o, value: { ...(typeof o.value === 'object' ? o.value : {}), a: ['s1', 's2'] } } : o)),
    },
  ],
});
