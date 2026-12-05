/**
 * This oracle owns what the spot editor saves (src/state/spot-editor.ts): the `save_spot` a spot's draft sends after
 * its field edits. It is checked on what the server holds after every step. It owns `createSpotEditorSlice`'s edits
 * and saves.
 *
 * ```ts
 * editSpot(org, spot, (d) => ({ ...d, name: ' Pier 9 ' }))  // → a second later, save_spot sends name "Pier 9" with the rest of the draft
 * editSpot(org, urlSpot, (d) => ({ ...d, url: 'http://x' }))  // → nothing sent: a screen plays only an https page
 * editSpot(org, imageSpot, (d) => ({ ...d, url: '…' }))       // → an image spot's save sends its fit and image, never a url
 * saveSpotDraft(spot)                                        // → Publish sends the waiting edit at once
 * ```
 *
 * Why does an image spot's save never carry the URL a draft holds? The draft has every kind's fields, so a form or an
 * agent can set one that is not the spot's; `save_spot` takes each kind's own, and a stray one would be refused or
 * kept where nothing reads it.
 *
 * Two parts decide a save. The draft: every field as edited. The kind: which of the draft's fields the spot has, a
 * template's data, images and bindings, an image's fit and image, a web page's URL, besides every spot's name and
 * duration.
 *
 * The laws, from the module comment of src/state/spot-editor.ts (a keystroke changes the draft; its save "waits a
 * second after the last edit, sends the version the editor opened with as ifVersion, chains the version each save
 * returns"; "A save asked for while one runs (Publish…) waits for it and sends the latest edit"), its `unsaveable`
 * ("Whether the server would refuse the draft"), the save's kind fields, and packages/tools (`save_spot`'s name,
 * 1 to 100 characters trimmed; a URL spot's https page, `safeUrl` in packages/contract), and the owner's decision in
 * apps/cms/README.md, "Decided rules" (the editor holds back a name over 100 characters and saves a URL trimmed, as
 * New spot does):
 *
 * - For every run of field edits, waits and Publishes on a spot, after each step the server holds the draft as it
 *   stood at its last save, a second after its last edit or at its Publish: the name trimmed, the duration, and the
 *   fields of the spot's own kind only, a URL trimmed; a draft whose trimmed name is empty or over 100 characters, or
 *   a URL spot whose page is not https, is not sent until it is edited again; no save is refused; and the page shows
 *   the spot its last save returned.
 *
 * The model keeps the draft and what was sent. The driver runs the real app store with a TanStack router in one org,
 * the spot in the Query cache, and a fake `save_spot` that keeps what it was sent, returns the spot as saved, and
 * refuses a stale `ifVersion`.
 *
 * Limits. A template spot's version is never moved, its template is not in the cache (so its fields are not checked
 * against a manifest), and its bindings stay empty. Video spots, the stage, creating and deleting spots are not
 * reached.
 */
// Oracles' controlled clock is no React hook, though Biome's hook rule reads any `use…` call as one.
import { oracleProperty, useOracleClock as controlledClock } from '@tanstack/oracles';
import { QueryClient } from '@tanstack/react-query';
import fc from 'fast-check';
import { vi } from 'vitest';
import type { SpotView } from '../src/lib/spots';
import { spotQuery } from '../src/queries/spots';
import { createAppStore } from '../src/state/store';
import { checkAll, ORG, settle, shell } from './editors-shell-model';

const SPOT = 'spt_1';
/** Names: short, padded, empty, and at the tools' 100-character edge (100 is saved, 101 is not, 100 padded is). */
const NAMES = ['Pier 9', ' Pier 9 ', '', 'Menu', 'n'.repeat(100), 'n'.repeat(101), ` ${'p'.repeat(100)} `];
const URLS = ['https://example.com/menu', 'http://example.com', 'javascript:alert(1)', '', ' https://example.com/menu '];
const DATA: Record<string, unknown>[] = [{ headline: 'Hi' }, { headline: 'Hello', body: 'Fresh' }];

