// The spot editor's store slice: a save's answer belongs to the spot it was made for, Publish waits
// for a save on its way and publishes the latest edit, and a spot left with an edit waiting is
// saved (#150). Tool calls go through a stubbed `fetch`, held open until the test answers; the
// autosave's second is fake time.
import { liveSources, PREVIEW_PROTOCOL, type ScreenManifest, type TemplateManifest } from '@signforge/contract';
import news from '@signforge/template-news/template.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { AssetView } from '../src/lib/assets';
import type { SpotView } from '../src/lib/spots';
import { assetsQuery, dataSourceKeys, spotKeys, spotPreviewQuery, templatesQuery } from '../src/queries/spots';
import { saveWord } from '../src/components/editor';
import { FieldForm } from '../src/components/spots/field-form';
import { SourceSection } from '../src/components/spots/source-section';
import { StoreProvider } from '../src/state/provider';
import { getDataSource } from '../src/server/spots.functions';
import { connectPublishing, createPublishingSlice, type PublishingSlice } from '../src/state/publishing';
import { createSpotSourceSlice, sourceStateOf, type SpotSourceSlice } from '../src/state/spot-source';
import { draftOf, fieldProblems } from '../src/lib/spots';
import { type AgentSlice, createAgentSlice } from '../src/state/agent';
import { createSpotEditorSlice, spotShown, type SpotEditorSlice } from '../src/state/spot-editor';
import { initialOrgs } from '../src/state/orgs';
import { createVersionMoveSlice, type VersionMoveSlice } from '../src/state/version-move';

// The tab's org comes from the page's router, which a store test has none of.
vi.mock('~/lib/tab-org', () => ({ tabOrgHeaders: async () => ({}) }));
vi.mock('~/server/spots.functions', () => ({
  getBrandKits: vi.fn(),
  getDataSource: vi.fn(),
  getDataSources: vi.fn(),
  getSpot: vi.fn(),
  getSpotPreview: vi.fn(),
  getSpots: vi.fn(),
  getTemplates: vi.fn(),
}));
vi.mock('~/server/assets.functions', () => ({ getAssets: vi.fn() }));
vi.mock('~/server/playlists.functions', () => ({ getPlaylists: vi.fn(), getPlaylist: vi.fn() }));
vi.mock('~/server/schedule.functions', () => ({ getSchedule: vi.fn() }));
vi.mock('~/server/screens.functions', () => ({ getScreens: vi.fn(), getScreenStatus: vi.fn(), getLabelKeys: vi.fn() }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), toasts) }));

const ORG = 'org_1';
const spot = (id: string, version: number): SpotView => ({
  id,
  name: id,
  kind: 'url',
  durationMs: 10_000,
  templateVersionId: null,
  data: null,
  assets: null,
  bindings: null,
  assetId: null,
  fit: null,
  url: 'https://example.com/',
  sampleFields: null,
  version,
  published: false,
  draftChanged: true,
  publishedAt: null,
  createdAt: 0,
  updatedAt: 0,
});

let answers: ((body: unknown, status?: number) => void)[] = [];
/** Each tool call, in order: its name and input. */
let calls: { name: string; input: Record<string, unknown> }[] = [];
/** The router as the store reads it: the org its shell shows. */
const router = { state: { matches: [{ routeId: '/_app', loaderData: { organization: { id: ORG } } }] } };

