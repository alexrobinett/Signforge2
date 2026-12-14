/**
 * This oracle owns what a publish from the CMS includes: the drafts each way of publishing pins in
 * its `publish` call, read from the org's drafts at that moment. It owns `src/state/publishing.ts`'s
 * `publishSchedule`, `publishEntry`, `askPublishAll` with `confirmPublishAll`, `publishTogether` and
 * `publishPlaylist`.
 *
 * ```ts
 * publishSchedule(org)          // → every entry with changes, its playlist's changes and that playlist's changed spots; none: nothing sent
 * publishSchedule(org, ['e1'])  // → e1 (a removal too) with the same; a removal needs nothing more
 * publishEntry(org, 'e1')       // → e1 alone; its playlist and that playlist's never-published spots only while the playlist was never published
 * confirmPublishAll()           // → every draft with changes, at the version read; nothing sent when there is none
 * publishTogether(org, items)   // → each item; a playlist with its changed spots; an entry with what it cannot play without
 * publishPlaylist(org, 'p1')    // → p1 with its changed spots
 * ```
 *
 * Why does publishing one entry leave its playlist's edits behind? The entry's dialog publishes the
 * entry alone (#181): a playlist that screens already play keeps its unpublished edits as a draft,
 * and only a playlist never published goes with it, since the entry cannot play without it.
 *
 * Two parts decide a publish. The read: the schedule, playlists and spots read at the press, each
 * draft pinned at the version read then, so an edit since is refused rather than published unseen.
 * The reach: what each draft takes with it (an entry its playlist, a playlist its spots), changed
 * drafts for the Schedule page and an editor, never-published ones for an entry alone.
 *
 * The laws: each way of publishing pins exactly the drafts its line above names, each at the version
 * read and each once, and sends one `publish` for the org it was asked in, or none when it has
 * nothing to pin. Sources: M3-19 and the owner's decision of 2026-12-03 (with nothing to publish the
 * Schedule page sends nothing, as the sidebar does, review of #621) for schedule; #181 for entry;
 * #361 and the review of #621 for all. together and playlist are new laws for the owner to approve:
 * only the `PublishingSlice` comments in src/state/publishing.ts state them.
 *
 * The model (`drafts-publish-model.ts`) states each pin set as a set over the drafts. Histories are
 * an org of up to four spots, three playlists and three entries, with any mix of published, changed
 * and removed drafts, spots with or without sample text (a field its toggle switched off, a bound
 * toggle, a template that cannot be read), and one way of publishing. A way that asks about sample
 * text first (schedule, entry, together) is held to asking exactly about what it would promote, and
 * to acknowledging that in its publish (#360, #850): the question is answered Publish anyway, so the
 * pins are the same. The driver builds the publishing slice on a store of
 * its own, answers the reads from the org, records every tool call, and observes the `publish`
 * call's drafts, sorted: the contract leaves their order free.
 *
 * Limits. No default playlist choice (`withDefault`), no Edit first and no `sample_text` refusal, no
 * takeovers (they change the Undo, not the pins), no refusals or conflicts, and no editor with an unsaved
 * draft: those decide whether a publish goes, not what it pins. The sidebar's limit of 500 pins, and
 * its publish of no draft that a preview shows changing screens, are not generated.
 */
import { createRootRoute, createRouter } from '@tanstack/react-router';
import { QueryClient } from '@tanstack/react-query';
import { differs, type Observation, oracleProperty, pass, type Verdict } from '@tanstack/oracles';
import fc from 'fast-check';
import { vi } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { initialOrgs } from '../src/state/orgs';
import { createPublishingSlice, type PublishingSlice } from '../src/state/publishing';
import type { AppState, StoreDeps } from '../src/state/store';
import {
  expectedPins,
  expectedSample,
  type History,
  type Kind,
  type Org,
  type Publish,
  SAMPLE_LABELS,
  type Sample,
  type SampleQuestion,
  TEMPLATE_VERSION,
} from './drafts-publish-model';
import { rec } from './drafts-steps';

const ORG = 'org_1';