const actionArb = fc.oneof(
  fc.record({ kind: fc.constant('name' as const), v: fc.nat(NAMES.length - 1) }),
  fc.record({ kind: fc.constant('duration' as const), v: fc.constantFrom(5000, 8000) }),
  fc.record({ kind: fc.constant('url' as const), v: fc.nat(URLS.length - 1) }),
  fc.record({ kind: fc.constant('fit' as const), v: fc.constantFrom('cover' as const, 'contain' as const) }),
  fc.record({ kind: fc.constant('image' as const), v: fc.constantFrom('ast_1', 'ast_2') }),
  fc.record({ kind: fc.constant('data' as const), v: fc.nat(DATA.length - 1) }),
  fc.record({ kind: fc.constant('wait' as const) }),
  fc.record({ kind: fc.constant('publish' as const) }),
);
const historyArb = fc.record({ kind: fc.constantFrom('template' as const, 'image' as const, 'url' as const), actions: fc.array(actionArb, { maxLength: 10 }) });
type History = typeof historyArb extends fc.Arbitrary<infer H> ? H : never;
type Action = History['actions'][number];

/** The draft fields a person edits here. */
interface Draft {
  name: string;
  durationMs: number;
  url: string;
  fit: 'cover' | 'contain';
  assetId: string | null;
  data: Record<string, unknown>;
}

/** The spot as it starts: a template spot with sample data, an image spot on its image, a URL spot on its page. */
const start = (kind: History['kind']): Draft => ({
  name: 'Spot',
  durationMs: 10_000,
  url: kind === 'url' ? 'https://example.com' : '',
  fit: 'cover',
  assetId: kind === 'image' ? 'ast_1' : null,
  data: kind === 'template' ? { headline: 'Sample' } : {},
});

const edit = (d: Draft, a: Action): Draft => {
  switch (a.kind) {
    case 'name':
      return { ...d, name: NAMES[a.v] ?? '' };
    case 'duration':
      return { ...d, durationMs: a.v };
    case 'url':
      return { ...d, url: URLS[a.v] ?? '' };
    case 'fit':
      return { ...d, fit: a.v };
    case 'image':
      return { ...d, assetId: a.v };
    case 'data':
      return { ...d, data: DATA[a.v] ?? {} };
    case 'wait':
    case 'publish':
      return d;
  }
};

/** What `save_spot` is sent for a draft: every spot's name, trimmed, and duration, and its own kind's fields. */
function payload(kind: History['kind'], d: Draft) {
  const own =
    kind === 'template'
      ? { data: d.data, assets: {}, bindings: {} }
      : kind === 'url'
        ? { url: d.url.trim() }
        : { fit: d.fit, ...(d.assetId ? { assetId: d.assetId } : {}) };
  return { spotId: SPOT, name: d.name.trim(), durationMs: d.durationMs, ...own };
}

/** Whether the server would refuse the draft: a name not 1 to 100 characters once trimmed, or a URL spot's page that is not https. */
function refused(kind: History['kind'], d: Draft) {
  const name = d.name.trim();
  if (!name || name.length > 100) return true;
  if (kind !== 'url') return false;
  try {
    return new URL(d.url.trim()).protocol !== 'https:';
  } catch {
    return true;
  }
}

/** A spot as the page shows it: the fields a person edits here, and its version. */
const shownOf = (s: SpotView | undefined) =>
  s && { name: s.name, durationMs: s.durationMs, url: s.url, fit: s.fit, assetId: s.assetId, data: s.data, version: s.version };

/**
 * What the server holds after each step, the draft at its last save, sent a second after its last edit or at
 * Publish; and what the page shows, the spot that save returned at its new version.
 */
function model(h: History) {
  let d = start(h.kind);
  let held: unknown = null;
  let shown = shownOf(spotView(h.kind, 1, d));
  let waiting = false;
  const owed = new Map<string, unknown>();
  h.actions.forEach((a, i) => {
    if (a.kind === 'wait' || a.kind === 'publish') {
      if (waiting && !refused(h.kind, d)) {
        held = payload(h.kind, d);
        shown = shownOf(spotView(h.kind, (shown?.version ?? 1) + 1, { ...d, name: d.name.trim(), url: d.url.trim() }));
      }
      waiting = false;
    } else {
      d = edit(d, a);
      waiting = true;
    }
    owed.set(`server ${i}`, held);
    owed.set(`shown ${i}`, shown);
  });
  return owed;
}