/** A store of the spot editor's and the source pickers' slices; `pickers` opens some from the start, as a server render reads it. */
function sourceStore(queryClient: QueryClient, pickers?: (s: SpotSourceSlice['spotSource']) => SpotSourceSlice['spotSource']) {
  return createStore<SpotEditorSlice & SpotSourceSlice>()((set, get) => {
    const sources = createSpotSourceSlice(set as never, get as never, { router, queryClient } as never);
    return {
      ...createSpotEditorSlice(set as never, get as never, { router, queryClient } as never),
      ...sources,
      ...(pickers ? { spotSource: pickers(sources.spotSource) } : {}),
    };
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  answers = [];
  calls = [];
  // The stage's frame is only attached, never listened to: no player answers here.
  vi.stubGlobal('window', { addEventListener: () => {} });
  vi.stubGlobal('location', { origin: 'http://cms.test' });
  vi.stubGlobal('fetch', (url: string, init: { body: string }) => {
    calls.push({ name: url.split('/').at(-1) ?? '', input: JSON.parse(init.body) });
    return new Promise<Response>((resolve) => answers.push((body, status = 200) => resolve(new Response(JSON.stringify(body), { status }))));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('spot saves belong to the spot they were made for (review of #97, 2)', () => {
  it("does not apply A's answer to B, opened while A's save was in flight", async () => {
    const queryClient = new QueryClient();
    const store = createStore<SpotEditorSlice>()((set, get) => createSpotEditorSlice(set as never, get as never, { router, queryClient } as never));
    const [a, b] = [spot('spt_a', 4), spot('spt_b', 1)];
    for (const s of [a, b]) queryClient.setQueryData(spotKeys.one(ORG, s.id), s);
    const frame = (): Window => ({ postMessage: () => {} }) as never;

    store.getState().attachStage({ frame: frame(), orgId: ORG, spotId: a.id, orientation: 'landscape' });
    store.getState().editSpot(ORG, a.id, (d) => ({ ...d, name: 'A, renamed' }));
    void store.getState().saveSpotDraft(a.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toHaveLength(1);

    store.getState().attachStage({ frame: frame(), orgId: ORG, spotId: b.id, orientation: 'landscape' });
    store.getState().editSpot(ORG, b.id, (d) => ({ ...d, name: 'B, renamed' }));
    answers[0]!({ spot: { ...a, name: 'A, renamed', version: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().spotEditor.drafts.spt_b).toMatchObject({ version: 1, state: { kind: 'editing' } });
    expect(store.getState().spotEditor.drafts.spt_a).toMatchObject({ version: 5, state: { kind: 'saved' } });
  });
});

describe('a save on its way (#150)', () => {
  function editorAndPublishing() {
    const queryClient = new QueryClient();
    const store = createStore<SpotEditorSlice & PublishingSlice>()((set, get) => ({
      ...createSpotEditorSlice(set as never, get as never, { router, queryClient } as never),
      ...createPublishingSlice(set as never, get as never, { router, queryClient } as never),
      orgs: initialOrgs,
    }));
    return { store, queryClient };
  }

  it('Publish pressed while an autosave is in flight waits for it, saves the latest edit, and publishes that version', async () => {
    const { store, queryClient } = editorAndPublishing();
    const a = spot('spt_a', 4);
    queryClient.setQueryData(spotKeys.one(ORG, a.id), a);
    store.getState().editSpot(ORG, a.id, (d) => ({ ...d, name: 'One' }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toMatchObject([{ name: 'save_spot', input: { name: 'One', ifVersion: 4 } }]);

    store.getState().editSpot(ORG, a.id, (d) => ({ ...d, name: 'Two' }));
    void store.getState().publishSpot(ORG, a.id);
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!({ spot: { ...a, name: 'One', version: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.name)).toEqual(['save_spot', 'save_spot']);
    expect(calls[1]!.input).toMatchObject({ name: 'Two', ifVersion: 5 });

    answers[1]!({ spot: { ...a, name: 'Two', version: 6 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls[2]).toEqual({ name: 'publish', input: { drafts: [{ kind: 'spot', id: 'spt_a', version: 6 }] } });
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it('Publish asks first (#849): it saves, reads the screens the spot reaches, sends nothing on Cancel, and sends it as shown once confirmed', async () => {
    const { store, queryClient } = editorAndPublishing();
    const a = spot('spt_a', 4);
    queryClient.setQueryData(spotKeys.one(ORG, a.id), a);
    const preview = {
      screens: [
        { screenId: 'scr_1', name: 'Lobby', reasons: ['spot Fixed changed'] },
        { screenId: 'scr_2', name: 'Cafe', reasons: ['spot Fixed changed'] },
      ],
      unchanged: 1,
      failed: [],
      groups: [],
      samples: [],
    };
    store.getState().editSpot(ORG, a.id, (d) => ({ ...d, name: 'Fixed' }));
    void store.getState().askPublishSpot(ORG, a.id);
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!({ spot: { ...a, name: 'Fixed', version: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    // Pinned at the version just saved: only what this spot's publish changes, not every draft's.
    expect(calls[1]).toEqual({ name: 'preview_publish', input: { drafts: [{ kind: 'spot', id: 'spt_a', version: 5 }] } });
    expect(store.getState().publishing.spot).toMatchObject({ spotId: 'spt_a', name: 'Fixed', version: 5 });
    expect(store.getState().publishing.spot?.preview).toBeUndefined();
    // Nothing goes while the screens are read.
    expect(await store.getState().confirmPublishSpot()).toBe(false);
    answers[1]!(preview);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().publishing.spot?.preview).toEqual(preview);

    // Cancel: nothing sent, the draft kept as saved.
    store.getState().cancelPublishSpot();
    expect(store.getState().publishing.spot).toBeNull();
    expect(calls.map((c) => c.name)).toEqual(['save_spot', 'preview_publish']);
    expect(store.getState().spotEditor.drafts.spt_a).toMatchObject({ version: 5, state: { kind: 'saved' } });

    // Asked again and confirmed: at the version shown, held to the screens shown.
    void store.getState().askPublishSpot(ORG, a.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.name)).toEqual(['save_spot', 'preview_publish', 'preview_publish']);
    answers[2]!(preview);
    await vi.advanceTimersByTimeAsync(0);
    void store.getState().confirmPublishSpot();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().publishing.spot).toBeNull();
    expect(calls[3]).toEqual({ name: 'publish', input: { drafts: [{ kind: 'spot', id: 'spt_a', version: 5 }], ifScreens: ['scr_1', 'scr_2'] } });
  });

  it('leaving the page lets the question go (#849): Publish on another spot asks about it, and nothing still on its way reopens the first', async () => {
    const { store, queryClient } = editorAndPublishing();
    let navigated: (e: { pathChanged: boolean }) => void = () => {};
    connectPublishing(store as never, { router: { subscribe: (_: string, fn: typeof navigated) => (navigated = fn) } } as never);
    const [a, b] = [spot('spt_a', 4), spot('spt_b', 1)];
    for (const s of [a, b]) queryClient.setQueryData(spotKeys.one(ORG, s.id), s);
    store.getState().editSpot(ORG, a.id, (d) => ({ ...d, name: 'A, renamed' }));
    void store.getState().askPublishSpot(ORG, a.id);
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!({ spot: { ...a, name: 'A, renamed', version: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().publishing.spot).toMatchObject({ spotId: 'spt_a' });

    // A search or a hash on the same page keeps it; browser Back to the spots list does not.
    navigated({ pathChanged: false });
    expect(store.getState().publishing.spot).toMatchObject({ spotId: 'spt_a' });
    navigated({ pathChanged: true });
    expect(store.getState().publishing.spot).toBeNull();

    store.getState().editSpot(ORG, b.id, (d) => ({ ...d, name: 'B, renamed' }));
    void store.getState().askPublishSpot(ORG, b.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls[2]).toMatchObject({ name: 'save_spot', input: { spotId: 'spt_b', name: 'B, renamed' } });
    answers[2]!({ spot: { ...b, name: 'B, renamed', version: 2 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls[3]).toEqual({ name: 'preview_publish', input: { drafts: [{ kind: 'spot', id: 'spt_b', version: 2 }] } });
    // The first spot's screens, read late, are no one's.
    answers[1]!({ screens: [], unchanged: 0, failed: [], groups: [], samples: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().publishing.spot).toMatchObject({ spotId: 'spt_b' });
    expect(store.getState().publishing.spot?.preview).toBeUndefined();
  });

  it('a spot still saving when the page is left asks nothing on the next page (#849)', async () => {
    const { store, queryClient } = editorAndPublishing();
    let navigated: (e: { pathChanged: boolean }) => void = () => {};
    connectPublishing(store as never, { router: { subscribe: (_: string, fn: typeof navigated) => (navigated = fn) } } as never);
    const a = spot('spt_a', 4);
    queryClient.setQueryData(spotKeys.one(ORG, a.id), a);
    store.getState().editSpot(ORG, a.id, (d) => ({ ...d, name: 'A, renamed' }));
    void store.getState().askPublishSpot(ORG, a.id);
    await vi.advanceTimersByTimeAsync(0);
    navigated({ pathChanged: true });
    answers[0]!({ spot: { ...a, name: 'A, renamed', version: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    // Saved, as the edit should be, but not asked about.
    expect(store.getState().spotEditor.drafts.spt_a).toMatchObject({ version: 5, state: { kind: 'saved' } });
    expect(store.getState().publishing.spot).toBeNull();
    expect(calls.map((c) => c.name)).toEqual(['save_spot']);
  });

  it('a spot whose screens could not be read is still published when confirmed, as any publish is (#849)', async () => {
    const { store, queryClient } = editorAndPublishing();
    const a = spot('spt_a', 4);
    queryClient.setQueryData(spotKeys.one(ORG, a.id), a);
    void store.getState().askPublishSpot(ORG, a.id);
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!({ error: 'internal', message: 'down' }, 500);
    await vi.waitFor(() => expect(store.getState().publishing.spot?.preview).toBeNull());
    void store.getState().confirmPublishSpot();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.at(-1)).toEqual({ name: 'publish', input: { drafts: [{ kind: 'spot', id: 'spt_a', version: 4 }] } });
  });

  it('editing another spot sends the edit left waiting on the first, not dropping it', async () => {
    const { store, queryClient } = editorAndPublishing();
    const [a, b] = [spot('spt_a', 4), spot('spt_b', 1)];
    for (const s of [a, b]) queryClient.setQueryData(spotKeys.one(ORG, s.id), s);
    store.getState().editSpot(ORG, a.id, (d) => ({ ...d, name: 'A, renamed' }));
    store.getState().editSpot(ORG, b.id, (d) => ({ ...d, name: 'B, renamed' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toMatchObject([{ name: 'save_spot', input: { spotId: 'spt_a', name: 'A, renamed', ifVersion: 4 } }]);
    expect(store.getState().spotEditor.drafts.spt_a?.edit.name).toBe('A, renamed');
  });
});

describe('copy shrunk to fit (#456)', () => {
  const alert: TemplateManifest = {
    id: 'alert',
    version: '1.4.0',
    name: 'Alert',
    fields: {
      headline: { type: 'text', label: 'Headline', default: 'Evacuate', maxLength: 40 },
      instructions: { type: 'text', label: 'Instructions', default: 'Use the stairs.', maxLength: 240 },
    },
    duration: { defaultMs: 60000, minMs: 10000, maxMs: 3600000 },
    orientations: ['landscape'],
    uses: [],
    background: '#111827',
  };

  /** A later Alert that adds a text field the one the spot is on does not have. */
  const alertNext: TemplateManifest = {
    ...alert,
    version: '1.5.0',
    fields: { ...alert.fields, issuer: { type: 'text', label: 'Issuer', default: 'Facilities', maxLength: 60 } },
  };

  /** The API's answer to a publish that was made. */
  const PUBLISHED = {
    publish: { id: 'pub_1', revision: 1, screens: 1, previousId: null },
    promoted: [],
    held: [],
    removed: [],
    removedDataSources: [],
    screens: [{ screenId: 'scr_1', outcome: 'updated', problems: [] }],
  };
  beforeEach(() => toasts.warning.mockClear());

  /** An Alert spot staged in the editor: `report` is its template's fit message, `form` its fields as drawn. */
  function staged() {
    const queryClient = new QueryClient();
    let hear: (e: unknown) => void = () => {};
    vi.stubGlobal('window', { addEventListener: (_: string, f: (e: unknown) => void) => (hear = f) });
    const store = createStore<SpotEditorSlice & PublishingSlice & VersionMoveSlice>()((set, get) => ({
      ...createSpotEditorSlice(set as never, get as never, { router, queryClient } as never),
      ...createPublishingSlice(set as never, get as never, { router, queryClient } as never),
      ...createVersionMoveSlice(set as never, get as never, { router, queryClient } as never),
      orgs: initialOrgs,
    }));
    const lunch: SpotView = {
      ...spot('spt_alert', 3),
      name: 'Fire drill',
      kind: 'template',
      url: null,
      templateVersionId: 'tv_alert',
      data: {},
      assets: {},
      bindings: {},
    };
    queryClient.setQueryData(spotKeys.one(ORG, lunch.id), lunch);
    queryClient.setQueryData(templatesQuery(ORG).queryKey, {
      templates: [
        {
          versions: [
            { id: 'tv_alert', status: 'approved', manifest: alert },
            { id: 'tv_alert_next', status: 'approved', manifest: alertNext },
          ],
        },
      ],
    } as never);
    const frame: Window = { postMessage: () => {} } as never;
    store.getState().attachStage({ frame, orgId: ORG, spotId: lunch.id, orientation: 'landscape' });
    const report = (fields: string[], scale: unknown) =>
      hear({ origin: 'http://cms.test', source: frame, data: { sfPreview: PREVIEW_PROTOCOL, type: 'fit', spot: lunch.id, fields, scale } });
    const form = (fields = alert.fields, draft = draftOf(lunch)) => {
      const el = createElement(FieldForm, {
        spotId: lunch.id,
        fields,
        shown: fields,
        draft,
        assets: [],
        onChange: () => {},
      });
      // A server render reads a store's initial state: the form is drawn from one that starts as the store is now.
      const provider: ComponentProps<typeof StoreProvider> = { store: createStore(() => store.getState()) as never, children: el };
      return renderToStaticMarkup(createElement(StoreProvider, provider));
    };
    return { store, lunch, report, form };
  }

  it('warns on a field its template reports below 0.6 until a later report clears it, and Publish warns, naming the spot and field, then publishes', async () => {
    const { store, lunch, report, form } = staged();
    const warning = (field: string) => new RegExp(`id="field-${field}-fit"[^>]*>.*?This copy is shrunk to (\\d+)% to fit\\. Shorten it\\.`).exec(form())?.[1];

    report(['headline', 'instructions'], 0.42);
    expect([warning('headline'), warning('instructions')]).toEqual(['42', '42']);
    expect(form()).toMatch(/aria-describedby="field-instructions-fit"/);
    // A report that does not read changes nothing; a later one for a field replaces its earlier one.
    report(['instructions'], 3);
    report(['headline'], 1);
    expect([warning('headline'), warning('instructions')]).toEqual([undefined, '42']);
    report(['instructions'], 0.6);
    expect(warning('instructions')).toBeUndefined();

    report(['instructions'], 0.42);
    const done = store.getState().publishSpot(ORG, lunch.id);
    await vi.advanceTimersByTimeAsync(0);
    // Said once published, not before.
    expect(toasts.warning).not.toHaveBeenCalled();
    answers[0]!(PUBLISHED);
    expect(await done).toBe(true);
    expect(toasts.warning).toHaveBeenCalledWith(
      'Fire drill has copy shrunk to fit',
      expect.objectContaining({ description: expect.stringMatching(/^Instructions at 42%\. It is published as it is/) }),
    );
    expect(calls).toEqual([{ name: 'publish', input: { drafts: [{ kind: 'spot', id: lunch.id, version: 3 }] } }]);
  });

  it('says nothing of the shrunk copy when the publish is cancelled at the sample-text question', async () => {
    const { store, lunch, report } = staged();
    report(['instructions'], 0.42);
    const done = store.getState().publishSpot(ORG, lunch.id);
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!(
      {
        error: 'sample_text',
        message: 'still holding sample text',
        details: { spots: [{ id: lunch.id, name: 'Fire drill', version: 3, fields: ['headline'] }] },
      },
      409,
    );
    await vi.waitFor(() => expect(store.getState().publishing.sampleCheck).not.toBeNull());
    store.getState().dropSampleCheck();
    expect(await done).toBe(false);
    expect(toasts.warning).not.toHaveBeenCalled();
  });

  it('says nothing of the shrunk copy when the publish fails', async () => {
    const { store, lunch, report } = staged();
    report(['instructions'], 0.42);
    const done = store.getState().publishSpot(ORG, lunch.id);
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!({ error: 'conflict', message: 'changed', details: { id: lunch.id, version: 4 } }, 409);
    expect(await done).toBe(false);
    expect(toasts.warning).not.toHaveBeenCalled();
  });

  it("keeps only fields the template's manifest declares, so a field it makes up never reaches the publish warning", async () => {
    const { store, lunch, report } = staged();
    report(['<b>Call 555-0100</b>', 'instructions'], 0.42);
    report(
      Array.from({ length: 100 }, (_, i) => `made-up ${i}`),
      0.1,
    );
    expect(store.getState().spotEditor.fits).toEqual({ [lunch.id]: { instructions: 0.42 } });

    const done = store.getState().publishSpot(ORG, lunch.id);
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!(PUBLISHED);
    expect(await done).toBe(true);
    expect(toasts.warning).toHaveBeenCalledTimes(1);
    expect(toasts.warning.mock.calls[0]?.[1]?.description).toMatch(/^Instructions at 42%\. It is published as it is/);
  });

  it('during a Version move, keeps a report on a field only the version moved to declares, and still drops a made-up one', () => {
    const { store, lunch, report, form } = staged();
    store.getState().pickSpotVersion(ORG, lunch.id, 'tv_alert_next');
    const moved = store.getState().versionMove.moving[lunch.id]!.edit;
    report(['issuer', 'made-up'], 0.42);
    expect(store.getState().spotEditor.fits).toEqual({ [lunch.id]: { issuer: 0.42 } });
    expect(form(alertNext.fields, moved)).toMatch(/id="field-issuer-fit"[^>]*>.*?This copy is shrunk to 42% to fit\. Shorten it\./);
  });
});

describe('an edit after a conflict (#669)', () => {
  it('is kept and never sent: no autosave waits for it, and the header says the spot changed, not "Unsaved changes"', async () => {
    const queryClient = new QueryClient();
    const store = createStore<SpotEditorSlice>()((set, get) => createSpotEditorSlice(set as never, get as never, { router, queryClient } as never));
    const a = spot('spt_a', 4);
    queryClient.setQueryData(spotKeys.one(ORG, a.id), a);
    vi.stubGlobal('fetch', (url: string, init: { body: string }) => {
      calls.push({ name: url.split('/').at(-1) ?? '', input: JSON.parse(init.body) });
      const conflict = { error: 'conflict', message: 'spot spt_a changed since; it is at version 5', details: { id: 'spt_a', version: 5 } };
      return Promise.resolve(new Response(JSON.stringify(conflict), { status: 409 }));
    });
    store.getState().editSpot(ORG, a.id, (d) => ({ ...d, name: 'Mine' }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.map((c) => c.name)).toEqual(['save_spot']);

    store.getState().editSpot(ORG, a.id, (d) => ({ ...d, name: 'Mine, still' }));
    // The stage's redraw goes; a save of a draft that can never be sent would still be waiting.
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(0);
    const d = store.getState().spotEditor.drafts.spt_a!;
    expect(d.edit.name).toBe('Mine, still');
    expect(saveWord(d.state)).toBe('Not saved: changed since you opened it');
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.map((c) => c.name)).toEqual(['save_spot']);
  });
});

describe('the stage (review of #97)', () => {
  it("says so when what a playlist's preview needs cannot be loaded, instead of waiting for the player", async () => {
    const queryClient = new QueryClient();
    let hear: (e: unknown) => void = () => {};
    vi.stubGlobal('window', { addEventListener: (_: string, f: (e: unknown) => void) => (hear = f) });
    const store = createStore<SpotEditorSlice & { playlistStageDraft: () => Promise<never> }>()((set, get) => ({
      ...createSpotEditorSlice(set as never, get as never, { router: {}, queryClient } as never),
      playlistStageDraft: () => Promise.reject(new Error('get_spot_preview failed: 500')),
    }));
    const frame: Window = { postMessage: () => {} } as never;
    store.getState().attachStage({ frame, orgId: ORG, playlistId: 'pls_a', orientation: 'landscape' });
    hear({ origin: 'http://cms.test', source: frame, data: { sfPreview: PREVIEW_PROTOCOL, type: 'listening' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().spotEditor.stageError).toBe('what it needs did not load (get_spot_preview failed: 500)');
  });

  it('holds an image still being checked and says why, as a publish refuses it; it posts nothing the player cannot fetch', async () => {
    const queryClient = new QueryClient();
    let hear: (e: unknown) => void = () => {};
    vi.stubGlobal('window', { addEventListener: (_: string, f: (e: unknown) => void) => (hear = f) });
    // The stage plays an open review of the agent's (#264), or a Version move being chosen (#451): their slices are there, with none open.
    const store = createStore<SpotEditorSlice & AgentSlice & VersionMoveSlice>()((set, get) => ({
      ...createSpotEditorSlice(set as never, get as never, { router: {}, queryClient } as never),
      ...createAgentSlice(set as never, get as never, { router: {}, queryClient } as never),
      ...createVersionMoveSlice(set as never, get as never, { router: {}, queryClient } as never),
    }));
    const sha = 'b'.repeat(64);
    const image: SpotView = { ...spot('spt_img', 1), kind: 'image', url: null, assetId: 'ast_new' };
    const asset: AssetView = {
      id: 'ast_new',
      name: 'new.jpg',
      kind: 'image',
      status: 'pending',
      sha256: sha,
      type: 'image/jpeg',
      size: 2000,
      width: 1920,
      height: 1080,
      durationMs: null,
      renditions: [{ orientation: 'landscape', sha256: sha, type: 'image/jpeg', size: 2000, width: 1920, height: 1080, sample: null }],
      createdAt: 0,
      updatedAt: 0,
      usageCount: 1,
    };
    queryClient.setQueryData(spotKeys.one(ORG, image.id), image);
    queryClient.setQueryData(templatesQuery(ORG).queryKey, { templates: [] });
    queryClient.setQueryData(assetsQuery(ORG).queryKey, { assets: [asset] });
    queryClient.setQueryData(spotPreviewQuery(ORG, { orientation: 'landscape' }).queryKey, {
      preview: { templates: {}, files: {}, dataSources: [] },
      brandKitId: null,
      problems: [],
      timezone: 'Europe/London',
    });
    const posted: unknown[] = [];
    const frame: Window = { postMessage: (m: never) => posted.push(m) } as never;
    const held = new Promise<void>((resolve) => store.subscribe((s) => s.spotEditor.holding && resolve()));
    store.getState().attachStage({ frame, orgId: ORG, spotId: image.id, orientation: 'landscape' });
    hear({ origin: 'http://cms.test', source: frame, data: { sfPreview: PREVIEW_PROTOCOL, type: 'listening' } });
    await held;
    expect(store.getState().spotEditor.refusals).toEqual(['Asset ast_new is still being checked']);
    expect(posted).toEqual([]);
  });
});

describe('a stage out of view (#342)', () => {
  it("posts only to a frame in view: a draft compiled out of view (its warnings kept current), or the player's failure there, is posted when the frame is seen", async () => {
    const queryClient = new QueryClient();
    let hear: (e: unknown) => void = () => {};
    vi.stubGlobal('window', { addEventListener: (_: string, f: (e: unknown) => void) => (hear = f) });
    const manifest = { screen: 'preview' } as unknown as ScreenManifest;
    let compiles = 0;
    let finish = () => {};
    let compiled = Promise.resolve();
    const store = createStore<SpotEditorSlice & { playlistStageDraft: () => Promise<{ manifest: ScreenManifest; problems: string[] }> }>()((set, get) => ({
      ...createSpotEditorSlice(set as never, get as never, { router: {}, queryClient } as never),
      playlistStageDraft: async () => {
        compiles++;
        await compiled;
        return { manifest, problems: [] };
      },
    }));
    const posted: unknown[] = [];
    // The frame's box in a 390×280 window: `top` moves it, as a scroll or a resize does.
    let top = 0;
    vi.stubGlobal('window', { addEventListener: (_: string, f: (e: unknown) => void) => (hear = f), innerWidth: 390, innerHeight: 280 });
    const frame: Window = {
      postMessage: (m: never) => posted.push(m),
      frameElement: { getBoundingClientRect: () => ({ top, bottom: top + 100, left: 0, right: 390 }) },
    } as never;
    const say = (data: Record<string, unknown>) => hear({ origin: 'http://cms.test', source: frame, data: { sfPreview: PREVIEW_PROTOCOL, ...data } });
    store.getState().attachStage({ frame, orgId: ORG, playlistId: 'pls_a', orientation: 'landscape' });
    store.getState().seeStage(false);
    say({ type: 'listening' });
    await vi.advanceTimersByTimeAsync(0);
    // Compiled, so the playlist's row warnings are current, but not posted.
    expect([compiles, posted.length]).toEqual([1, 0]);

    store.getState().seeStage(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(posted).toHaveLength(1);

    // Moved out of view while it compiled: kept for when it is back.
    compiled = new Promise((resolve) => (finish = resolve));
    store.getState().redrawStage();
    await vi.advanceTimersByTimeAsync(100);
    store.getState().seeStage(false);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(posted).toHaveLength(1);
    compiled = Promise.resolve();
    store.getState().seeStage(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(posted).toHaveLength(2);

    // Resized while it compiled, the frame now below the window, before the observer says so: its box is measured, not trusted (re-check of #387).
    compiled = new Promise((resolve) => (finish = resolve));
    store.getState().redrawStage();
    await vi.advanceTimersByTimeAsync(100);
    top = 300;
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(posted).toHaveLength(2);
    compiled = Promise.resolve();
    top = 0;
    store.getState().seeStage(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(posted).toHaveLength(3);

    // Scrolled away while it plays: the player cannot draw there, which is not the draft's fault.
    store.getState().seeStage(false);
    say({ type: 'error', message: 'pls_a: not ready within 2000 ms' });
    expect(store.getState().spotEditor.stageError).toBeNull();
    store.getState().seeStage(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(posted).toHaveLength(4);
    // In view, a failure is the stage's to say.
    say({ type: 'error', message: 'pls_a: not ready within 2000 ms' });
    expect(store.getState().spotEditor.stageError).toBe('pls_a: not ready within 2000 ms');
  });
});

describe('a date not picked yet (review of #192)', () => {
  const countdown: TemplateManifest = {
    id: 'countdown',
    version: '1.0.0',
    name: 'Countdown',
    fields: {
      target: { type: 'datetime', label: 'Target' },
      title: { type: 'text', label: 'Title', default: 'Launch', maxLength: 20 },
      events: { type: 'list', label: 'Events', item: { name: { type: 'text', label: 'Name' }, at: { type: 'datetime', label: 'At' } }, default: [] },
    },
    duration: { defaultMs: 8000, minMs: 4000, maxMs: 60000 },
    orientations: ['landscape'],
    uses: [],
    background: '#000',
  };

  /** The editor on a countdown spot holding `data` and `bindings`, as get_spot gave it at version 1. */
  function editing(data: Record<string, unknown>, bindings: SpotView['bindings'] = {}) {
    const queryClient = new QueryClient();
    const store = createStore<SpotEditorSlice>()((set, get) => createSpotEditorSlice(set as never, get as never, { router, queryClient } as never));
    const launch: SpotView = { ...spot('spt_launch', 1), kind: 'template', url: null, templateVersionId: 'tv_countdown', data, assets: {}, bindings };
    queryClient.setQueryData(spotKeys.one(ORG, launch.id), launch);
    queryClient.setQueryData(templatesQuery(ORG).queryKey, {
      templates: [{ versions: [{ id: 'tv_countdown', status: 'approved', manifest: countdown }] }],
    } as never);
    return { store, launch };
  }

  it('saves an edit to a spot whose datetime is not picked, as the server takes it, and says under the field that it needs one', async () => {
    const { store, launch } = editing({ target: '' });
    store.getState().editSpot(ORG, launch.id, (d) => ({ ...d, data: { ...d.data, title: 'Doors open' } }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toMatchObject([{ name: 'save_spot', input: { spotId: launch.id, data: { target: '', title: 'Doors open' }, ifVersion: 1 } }]);
    expect(fieldProblems(countdown.fields, { data: { target: '', title: 'Doors open' }, assets: {}, bindings: {} })).toEqual(
      new Map([['target', ['field "target" has no date and time yet']]]),
    );

    // A title over its limit is still held back, as the server would refuse it.
    answers[0]!({ spot: { ...launch, data: { target: '', title: 'Doors open' }, version: 2 } });
    await vi.advanceTimersByTimeAsync(0);
    store.getState().editSpot(ORG, launch.id, (d) => ({ ...d, data: { ...d.data, title: 'x'.repeat(21) } }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(1);
  });

  it('holds back a bound datetime with no fallback, as the server refuses it, rather than send a save it will refuse', async () => {
    const { store, launch } = editing({ target: '' }, { target: { dataSourceId: 'src_events', path: 'next.start' } });
    store.getState().editSpot(ORG, launch.id, (d) => ({ ...d, data: { ...d.data, title: 'Doors open' } }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual([]);
    store.getState().editSpot(ORG, launch.id, (d) => ({ ...d, data: { ...d.data, target: '2026-12-24T18:00' } }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toMatchObject([{ name: 'save_spot', input: { data: { target: '2026-12-24T18:00', title: 'Doors open' } } }]);
  });

  it('saves a new list row whose datetime is not picked yet, and still holds back a row the server would refuse for another reason', async () => {
    const { store, launch } = editing({ target: '', events: [] });
    store.getState().editSpot(ORG, launch.id, (d) => ({ ...d, data: { ...d.data, events: [{ name: '', at: '' }] } }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toMatchObject([{ name: 'save_spot', input: { data: { target: '', events: [{ name: '', at: '' }] } } }]);
    answers[0]!({ spot: { ...launch, data: { target: '', events: [{ name: '', at: '' }] }, version: 2 } });
    await vi.advanceTimersByTimeAsync(0);
    store.getState().editSpot(ORG, launch.id, (d) => ({ ...d, data: { ...d.data, events: [{ name: 7, at: '' }] } }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(1);
  });
});

describe('an edit after a save, once someone else has saved since (review of #153, 1)', () => {
  it('builds on what the page shows, at the version it shows: never an old value with the newer version', async () => {
    const queryClient = new QueryClient();
    const store = createStore<SpotEditorSlice>()((set, get) => createSpotEditorSlice(set as never, get as never, { router, queryClient } as never));
    const v4 = spot('spt_a', 4);
    queryClient.setQueryData(spotKeys.one(ORG, v4.id), v4);
    const cached = () => queryClient.getQueryData<SpotView>(spotKeys.one(ORG, v4.id))!;
    /** What the page shows for the spot as the cache holds it. */
    const onPage = () => spotShown(store.getState().spotEditor, ORG, cached()) ?? draftOf(cached());
    /** A keystroke in the name field: what it shows, and one more character. */
    const type = (key: string) => {
      const name = `${onPage().name}${key}`;
      store.getState().editSpot(ORG, cached().id, (d) => ({ ...d, name }));
    };

    store.getState().editSpot(ORG, cached().id, (d) => ({ ...d, name: 'Mine' }));
    void store.getState().saveSpotDraft(v4.id);
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!({ spot: { ...v4, name: 'Mine', version: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(onPage().name).toBe('Mine');

    // Someone else renames it; the page reads it again (focus, a publish).
    queryClient.setQueryData(spotKeys.one(ORG, v4.id), { ...v4, name: 'Theirs', version: 6 });
    expect(onPage().name).toBe('Theirs');
    type('!');
    void store.getState().saveSpotDraft(v4.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.at(-1)).toMatchObject({ name: 'save_spot', input: { name: 'Theirs!', ifVersion: 6 } });
  });

  it('with nobody else saving, the next edit builds on the saved draft, at the version it saved', async () => {
    const queryClient = new QueryClient();
    const store = createStore<SpotEditorSlice>()((set, get) => createSpotEditorSlice(set as never, get as never, { router, queryClient } as never));
    const v4 = spot('spt_a', 4);
    queryClient.setQueryData(spotKeys.one(ORG, v4.id), v4);
    store.getState().editSpot(ORG, v4.id, (d) => ({ ...d, name: 'Mine ' }));
    void store.getState().saveSpotDraft(v4.id);
    await vi.advanceTimersByTimeAsync(0);
    // The server trims the name; the page keeps the space just typed.
    answers[0]!({ spot: { ...v4, name: 'Mine', version: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    const v5 = queryClient.getQueryData<SpotView>(spotKeys.one(ORG, v4.id))!;
    expect(spotShown(store.getState().spotEditor, ORG, v5)?.name).toBe('Mine ');
    store.getState().editSpot(ORG, v5.id, (d) => ({ ...d, name: `${d.name}two` }));
    void store.getState().saveSpotDraft(v4.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.at(-1)).toMatchObject({ name: 'save_spot', input: { name: 'Mine two', ifVersion: 5 } });
  });
});

describe('a place picked while a typed edit saves (re-check of #153, 2)', () => {
  it('binds on top of the edit as saved, at the version it saved, not on the spot as it was when the pick began', async () => {
    const queryClient = new QueryClient();
    const store = sourceStore(queryClient);
    const manifest = news as unknown as TemplateManifest;
    const v4: SpotView = { ...spot('spt_news', 4), kind: 'template', templateVersionId: 'tpv_news', url: null, data: {}, assets: {}, bindings: {} };
    queryClient.setQueryData(spotKeys.one(ORG, v4.id), v4);
    let read: (v: unknown) => void = () => {};
    vi.mocked(getDataSource).mockImplementation(() => new Promise((resolve) => (read = resolve)) as never);

    store.getState().editSpot(ORG, v4.id, (d) => ({ ...d, name: 'Typed' }));
    void store.getState().saveSpotDraft(v4.id);
    await vi.advanceTimersByTimeAsync(0);
    // The pick starts from the page's spot at 4, then waits on the source's read.
    const binding = store
      .getState()
      .connectSource({ orgId: ORG, spot: v4, manifest, source: 'source', live: liveSources(manifest.live!).source! }, 'dsrc_news');
    await vi.advanceTimersByTimeAsync(0);
    // Meanwhile the typed edit's save is answered: the spot is at 5.
    answers[0]!({ spot: { ...v4, name: 'Typed', version: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    read({ dataSource: { id: 'dsrc_news' }, snapshot: null });
    await binding;
    expect(store.getState().spotEditor.drafts.spt_news).toMatchObject({
      version: 5,
      edit: { name: 'Typed', bindings: { items: { dataSourceId: 'dsrc_news' } } },
    });
  });
});

describe('a template with two sources (#193)', () => {
  it("keeps each picker to itself, and binds a source's fields only, leaving the other source's bindings", async () => {
    const queryClient = new QueryClient();
    const store = sourceStore(queryClient);
    const weather = { label: 'Weather', source: 'open-meteo', fields: { temp: 'current.temperature_2m' }, place: 'city' } as const;
    const headlines = { label: 'Headlines', source: 'rss', fields: { items: 'items' } } as const;
    const manifest: TemplateManifest = { ...(news as unknown as TemplateManifest), live: { sources: { weather, headlines } } };
    const v4: SpotView = {
      ...spot('spt_frame', 4),
      kind: 'template',
      templateVersionId: 'tpv_frame',
      url: null,
      data: {},
      assets: {},
      bindings: { temp: { dataSourceId: 'weather-1', path: 'current.temperature_2m' } },
    };
    queryClient.setQueryData(spotKeys.one(ORG, v4.id), v4);
    vi.mocked(getDataSource).mockResolvedValue({ dataSource: { id: 'dsrc_news' }, snapshot: null } as never);
    const at = (source: string) => ({ spot: v4, source });

    store.getState().editFeed(at('headlines'), { feedUrl: 'https://feeds.example.com/world.rss' });
    store.getState().openFeedForm(at('weather'), true);
    expect(sourceStateOf(store.getState().spotSource, at('headlines'))).toMatchObject({ feedUrl: 'https://feeds.example.com/world.rss', adding: false });
    expect(sourceStateOf(store.getState().spotSource, at('weather'))).toMatchObject({ feedUrl: '', adding: true });

    await store.getState().connectSource({ orgId: ORG, spot: v4, manifest, source: 'headlines', live: headlines }, 'dsrc_news');
    expect(store.getState().spotEditor.drafts.spt_frame?.edit.bindings).toEqual({
      temp: { dataSourceId: 'weather-1', path: 'current.temperature_2m' },
      items: { dataSourceId: 'dsrc_news', path: 'items' },
    });
    // The bind closed the headlines picker only.
    expect(sourceStateOf(store.getState().spotSource, at('headlines')).focusChange).toBe(true);
    expect(sourceStateOf(store.getState().spotSource, at('weather')).adding).toBe(true);
  });
});

describe('the Source section of a template with two named sources (#193)', () => {
  it('gives every control an id of its own, even when one source is named like another with a suffix', () => {
    // A table source `a` and a feed source `a-table`: "source-" + name + "-table-url" would be the same for both.
    const item = { title: { type: 'text', label: 'Title' } } as const;
    const manifest: TemplateManifest = {
      ...(news as unknown as TemplateManifest),
      fields: { rows: { type: 'list', label: 'Rows', default: [], item }, items: { type: 'list', label: 'Headlines', default: [], item } },
      live: {
        sources: {
          a: { label: 'Menu', source: 'table', fields: { rows: 'rows' } },
          'a-table': { label: 'News', source: 'rss', fields: { items: 'items' } },
        },
      },
    };
    const frame: SpotView = { ...spot('spt_frame', 1), kind: 'template', templateVersionId: 'tpv_frame', url: null, data: {}, assets: {}, bindings: {} };
    const queryClient = new QueryClient();
    queryClient.setQueryData(dataSourceKeys.all(ORG), { dataSources: [] });
    // Both forms open: the table's link form and, with no feed in the org, the feed's.
    const store = sourceStore(queryClient, (s) => ({ spotId: frame.id, pickers: { a: { ...sourceStateOf(s, { spot: frame, source: 'a' }), adding: true } } }));
    const section = createElement(SourceSection, {
      orgId: ORG,
      spot: frame,
      manifest,
      live: manifest.live!,
      draft: draftOf(frame),
      assets: [],
      canManage: true,
      onChange: () => {},
    });
    // StoreProvider's props name its children; built apart, as createElement's arguments cannot satisfy them.
    const provider: ComponentProps<typeof StoreProvider> = { store: store as never, children: section };
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(StoreProvider, provider)));
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(4);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });
});

describe('deleting a spot (#242)', () => {
  beforeEach(() => toasts.error.mockClear());
  /** The spot editor and the agent's slices, with a router that records where it went. */
  function deletable() {
    const queryClient = new QueryClient();
    const went: string[] = [];
    const at = { ...router, navigate: async ({ to }: { to: string }) => void went.push(to) };
    const store = createStore<SpotEditorSlice & AgentSlice>()((set, get) => ({
      ...createSpotEditorSlice(set as never, get as never, { router: at, queryClient } as never),
      ...createAgentSlice(set as never, get as never, { router: at, queryClient } as never),
    }));
    return { store, queryClient, went };
  }
  /** Answers tool calls with a status, as the tool route does. */
  const withStatus = () => {
    const pending: ((r: Response) => void)[] = [];
    vi.stubGlobal('fetch', (url: string, init: { body: string }) => {
      calls.push({ name: url.split('/').at(-1) ?? '', input: JSON.parse(init.body) });
      return new Promise<Response>((resolve) => pending.push(resolve));
    });
    return (body: unknown, status = 200) => pending.shift()?.(new Response(JSON.stringify(body), { status }));
  };

  /**
   * Spot A open with an edit waiting to save, and Delete confirmed: the edit's save goes first (#355), answered at
   * version 5, and then the delete is on its way.
   */
  async function deleting() {
    const d = deletable();
    const reply = withStatus();
    const a = spot('spt_a', 4);
    d.queryClient.setQueryData(spotKeys.one(ORG, a.id), a);
    d.store.getState().editSpot(ORG, a.id, (e) => ({ ...e, name: 'Renamed' }));
    d.store.getState().askDeleteSpot(true);
    void d.store.getState().deleteSpot(ORG, a.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([{ name: 'save_spot', input: expect.objectContaining({ spotId: 'spt_a', name: 'Renamed', ifVersion: 4 }) }]);
    reply({ spot: { ...a, name: 'Renamed', version: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    return { ...d, reply, a };
  }

  it('saves the edit waiting to save, deletes it at the version that made, and goes to the spot library (#355)', async () => {
    const { store, queryClient, went, reply, a } = await deleting();
    // At the version its own save left, not the one the editor loaded: no "someone saved this" for its own edit.
    expect(calls.at(-1)).toEqual({ name: 'delete_spot', input: { spotId: 'spt_a', ifVersion: 5 } });
    reply({ deleted: 'spt_a' });
    await vi.advanceTimersByTimeAsync(0);
    expect(went).toEqual(['/spots']);
    expect(queryClient.getQueryData(spotKeys.one(ORG, a.id))).toBeUndefined();
    expect(store.getState().spotEditor.deleting).toEqual({ open: false, pending: false, error: null, playlists: [], savedSince: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.map((c) => c.name)).toEqual(['save_spot', 'delete_spot']);
  });

  it('waits for an autosave already on its way, and deletes at the version it made (#355)', async () => {
    const d = deletable();
    const reply = withStatus();
    const a = spot('spt_a', 4);
    d.queryClient.setQueryData(spotKeys.one(ORG, a.id), a);
    d.store.getState().editSpot(ORG, a.id, (e) => ({ ...e, name: 'Renamed' }));
    // The autosave's second passes: its save is sent, not yet answered, when Delete is pressed.
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.map((c) => c.name)).toEqual(['save_spot']);
    void d.store.getState().deleteSpot(ORG, a.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.name)).toEqual(['save_spot']);
    reply({ spot: { ...a, name: 'Renamed', version: 5 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.at(-1)).toEqual({ name: 'delete_spot', input: { spotId: 'spt_a', ifVersion: 5 } });
  });

  it('lets the autosave go once Delete starts: an edit whose save was refused sends nothing while the delete is on its way (#445)', async () => {
    const d = deletable();
    const reply = withStatus();
    const a = spot('spt_a', 4);
    d.queryClient.setQueryData(spotKeys.one(ORG, a.id), a);
    d.store.getState().editSpot(ORG, a.id, (e) => ({ ...e, name: 'Renamed' }));
    d.store.getState().askDeleteSpot(true);
    const deleted = d.store.getState().deleteSpot(ORG, a.id);
    await vi.advanceTimersByTimeAsync(0);
    // The save before the delete is refused: the delete goes at the version loaded.
    reply({ error: 'conflict', message: 'spot spt_a has changed since you read it' }, 409);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.name)).toEqual(['save_spot', 'delete_spot']);
    // Past the autosave's second, with the delete still on its way: no save races it.
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.map((c) => c.name)).toEqual(['save_spot', 'delete_spot']);
    reply({ error: 'conflict', message: 'spot spt_a has changed since you read it' }, 409);
    expect(await deleted).toBe(false);
    // Refused, the edit still unsaved waits to save again.
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.map((c) => c.name)).toEqual(['save_spot', 'delete_spot', 'save_spot']);
  });

  it('sends no delete without a version: a spot not loaded here is refused before any call (#355)', async () => {
    const d = deletable();
    withStatus();
    d.store.getState().askDeleteSpot(true);
    expect(await d.store.getState().deleteSpot(ORG, 'spt_unread')).toBe(false);
    expect(calls).toEqual([]);
    expect(d.store.getState().spotEditor.deleting).toMatchObject({ open: true, pending: false, error: expect.stringMatching(/not loaded here/) });
  });

  it('names the playlists that play it when refused', async () => {
    const { store, went, reply } = await deleting();
    reply(
      {
        error: 'conflict',
        message: 'spot spt_a is in 2 playlists: "Lunch", "Main"; take it out of them first',
        details: {
          playlists: [
            { id: 'pls_lunch', name: 'Lunch' },
            { id: 'pls_main', name: 'Main' },
          ],
        },
      },
      409,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().spotEditor.deleting).toEqual({
      open: true,
      pending: false,
      error: expect.stringMatching(/^Playlists play this spot/),
      playlists: [
        { id: 'pls_lunch', name: 'Lunch' },
        { id: 'pls_main', name: 'Main' },
      ],
      savedSince: false,
    });
    expect(went).toEqual([]);
  });

  it('says someone saved it since, when the delete is refused at its version', async () => {
    const { store, went, reply } = await deleting();
    reply({ error: 'conflict', message: 'spot spt_a changed since; it is at version 5', details: { id: 'spt_a', version: 5 } }, 409);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().spotEditor.deleting).toMatchObject({
      open: true,
      error: expect.stringMatching(/^Someone saved this spot since you opened it/),
      playlists: [],
      savedSince: true,
    });
    expect(went).toEqual([]);
  });

  /** A fill's first try, spot A at version 1, and Try another template pressed: its delete on its way. */
  async function tryingAnother() {
    const d = deletable();
    const reply = withStatus();
    const a = spot('spt_a', 1);
    d.queryClient.setQueryData(spotKeys.one(ORG, a.id), a);
    d.store.setState(
      (s) =>
        ({
          agent: {
            ...s.agent,
            filled: { spt_a: { kind: 'fill', marks: {}, photo: null, link: 'https://example.com/flyer', uploading: false, uploadError: null } },
          },
        }) as never,
    );
    void d.store.getState().fillWithAnother(ORG, a.id);
    await vi.advanceTimersByTimeAsync(0);
    return { ...d, reply, a };
  }

  it("deletes a fill's first try on Try another template, then opens New spot with the same material", async () => {
    const { store, went, reply } = await tryingAnother();
    expect(calls).toEqual([{ name: 'delete_spot', input: { spotId: 'spt_a', ifVersion: 1 } }]);
    reply({ deleted: 'spt_a' });
    await vi.advanceTimersByTimeAsync(0);
    expect(went).toEqual(['/spots', '/spots']);
    expect(store.getState().spotEditor.newSpot.open).toBe(true);
    expect(store.getState().agent.fill).toMatchObject({ link: 'https://example.com/flyer', again: true });
    expect(store.getState().agent.filled.spt_a).toBeUndefined();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it('says the first try was kept, and why, when Try another template cannot delete it, then opens New spot', async () => {
    const { store, went, reply } = await tryingAnother();
    reply({ error: 'conflict', message: 'spot spt_a is in a playlist: "Lunch"', details: { playlists: [{ id: 'pls_lunch', name: 'Lunch' }] } }, 409);
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts.error).toHaveBeenCalledWith('The first try was kept', { description: expect.stringMatching(/^Playlists play this spot.* Lunch\.$/) });
    expect(store.getState().spotEditor.deleting).toEqual({ open: false, pending: false, error: null, playlists: [], savedSince: false });
    expect(store.getState().spotEditor.newSpot.open).toBe(true);
    expect(went).toEqual(['/spots']);
  });

  it('says where the first try is when someone saved it since: not to reload it, since they are on the spot library (#355)', async () => {
    const { reply } = await tryingAnother();
    reply({ error: 'conflict', message: 'spot spt_a changed since; it is at version 2', details: { id: 'spt_a', version: 2 } }, 409);
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts.error).toHaveBeenCalledWith('The first try was kept', { description: expect.stringMatching(/find it in the spot library/) });
    expect(toasts.error.mock.calls[0]?.[1]?.description).not.toMatch(/Reload/);
  });
});