/** What the fakes answer from, set by the driver for each history, and the tool calls they saw. */
const fake = vi.hoisted((): { org: Org; calls: { name: string; input: unknown; orgId: unknown }[] } => ({
  org: { spots: [], playlists: [], entries: [] },
  calls: [],
}));

vi.mock('~/lib/tab-org', () => ({ tabOrgHeaders: async () => ({}) }));
// The tab shows the org: the shell's own reading of the route needs a page this store has none of.
vi.mock('~/lib/live', async (original) => ({ ...(await original<typeof import('../src/lib/live')>()), orgOnScreen: () => 'org_1' }));
vi.mock('~/lib/tools', async (original) => ({
  ...(await original<typeof import('../src/lib/tools')>()),
  callTool: async (name: string, input: unknown, orgId?: string) => {
    fake.calls.push({ name, input, orgId });
    if (name === 'preview_publish') return { screens: [], groups: [] };
    return {
      publish: { id: 'pub_2', revision: 2, screens: 1, previousId: 'pub_1' },
      madeDefault: null,
      promoted: [],
      held: [],
      removed: [],
      removedDataSources: [],
      screens: [{ screenId: 'scr_1', outcome: 'updated', problems: [] }],
    };
  },
}));
/** The reads, as the API lists them: each row with the fields the publish reads, and no sample text. */
const listed = (r: { id: string; version: number; published: boolean; draftChanged: boolean }) => ({ ...r, name: r.id, isDefault: false, sampleFields: null });
/** A spot as the API lists it: its sample text (`sampleFields`), its template version, and its `showQr` as set or bound. */
const listedSpot = ({ sample, ...r }: { id: string; version: number; published: boolean; draftChanged: boolean; sample: Sample }) => ({
  ...listed(r),
  sampleFields: sample.fields.length ? { texts: sample.fields, lists: {} } : null,
  templateVersionId: sample.template === 'read' ? TEMPLATE_VERSION : 'tv_gone',
  data: { headline: 'Headline', qrLabel: 'Scan me', ...(sample.toggle === 'default' ? {} : { showQr: sample.toggle === 'on' }) },
  bindings: sample.toggle === 'bound' ? { showQr: { sourceId: 'src_1', path: 'show' } } : {},
});
/** The one template, as `list_templates` gives it: `showQr` switches `qrLabel` off (docs/template-spec.md, Toggles). */
const template = {
  id: 'tpl_1',
  name: 'Announcement',
  versions: [
    {
      id: TEMPLATE_VERSION,
      version: '1.0.0',
      manifest: {
        fields: {
          headline: { type: 'text', label: SAMPLE_LABELS.headline },
          qrLabel: { type: 'text', label: SAMPLE_LABELS.qrLabel },
          showQr: { type: 'boolean', label: 'Show the QR code', default: true },
        },
      },
    },
  ],
};
vi.mock('~/server/schedule.functions', () => ({
  getSchedule: async () => ({
    entries: fake.org.entries.map((e) => ({ ...listed(e), target: 'org', groupId: null, screenId: null, takeover: false, startsAt: null, endsAt: null })),
  }),
}));
vi.mock('~/server/playlists.functions', () => ({ getPlaylists: async () => ({ playlists: fake.org.playlists.map(listed) }), getPlaylist: async () => null }));
vi.mock('~/server/spots.functions', () => ({
  getSpots: async () => ({ spots: fake.org.spots.map(listedSpot) }),
  getSpot: async () => null,
  getTemplates: async () => ({ templates: [template] }),
  getBrandKits: async () => ({ brandKits: [] }),
  getSpotPreview: async () => null,
}));
vi.mock('~/server/assets.functions', () => ({ getAssets: async () => ({ assets: [] }) }));