const spotView = (kind: History['kind'], version: number, d: Draft): SpotView => ({
  id: SPOT,
  name: d.name,
  kind,
  durationMs: d.durationMs,
  templateVersionId: kind === 'template' ? 'tv_1' : null,
  data: kind === 'template' ? d.data : null,
  assets: kind === 'template' ? {} : null,
  bindings: kind === 'template' ? {} : null,
  assetId: kind === 'image' ? d.assetId : null,
  fit: kind === 'image' ? d.fit : null,
  url: kind === 'url' ? d.url : null,
  sampleFields: null,
  version,
  published: false,
  draftChanged: true,
  publishedAt: null,
  createdAt: 0,
  updatedAt: 0,
});

async function driver(h: History, observe: (checkpoint: string, value: unknown) => void) {
  const clock = controlledClock();
  // The server: the spot's version and the last save it was sent; a save at another version is refused as stale.
  let version = 1;
  let held: unknown = null;
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const input: unknown = JSON.parse(init.body);
    if (typeof input !== 'object' || input === null || !('ifVersion' in input) || input.ifVersion !== version)
      return new Response(JSON.stringify({ error: 'conflict', message: 'stale', details: { version } }), { status: 409 });
    const { ifVersion: _, ...sent } = input;
    held = sent;
    version += 1;
    // The spot as saved: each field it was sent, the rest as it was.
    const was = start(h.kind);
    const got = (key: string): unknown => Reflect.get(sent, key);
    const text = (key: string, or: string) => {
      const v = got(key);
      return typeof v === 'string' ? v : or;
    };
    const data = got('data');
    const kept: Draft = {
      name: text('name', was.name),
      durationMs: typeof got('durationMs') === 'number' ? Number(got('durationMs')) : was.durationMs,
      url: text('url', was.url),
      fit: got('fit') === 'contain' ? 'contain' : 'cover',
      assetId: text('assetId', was.assetId ?? '') || was.assetId,
      data: typeof data === 'object' && data !== null ? Object.fromEntries(Object.entries(data)) : was.data,
    };
    return new Response(JSON.stringify({ spot: spotView(h.kind, version, kept) }));
  });
  try {
    const queryClient = new QueryClient();
    const store = createAppStore({ router: await shell(`/spots/${SPOT}`), queryClient });
    queryClient.setQueryData(spotQuery(ORG, SPOT).queryKey, spotView(h.kind, 1, start(h.kind)));
    for (const [i, a] of h.actions.entries()) {
      if (a.kind === 'wait') await vi.advanceTimersByTimeAsync(1000);
      else if (a.kind === 'publish') await store.getState().saveSpotDraft(SPOT);
      else
        store.getState().editSpot(ORG, SPOT, (d) => {
          const next = edit({ name: d.name, durationMs: d.durationMs, url: d.url, fit: d.fit, assetId: d.assetId, data: d.data }, a);
          return { ...d, ...next };
        });
      await settle();
      observe(`server ${i}`, held);
      observe(`shown ${i}`, shownOf(queryClient.getQueryData(spotQuery(ORG, SPOT).queryKey)));
    }
  } catch (error) {
    observe('threw', String(error));
  } finally {
    vi.unstubAllGlobals();
    clock.release();
  }
}

function reached(h: History): string[] {
  let d = start(h.kind);
  const states = new Set<string>();
  for (const a of h.actions) {
    d = edit(d, a);
    if (a.kind === 'wait' && refused(h.kind, d)) states.add('a draft held back');
    if (a.kind === 'url' && h.kind !== 'url') states.add('another kind’s field edited');
    if (a.kind === 'publish') states.add('a publish');
    if (a.kind === 'wait' && d.name !== d.name.trim() && !refused(h.kind, d)) states.add('a padded name saved');
    if (a.kind === 'wait' && d.name.trim().length > 100) states.add('a long name held back');
    if (a.kind === 'wait' && h.kind === 'url' && d.url !== d.url.trim() && !refused(h.kind, d)) states.add('a padded URL saved');
  }
  return [...states];
}