/** The publishing slice, and what it reads of the rest of the store, as the app store has it. */
type Store = Pick<AppState, keyof PublishingSlice | 'orgs' | 'spotEditor' | 'playlistEditor' | 'saveSpotDraft' | 'savePlaylistDraft' | 'closeScheduleDialog'>;
/** The editors as a page that opened none has them: no editor holds a draft. */
const closedEditors: Pick<Store, 'spotEditor' | 'playlistEditor'> = {
  spotEditor: {
    drafts: {},
    picking: null,
    holding: false,
    refusals: [],
    holdingVersion: null,
    playing: false,
    playingSpot: null,
    stageError: null,
    fits: {},
    stageBox: null,
    newSpot: { open: false, kind: 'template', templateVersionId: null, name: null, url: '', assetId: null, pending: false, error: null, key: null },
    checks: {},
    deleting: { open: false, pending: false, error: null, playlists: [], savedSince: false },
  },
  playlistEditor: {
    drafts: {},
    playlistId: null,
    leftOut: [],
    adding: false,
    addQuery: '',
    dragging: null,
    focusAfterMove: null,
    moved: '',
    newPlaylist: { open: false, name: '', pending: false, error: null, key: null },
    deleting: { open: false, pending: false, error: null },
  },
};
/**
 * The slice built on that store, typed without a cast: a method's parameters are compared both ways,
 * and the app store's `set` and `get` cover this one's. (`as` is not allowed here, and oracle-gaps
 * cannot load `createAppStore`, whose imports it fails to bundle.)
 */
interface Slices {
  publishing(set: StoreApi<Store>['setState'], get: StoreApi<Store>['getState'], deps: StoreDeps): PublishingSlice;
}
const slices: Slices = { publishing: createPublishingSlice };

const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
const SPOTS = ids('s', 4);
const PLAYLISTS = ids('p', 3);
const ENTRIES = ids('e', 3);
const fields = (id: string) => ({ id: fc.constant(id), version: fc.integer({ min: 1, max: 9 }), published: fc.boolean(), draftChanged: fc.boolean() });
const sampleArb: fc.Arbitrary<Sample> = fc.record({
  fields: fc.subarray(['headline' as const, 'qrLabel' as const]),
  toggle: fc.constantFrom('on' as const, 'off' as const, 'default' as const, 'bound' as const),
  template: fc.constantFrom('read' as const, 'gone' as const),
});
const orgArb = fc.record({
  spots: fc.tuple(...SPOTS.map((id) => fc.record({ ...fields(id), sample: sampleArb }))),
  playlists: fc.tuple(...PLAYLISTS.map((id) => fc.record({ ...fields(id), spotIds: fc.subarray(SPOTS) }))),
  entries: fc.tuple(...ENTRIES.map((id) => fc.record({ ...fields(id), playlistId: fc.constantFrom(...PLAYLISTS), deleted: fc.boolean() }))),
});

/**
 * The legal org: a draft never published has changes; a removal is of a published entry, and is a change. A publish
 * names drafts that exist, and an entry published alone or with the agent's drafts is not a removal.
 */
function resolve(h: History): History {
  const fix = <R extends { published: boolean; draftChanged: boolean }>(r: R) => ({ ...r, draftChanged: r.draftChanged || !r.published });
  const entries = h.org.entries.map((e) => (e.deleted ? { ...e, published: true, draftChanged: true } : fix(e)));
  const org = { spots: h.org.spots.map(fix), playlists: h.org.playlists.map(fix), entries };
  const p = h.publish;
  const named = p.kind === 'entry' ? [p.entryId] : p.kind === 'together' ? p.items.filter((i) => i.kind === 'schedule_entry').map((i) => i.id) : [];
  // The entry it names is a saved entry, not a removal.
  return { org: { ...org, entries: entries.map((e) => (named.includes(e.id) && e.deleted ? { ...e, deleted: false } : e)) }, publish: p };
}

function driver(publish: () => fc.Arbitrary<Publish>) {
  return {
    arbitrary: fc.record({ org: orgArb, publish: publish() }),
    run: async (plan: History, observe: (checkpoint: string, value: unknown) => void) => {
      fake.org = plan.org;
      fake.calls = [];
      const router = createRouter({ routeTree: createRootRoute() });
      const deps: StoreDeps = { router, queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) };
      const store = createStore<Store>()((set, get) => ({
        ...slices.publishing(set, get, deps),
        orgs: initialOrgs,
        ...closedEditors,
        saveSpotDraft: async () => undefined,
        savePlaylistDraft: async () => undefined,
        closeScheduleDialog: () => undefined,
      }));
      // Each sample-text question as it opens, answered Publish anyway (#360): the publish then goes on with the pins.
      const asked: string[][] = [];
      let open: unknown = null;
      store.subscribe((state) => {
        const question = state.publishing.sampleCheck;
        if (!question || question === open) return;
        open = question;
        // One sentence per spot ("In s1, Headline still has sample text."), sorted: no order between spots is decided.
        asked.push(question.words.split(/(?<=sample text\.) /).sort());
        queueMicrotask(() => store.getState().publishAnyway());
      });
      const s = store.getState();
      const p = plan.publish;
      let result: unknown;
      let counts: unknown = null;
      try {
        if (p.kind === 'schedule') result = await s.publishSchedule(ORG, p.entryIds ?? undefined);
        else if (p.kind === 'entry') result = await s.publishEntry(ORG, p.entryId);
        else if (p.kind === 'together') result = await s.publishTogether(ORG, p.items);
        else if (p.kind === 'all') {
          await s.askPublishAll(ORG);
          counts = store.getState().publishing.all?.counts ?? null;
          result = await store.getState().confirmPublishAll();
        } else {
          // The editor's playlist, as the page holds it, read before the Publish.
          const held = plan.org.playlists.find((x) => x.id === p.playlistId);
          deps.queryClient.setQueryData(['org', ORG, 'playlists', p.playlistId], held && { ...listed(held), spotIds: held.spotIds });
          result = await s.publishPlaylist(ORG, p.playlistId);
        }
      } catch (err) {
        result = { threw: String(err) };
      }
      const publishes = fake.calls.filter((c) => c.name === 'publish');
      observe('publish', {
        result,
        counts,
        calls: fake.calls.map((c) => c.name),
        orgs: [...new Set(publishes.map((c) => c.orgId))],
        asked,
        // Each publish's acknowledged sample text, sorted by spot; null for a publish that acknowledges none.
        allowSample: publishes.map((c) => {
          const acks: unknown = typeof c.input === 'object' && c.input !== null ? Reflect.get(c.input, 'allowSample') : undefined;
          return Array.isArray(acks) ? [...acks].sort((a, b) => String(rec(a).spotId).localeCompare(String(rec(b).spotId))) : (acks ?? null);
        }),
        // The pins, sorted: the contract leaves their order free; a draft pinned twice shows twice.
        pins: publishes.map((c) => {
          const drafts: unknown = typeof c.input === 'object' && c.input !== null ? Reflect.get(c.input, 'drafts') : undefined;
          return Array.isArray(drafts)
            ? drafts
                .map((d: unknown) =>
                  typeof d === 'object' && d !== null
                    ? `${String(Reflect.get(d, 'kind'))}:${String(Reflect.get(d, 'id'))}@${String(Reflect.get(d, 'version'))}`
                    : String(d),
                )
                .sort()
            : drafts;
        }),
      });
    },
  };
}

type Driver = ReturnType<typeof driver>;

/**
 * The publish observed: one `publish` call, for the org asked, with exactly the pins owed, which the action says it
 * published; with none owed, no call, and the action says so. The sidebar's question also counts what it publishes.
 * A way of publishing that asks about sample text first (`expectedSample`) asks exactly what is owed, and its publish
 * acknowledges exactly that (README, src/state/publishing.ts; #360, #850).
 */
const check =
  (law: string) =>
  (_plan: History, trace: readonly Observation[], expected: Expected): Verdict => {
    const got = rec(trace.find((o) => o.checkpoint === 'publish')?.value);
    const { pins, sample } = expected;
    const want = { pins: pins === null ? [] : [pins], orgs: pins === null ? [] : [ORG], published: pins !== null, counts: expected.counts };
    const seen = { pins: got.pins, orgs: got.orgs, published: got.result === true, counts: got.counts };
    if (!sample) return differs('publish', law, seen, want) ?? pass;
    return (
      differs(
        'publish',
        law,
        { ...seen, asked: got.asked, allowSample: got.allowSample },
        { ...want, asked: sample.asked, allowSample: pins === null ? [] : [sample.allowSample] },
      ) ?? pass
    );
  };