const act = (a: Action) => a;
const constructed = [
  {
    name: 'an http page held back, then https',
    enters: ['a draft held back'],
    build: (g: History): History => ({
      kind: 'url',
      actions: [act({ kind: 'url', v: 1 }), act({ kind: 'wait' }), act({ kind: 'url', v: 0 }), act({ kind: 'wait' }), ...g.actions].slice(0, 10),
    }),
  },
  {
    name: 'a url typed into an image spot',
    enters: ['another kind’s field edited', 'a publish'],
    build: (g: History): History => ({
      kind: 'image',
      actions: [act({ kind: 'url', v: 0 }), act({ kind: 'fit', v: 'contain' }), act({ kind: 'publish' }), ...g.actions].slice(0, 10),
    }),
  },
  {
    name: 'a padded name',
    enters: ['a padded name saved'],
    build: (g: History): History => ({ ...g, actions: [act({ kind: 'name', v: 1 }), act({ kind: 'wait' }), ...g.actions].slice(0, 10) }),
  },
  {
    name: '101 characters, then 100 padded',
    enters: ['a long name held back', 'a padded name saved'],
    build: (g: History): History => ({
      ...g,
      actions: [act({ kind: 'name', v: 5 }), act({ kind: 'wait' }), act({ kind: 'name', v: 6 }), act({ kind: 'wait' }), ...g.actions].slice(0, 10),
    }),
  },
  {
    name: 'a padded https page',
    enters: ['a padded URL saved'],
    build: (g: History): History => ({ kind: 'url', actions: [act({ kind: 'url', v: 4 }), act({ kind: 'wait' }), ...g.actions].slice(0, 10) }),
  },
];

oracleProperty({
  id: 'spot-editor.saved',
  law: {
    statement:
      'For every run of field edits, waits and Publishes on a spot, after each step the server holds the draft as it stood at its last save, a second after its last edit or at its Publish: the name trimmed, the duration, and the fields of the spot’s own kind only, a URL trimmed; a draft whose trimmed name is empty or over 100 characters, or a URL spot whose page is not https, is not sent until it is edited again; no save is refused; and the page shows the spot its last save returned.',
    authority:
      'src/state/spot-editor.ts module comment (the save waits a second after the last edit, sends ifVersion and chains versions; Publish sends the latest edit), unsaveable, and the save’s kind fields; packages/tools save_spot (name 1 to 100 characters, trimmed); packages/contract safeUrl (https only); apps/cms/README.md "Decided rules" (names over 100 characters held back, a URL saved trimmed); apps/cms/README.md State (Query data set from what a save returns)',
    limits:
      'One spot, of the template, image or URL kind; a template spot’s version never moves and its template is not loaded; bindings stay empty; the server answers at once.',
  },
  owns: ['src/state/spot-editor.ts#createSpotEditorSlice'],
  histories: {
    arbitrary: historyArb,
    runs: 100,
    fixedSeeds: [20261203],
    states: ['a draft held back', 'another kind’s field edited', 'a publish', 'a padded name saved', 'a long name held back', 'a padded URL saved'],
    constructed,
  },
  model,
  reached,
  driver,
  check: checkAll(['server', 'shown'], 'a save sends the draft’s own fields'),
  calibrations: [
    {
      name: 'a url sent for an image spot',
      law: 'a save sends the draft’s own fields',
      history: { constructed: 'a url typed into an image spot' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'server 2'
            ? { ...o, value: { spotId: SPOT, name: 'Spot', durationMs: 10_000, fit: 'contain', assetId: 'ast_1', url: 'https://example.com/menu' } }
            : o,
        ),
    },
  ],
});