interface Expected {
  pins: string[] | null;
  counts: { spots: number; playlists: number; schedule: number } | null;
  /** The sample-text question owed and what Publish anyway acknowledges; undefined where none is checked. */
  sample: SampleQuestion | undefined;
}
/** The pins owed, the sample text asked about, and for the sidebar's question how many drafts of each kind it shows. */
const model = (h: History): Expected => ({
  pins: expectedPins(h),
  sample: expectedSample(h),
  counts:
    h.publish.kind === 'all'
      ? {
          spots: h.org.spots.filter((x) => x.draftChanged).length,
          playlists: h.org.playlists.filter((x) => x.draftChanged).length,
          schedule: h.org.entries.filter((x) => x.draftChanged).length,
        }
      : null,
});

/** A corrupted trace: the `publish` call's last pin left out, or a draft not owed added. */
const corrupt = (change: (pins: string[]) => string[]) => (trace: readonly Observation[]) =>
  trace.map((o) => {
    if (o.checkpoint !== 'publish' || typeof o.value !== 'object' || o.value === null) return o;
    const pins: unknown = Reflect.get(o.value, 'pins');
    const first: unknown = Array.isArray(pins) ? pins[0] : undefined;
    return Array.isArray(first) ? { ...o, value: { ...o.value, pins: [change(first.map(String))] } } : o;
  });
const dropLast = corrupt((pins) => pins.slice(0, -1));
const addOne = corrupt((pins) => [...pins, 'spot:s9@1'].sort());

const SOURCE = 'src/state/publishing.ts, opening comment and PublishingSlice';
const LIMITS =
  'No default choice, Edit first on sample text, takeover, refusal or unsaved editor draft; at most four spots, three playlists and three entries; no publish of over 500 pins, nor the sidebar’s publish of no draft that its preview shows changing screens.';

/** Each property's histories: its own grammar, the org legal (`resolve`), and the states its law needs. */
const STATES = [
  'a removal',
  'a changed playlist with a changed spot',
  'its playlist published',
  'its playlist never published',
  'nothing to publish',
  'drafts to publish',
  'nothing in the schedule to publish',
  'a changed spot in it',
  'sample text asked about',
  'sample text its toggle switched off',
  'sample text under a bound toggle',
  'sample text in a template not read',
  'sample text in a spot it does not promote',
];
function histories(d: Driver, constructed: { name: string; enters: string[]; build: (h: History) => History }[]) {
  const states = constructed.flatMap((c) => c.enters);
  return { arbitrary: d.arbitrary, runs: 100, fixedSeeds: [20261203], states, measured: STATES.filter((x) => !states.includes(x)), constructed };
}
const reached = (plan: History): string[] => {
  const states: string[] = [];
  const { org, publish } = plan;
  const playlistOf = (entryId: string) => org.playlists.find((p) => p.id === org.entries.find((e) => e.id === entryId)?.playlistId);
  if (publish.kind === 'schedule' && org.entries.some((e) => e.deleted && (publish.entryIds?.includes(e.id) ?? true))) states.push('a removal');
  if (publish.kind === 'schedule' && expectedPins(plan) === null) states.push('nothing in the schedule to publish');
  if (publish.kind === 'schedule' && org.playlists.some((p) => p.draftChanged && org.spots.some((s) => s.draftChanged && p.spotIds.includes(s.id))))
    states.push('a changed playlist with a changed spot');
  if (publish.kind === 'entry' || publish.kind === 'together') {
    const entryIds = publish.kind === 'entry' ? [publish.entryId] : publish.items.filter((i) => i.kind === 'schedule_entry').map((i) => i.id);
    for (const id of entryIds) states.push(playlistOf(id)?.published ? 'its playlist published' : 'its playlist never published');
  }
  if (publish.kind === 'all') states.push(expectedPins(plan) === null ? 'nothing to publish' : 'drafts to publish');
  if (publish.kind === 'playlist' && org.spots.some((s) => s.draftChanged && org.playlists.find((p) => p.id === publish.playlistId)?.spotIds.includes(s.id)))
    states.push('a changed spot in it');
  const sample = expectedSample(plan);
  if (sample) {
    const pinned = (expectedPins(plan) ?? []).filter((k) => k.startsWith('spot:')).map((k) => k.slice('spot:'.length).split('@')[0]);
    const promoted = org.spots.filter((x) => x.draftChanged && pinned.includes(x.id) && x.sample.fields.length);
    if (sample.asked.length) states.push('sample text asked about');
    const read = promoted.filter((x) => x.sample.template === 'read' && x.sample.fields.includes('qrLabel'));
    if (read.some((x) => x.sample.toggle === 'off')) states.push('sample text its toggle switched off');
    if (read.some((x) => x.sample.toggle === 'bound')) states.push('sample text under a bound toggle');
    if (promoted.some((x) => x.sample.template === 'gone')) states.push('sample text in a template not read');
    if (org.spots.some((x) => x.sample.fields.length && !promoted.includes(x))) states.push('sample text in a spot it does not promote');
  }
  return states;
};

const all = ['spot', 'playlist', 'schedule_entry'] satisfies Kind[];
const ITEMS = all.flatMap((kind) => (kind === 'spot' ? SPOTS : kind === 'playlist' ? PLAYLISTS : ENTRIES).map((id) => ({ kind, id })));

const schedule = driver(() => fc.record({ kind: fc.constant('schedule' as const), entryIds: fc.option(fc.subarray(ENTRIES), { nil: null }) }));
const entry = driver(() => fc.record({ kind: fc.constant('entry' as const), entryId: fc.constantFrom(...ENTRIES) }));
const everything = driver(() => fc.record({ kind: fc.constant('all' as const) }));
const together = driver(() => fc.record({ kind: fc.constant('together' as const), items: fc.subarray(ITEMS, { minLength: 1 }) }));
const playlist = driver(() => fc.record({ kind: fc.constant('playlist' as const), playlistId: fc.constantFrom(...PLAYLISTS) }));

/** An org whose drafts are all published and unchanged, but for what `change` says. */
const settled = (h: History, change: (org: Org) => Org): History => {
  const calm = <R extends { published: boolean; draftChanged: boolean }>(r: R) => ({ ...r, published: true, draftChanged: false });
  return {
    ...h,
    org: change({ spots: h.org.spots.map(calm), playlists: h.org.playlists.map(calm), entries: h.org.entries.map((e) => ({ ...calm(e), deleted: false })) }),
  };
};

oracleProperty({
  id: 'publish.schedule',
  law: {
    statement:
      'Publishing the schedule pins exactly the entries named, or with none named every entry with a changed draft, removals too; and for each that is not a removal, its playlist when its draft has changes and the spots in that playlist whose drafts have changes; each at the version read, once, in one publish for the org. With no entry to pin it sends no publish.',
    authority: `${SOURCE} (publishSchedule); M3-19; owner's decision of 2026-12-03 (Q1 of #805: nothing to publish sends nothing, as the sidebar, review of #621)`,
    limits: LIMITS,
  },
  owns: ['src/state/publishing.ts#publishSchedule'],
  histories: histories(schedule, [
    {
      name: 'a removal beside a changed entry',
      enters: ['a removal'],
      build: (h) => ({
        ...h,
        org: { ...h.org, entries: h.org.entries.map((e, i) => (i === 0 ? { ...e, deleted: true } : e)) },
        publish: { kind: 'schedule', entryIds: null },
      }),
    },
    {
      name: 'a changed playlist with a changed spot',
      enters: ['a changed playlist with a changed spot'],
      build: (h) =>
        settled({ ...h, publish: { kind: 'schedule', entryIds: null } }, (org) => ({
          spots: org.spots.map((s, i) => (i === 0 ? { ...s, draftChanged: true } : s)),
          playlists: org.playlists.map((p) => (p.id === 'p1' ? { ...p, draftChanged: true, spotIds: ['s1', 's2'] } : p)),
          entries: org.entries.map((e, i) => (i === 0 ? { ...e, draftChanged: true, playlistId: 'p1' } : e)),
        })),
    },
    {
      name: 'nothing in the schedule to publish, another tab having published it',
      enters: ['nothing in the schedule to publish'],
      build: (h) => settled({ ...h, publish: { kind: 'schedule', entryIds: null } }, (org) => org),
    },
    {
      // #360 asks about the sample text a publish would promote: s4's, in no playlist the entry plays, is not asked about.
      name: 'sample text in its playlist’s spot, and in a spot outside it',
      enters: ['sample text asked about', 'sample text in a spot it does not promote'],
      build: (h) =>
        settled({ ...h, publish: { kind: 'schedule', entryIds: null } }, (org) => ({
          spots: org.spots.map((s, i) =>
            i === 0 || i === 3 ? { ...s, draftChanged: true, sample: { fields: ['headline'], toggle: 'on', template: 'read' } } : s,
          ),
          playlists: org.playlists.map((p) => (p.id === 'p1' ? { ...p, spotIds: ['s1', 's2'] } : { ...p, spotIds: [] })),
          entries: org.entries.map((e, i) => (i === 0 ? { ...e, draftChanged: true, playlistId: 'p1' } : e)),
        })),
    },
  ]),
  resolve,
  model,
  driver: schedule.run,
  reached,
  check: check('schedule'),
  calibrations: [
    { name: 'a changed spot left out', law: 'schedule', history: { constructed: 'a changed playlist with a changed spot' }, corrupt: dropLast },
    {
      name: 'a publish of no draft sent',
      law: 'schedule',
      history: { constructed: 'nothing in the schedule to publish, another tab having published it' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'publish' ? { ...o, value: { ...rec(o.value), pins: [[]], orgs: ['org_1'], result: true } } : o)),
    },
  ],
});

oracleProperty({
  id: 'publish.entry',
  law: {
    statement:
      'Publishing one entry alone pins it, and its playlist with that playlist’s never-published spots only while the playlist was never published; nothing else, each at the version read, once, in one publish for the org.',
    authority: `${SOURCE} (publishEntry); #181; test/publish-toast.test.ts, "one entry published alone (#181)"`,
    limits: LIMITS,
  },
  owns: ['src/state/publishing.ts#publishEntry'],
  histories: histories(entry, [
    {
      name: 'its playlist never published',
      enters: ['its playlist never published'],
      build: (h) => ({
        ...h,
        org: { ...h.org, playlists: h.org.playlists.map((p) => ({ ...p, published: false })), entries: h.org.entries.map((e) => ({ ...e, deleted: false })) },
      }),
    },
    {
      name: 'its playlist published, with changes',
      enters: ['its playlist published'],
      build: (h) => ({
        ...h,
        org: {
          ...h.org,
          playlists: h.org.playlists.map((p) => ({ ...p, published: true, draftChanged: true })),
          entries: h.org.entries.map((e) => ({ ...e, deleted: false })),
        },
      }),
    },
  ]),
  resolve,
  model,
  driver: entry.run,
  reached,
  check: check('entry'),
  calibrations: [
    { name: 'its published playlist’s edits taken along', law: 'entry', history: { constructed: 'its playlist published, with changes' }, corrupt: addOne },
  ],
});

oracleProperty({
  id: 'publish.all',
  law: {
    statement:
      'The sidebar’s Publish, asked and confirmed, pins every draft with changes at the version read, once, in one publish for the org, and its question counts them by kind; with none it sends no publish.',
    authority: `${SOURCE} (PublishAll, askPublishAll, confirmPublishAll); #361 ("N unpublished changes · Publish"); review of #621 (no publish of no draft unless its preview showed the screens)`,
    limits: LIMITS,
  },
  owns: ['src/state/publishing.ts#askPublishAll', 'src/state/publishing.ts#confirmPublishAll'],
  histories: histories(everything, [
    { name: 'nothing to publish', enters: ['nothing to publish'], build: (h) => settled(h, (org) => org) },
    {
      name: 'drafts to publish',
      enters: ['drafts to publish'],
      build: (h) => settled(h, (org) => ({ ...org, spots: org.spots.map((s) => ({ ...s, draftChanged: true })) })),
    },
  ]),
  resolve,
  model,
  driver: everything.run,
  reached,
  check: check('all'),
  calibrations: [{ name: 'a changed draft left out', law: 'all', history: { constructed: 'drafts to publish' }, corrupt: dropLast }],
});

oracleProperty({
  id: 'publish.together',
  law: {
    statement:
      'Publishing the agent’s drafts together pins each one at the version read; with a playlist, the spots in it whose drafts have changes; with an entry, its playlist and that playlist’s never-published spots while the playlist was never published; each once, in one publish for the org.',
    authority: `${SOURCE} (publishTogether): new law, owner approves`,
    limits: LIMITS,
  },
  owns: ['src/state/publishing.ts#publishTogether'],
  histories: histories(together, [
    {
      name: 'an entry whose playlist was never published',
      enters: ['its playlist never published'],
      build: (h) => ({
        org: { ...h.org, playlists: h.org.playlists.map((p) => ({ ...p, published: false })), entries: h.org.entries.map((e) => ({ ...e, deleted: false })) },
        // The grammar's own item, so the arbitrary takes the history back.
        publish: { kind: 'together', items: ITEMS.filter((i) => i.kind === 'schedule_entry' && i.id === 'e1') },
      }),
    },
    {
      // One question before the one publish (README, src/state/publishing.ts, #360), about each field that would reach
      // a screen: s1's QR code label is switched off by its toggle (#850) and s3's is bound, so it may show (#252);
      // s4's template cannot be read, so every field is named as it is; s2, pinned unchanged, promotes nothing.
      name: 'sample text in the agent’s spots',
      enters: [
        'sample text asked about',
        'sample text its toggle switched off',
        'sample text under a bound toggle',
        'sample text in a template not read',
        'sample text in a spot it does not promote',
      ],
      build: (h) => {
        const samples: Sample[] = [
          { fields: ['headline', 'qrLabel'], toggle: 'off', template: 'read' },
          { fields: ['headline'], toggle: 'on', template: 'read' },
          { fields: ['qrLabel'], toggle: 'bound', template: 'read' },
          { fields: ['headline', 'qrLabel'], toggle: 'off', template: 'gone' },
        ];
        return settled({ ...h, publish: { kind: 'together', items: ITEMS.filter((i) => i.kind === 'spot') } }, (org) => ({
          ...org,
          spots: org.spots.map((s, i) => ({ ...s, draftChanged: i !== 1, sample: samples[i] ?? s.sample })),
        }));
      },
    },
  ]),
  resolve,
  model,
  driver: together.run,
  reached,
  check: check('together'),
  calibrations: [
    {
      name: 'the playlist it cannot play without left out',
      law: 'together',
      history: { constructed: 'an entry whose playlist was never published' },
      corrupt: dropLast,
    },
    {
      name: 'the sample-text question left unasked',
      law: 'together',
      history: { constructed: 'sample text in the agent’s spots' },
      corrupt: (trace) => trace.map((o) => (o.checkpoint === 'publish' ? { ...o, value: { ...rec(o.value), asked: [], allowSample: [null] } } : o)),
    },
  ],
});

oracleProperty({
  id: 'publish.playlist',
  law: {
    statement:
      'A playlist editor’s Publish pins the playlist and the spots in it whose drafts have changes, each at the version read, once, in one publish for the org.',
    authority: `${SOURCE} (publishPlaylist, "A playlist publishes with its spots that have unpublished changes"): new law, owner approves`,
    limits: LIMITS,
  },
  owns: ['src/state/publishing.ts#publishPlaylist'],
  histories: histories(playlist, [
    {
      name: 'a changed spot in it',
      enters: ['a changed spot in it'],
      build: (h) =>
        settled({ ...h, publish: { kind: 'playlist', playlistId: 'p1' } }, (org) => ({
          ...org,
          spots: org.spots.map((s, i) => (i === 0 ? { ...s, draftChanged: true } : s)),
          playlists: org.playlists.map((p) => (p.id === 'p1' ? { ...p, spotIds: ['s1', 's3'] } : p)),
        })),
    },
  ]),
  resolve,
  model,
  driver: playlist.run,
  reached,
  check: check('playlist'),
  calibrations: [{ name: 'its changed spot left out', law: 'playlist', history: { constructed: 'a changed spot in it' }, corrupt: dropLast }],
});
