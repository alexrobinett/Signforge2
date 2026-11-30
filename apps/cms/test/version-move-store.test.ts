// Version moves in the CMS (#451): the editor's picker shows a move as the server would make it and saves it, version
// and content, in one save_spot; Cancel saves nothing; the Spots list's bulk move moves the spots that fit, each at
// the version read, and lists the rest with what each needs. "Newest" is by semver, not registration order. Tool
// calls go through a stubbed `fetch`, answered by the test.
import { PREVIEW_PROTOCOL, type ScreenManifest, type TemplateManifest } from '@signforge/contract';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { compilePreview, type SpotView, type TemplateView, versionPlace } from '../src/lib/spots';
import { assetsQuery, spotKeys, spotPreviewQuery, templatesQuery } from '../src/queries/spots';
import { getSpots } from '../src/server/spots.functions';
import { createAgentSlice, type AgentSlice } from '../src/state/agent';
import { createSpotEditorSlice, spotShown, type SpotEditorSlice } from '../src/state/spot-editor';
import { createVersionMoveSlice, type VersionMoveSlice } from '../src/state/version-move';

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
// The stage's compile, answered by the test: the player's bundles are not here.
vi.mock('~/lib/spots', async (original) => ({ ...(await original<typeof import('~/lib/spots')>()), compilePreview: vi.fn() }));

const ORG = 'org_1';
const router = { state: { matches: [{ routeId: '/_app', loaderData: { organization: { id: ORG } } }] } };

const manifest = (version: string, fields: TemplateManifest['fields']): TemplateManifest => ({
  id: 'card',
  version,
  name: 'Card',
  fields,
  duration: { defaultMs: 8000, minMs: 4000, maxMs: 60000 },
  orientations: ['landscape'],
  uses: [],
  background: '#000',
});
const headline = { type: 'text', label: 'Headline' } as const;
const v1 = { id: 'tv_1', version: '1.0.0', status: 'approved', manifest: manifest('1.0.0', { headline, note: { type: 'text', label: 'Note' } }) };
const v2 = {
  id: 'tv_2',
  version: '2.0.0',
  status: 'approved',
  manifest: manifest('2.0.0', { headline: { ...headline, maxLength: 5 }, count: { type: 'number', label: 'Count', default: 1 } }),
};
const templates = [{ id: 'tpl_card', versions: [v1, v2] }] as unknown as TemplateView[];

const spot = (id: string, data: Record<string, unknown>): SpotView => ({
  id,
  name: id,
  kind: 'template',
  durationMs: 8000,
  templateVersionId: 'tv_1',
  data,
  assets: {},
  bindings: {},
  assetId: null,
  fit: null,
  url: null,
  sampleFields: null,
  version: 3,
  published: true,
  draftChanged: false,
  publishedAt: 0,
  createdAt: 0,
  updatedAt: 0,
});

let calls: { name: string; input: Record<string, unknown> }[] = [];
let answer: (name: string, input: Record<string, unknown>) => unknown;

function setup(spots: SpotView[], list = templates) {
  const queryClient = new QueryClient();
  const store = createStore<SpotEditorSlice & VersionMoveSlice>()((set, get) => ({
    ...createSpotEditorSlice(set as never, get as never, { router, queryClient } as never),
    ...createVersionMoveSlice(set as never, get as never, { router, queryClient } as never),
  }));
  queryClient.setQueryData(templatesQuery(ORG).queryKey, { templates: list } as never);
  // The bulk move reads the list again.
  vi.mocked(getSpots).mockResolvedValue({ spots } as never);
  for (const s of spots) queryClient.setQueryData(spotKeys.one(ORG, s.id), s);
  return { store, queryClient };
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  answer = (_, input) => ({ spot: { ...spot(String(input.spotId), {}), templateVersionId: input.templateVersionId ?? 'tv_1', version: 4 }, dropped: [] });
  vi.stubGlobal('window', { addEventListener: () => {} });
  vi.stubGlobal('location', { origin: 'http://cms.test' });
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    const name = url.split('/').at(-1) ?? '';
    const input = JSON.parse(init.body);
    calls.push({ name, input });
    const out = answer(name, input);
    return out instanceof Response ? out : new Response(JSON.stringify(out), { status: 200 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a Version move in the spot editor', () => {
  it('shows the draft on the version picked, with what it drops, and saves version and content in one save on Use version', async () => {
    const { store } = setup([spot('spt_a', { headline: 'Hi', note: 'Gone' })]);
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_2');
    expect(store.getState().versionMove.moving.spt_a).toMatchObject({
      edit: { templateVersionId: 'tv_2', data: { headline: 'Hi' } },
      dropped: ['Note'],
    });
    // Nothing is saved while the move is being chosen, an edit of it included.
    store.getState().editSpotMove('spt_a', (d) => ({ ...d, data: { ...d.data, count: 4 } }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual([]);

    await store.getState().useSpotVersion(ORG, 'spt_a');
    expect(calls).toMatchObject([
      { name: 'save_spot', input: { spotId: 'spt_a', templateVersionId: 'tv_2', data: { headline: 'Hi', count: 4 }, assets: {}, bindings: {}, ifVersion: 3 } },
    ]);
    expect(store.getState().versionMove.moving.spt_a).toBeUndefined();
  });

  it('Cancel leaves the draft as it was and saves nothing', async () => {
    const { store, queryClient } = setup([spot('spt_a', { headline: 'Hi' })]);
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_2');
    store.getState().cancelSpotMove('spt_a');
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual([]);
    const s = queryClient.getQueryData<SpotView>(spotKeys.one(ORG, 'spt_a'))!;
    expect(spotShown(store.getState().spotEditor, ORG, s)).toBeNull();
  });
  it('asks before Cancel discards edits made during the move: keep editing keeps them, discard drops them (#667)', () => {
    const { store } = setup([spot('spt_a', { headline: 'Hi' })]);
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_2');
    store.getState().editSpotMove('spt_a', (d) => ({ ...d, data: { ...d.data, count: 4 } }));
    store.getState().cancelSpotMove('spt_a');
    expect(store.getState().versionMove.moving.spt_a).toMatchObject({ asking: 'tv_1', edit: { data: { count: 4 } } });
    store.getState().keepSpotMove('spt_a');
    expect(store.getState().versionMove.moving.spt_a).toMatchObject({ asking: null, edit: { data: { count: 4 } } });
    // Picking the spot's own version is a Cancel too.
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_1');
    expect(store.getState().versionMove.moving.spt_a).toMatchObject({ asking: 'tv_1' });
    store.getState().discardSpotMove('spt_a');
    expect(store.getState().versionMove.moving.spt_a).toBeUndefined();
  });

  it('asks before picking another version discards edits made during the move: discard starts the new move from the draft (#667)', () => {
    const v3 = { id: 'tv_3', version: '1.1.0', status: 'approved', manifest: manifest('1.1.0', { headline, note: { type: 'text', label: 'Note' } }) };
    const { store } = setup([spot('spt_a', { headline: 'Hi', note: 'Kept' })], [{ id: 'tpl_card', versions: [v1, v3, v2] }] as unknown as TemplateView[]);
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_2');
    store.getState().editSpotMove('spt_a', (d) => ({ ...d, data: { ...d.data, count: 4 } }));
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_3');
    // The move and its edits stay until the answer.
    expect(store.getState().versionMove.moving.spt_a).toMatchObject({ asking: 'tv_3', edit: { templateVersionId: 'tv_2', data: { count: 4 } } });
    store.getState().keepSpotMove('spt_a');
    expect(store.getState().versionMove.moving.spt_a).toMatchObject({ asking: null, edit: { templateVersionId: 'tv_2', data: { count: 4 } } });
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_3');
    store.getState().discardSpotMove('spt_a');
    expect(store.getState().versionMove.moving.spt_a).toMatchObject({
      asking: null,
      edit: { templateVersionId: 'tv_3', data: { headline: 'Hi', note: 'Kept' } },
      dropped: [],
    });
    // A move not edited switches without asking.
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_2');
    expect(store.getState().versionMove.moving.spt_a).toMatchObject({ asking: null, edit: { templateVersionId: 'tv_2' } });
  });

  it('Change version… opens the picker with no move picked; Cancel and Use version close it (#667)', async () => {
    const { store } = setup([spot('spt_a', { headline: 'Hi' })]);
    store.getState().chooseSpotVersion('spt_a');
    expect(store.getState().versionMove).toMatchObject({ choosing: 'spt_a', moving: {} });
    store.getState().cancelSpotMove('spt_a');
    expect(store.getState().versionMove.choosing).toBeNull();

    store.getState().chooseSpotVersion('spt_a');
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_2');
    // Back to its own version, the move ends but the picker stays open.
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_1');
    expect(store.getState().versionMove).toMatchObject({ choosing: 'spt_a', moving: {} });
    store.getState().cancelSpotMove('spt_a');

    store.getState().chooseSpotVersion('spt_a');
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_2');
    await store.getState().useSpotVersion(ORG, 'spt_a');
    expect(store.getState().versionMove).toMatchObject({ choosing: null, moving: {} });
  });

  it('cancels a move with no edits without asking', () => {
    const { store } = setup([spot('spt_a', { headline: 'Hi' })]);
    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_2');
    store.getState().cancelSpotMove('spt_a');
    expect(store.getState().versionMove.moving.spt_a).toBeUndefined();
  });
});

describe('the bulk move', () => {
  it('moves each spot that fits at the version read, and lists the rest with the fields each needs', async () => {
    const { store } = setup([spot('spt_short', { headline: 'Hi' }), spot('spt_long', { headline: 'Far too long' })]);
    await store.getState().moveSpots(ORG, 'tv_1', 'tv_2');
    expect(calls).toEqual([{ name: 'save_spot', input: { spotId: 'spt_short', templateVersionId: 'tv_2', ifVersion: 3 } }]);
    expect(store.getState().versionMove.bulk).toEqual({
      from: 'tv_1',
      to: 'tv_2',
      pending: false,
      moved: 1,
      left: [{ spotId: 'spt_long', name: 'spt_long', needs: ['Headline'], error: null }],
    });
  });
});

describe('newer versions', () => {
  it('are newer by semver, not by when they were registered', () => {
    const later = { ...v1, id: 'tv_1_2', version: '1.2.0' };
    const ten = { ...v1, id: 'tv_1_10', version: '1.10.0' };
    const t = [{ id: 'tpl_card', versions: [v1, ten, later] }] as unknown as TemplateView[];
    expect(versionPlace(t, 'tv_1')?.newer?.id).toBe('tv_1_10');
    expect(versionPlace(t, 'tv_1_10')?.newer).toBeUndefined();
  });

  it('lists a spot edited since the list was read, with the refusal, and moves the rest', async () => {
    const { store } = setup([spot('spt_a', { headline: 'Hi' }), spot('spt_b', { headline: 'Yo' })]);
    const fits = answer;
    // Someone saved spt_b after the bulk move read the list: its save at version 3 is refused.
    answer = (name, input) =>
      input.spotId === 'spt_b'
        ? Response.json({ error: 'conflict', message: 'spot spt_b changed since version 3', details: { version: 4 } }, { status: 409 })
        : fits(name, input);
    await store.getState().moveSpots(ORG, 'tv_1', 'tv_2');
    expect(calls.map((c) => c.input.spotId)).toEqual(['spt_a', 'spt_b']);
    expect(store.getState().versionMove.bulk).toMatchObject({
      pending: false,
      moved: 1,
      left: [{ spotId: 'spt_b', name: 'spt_b', needs: [], error: 'spot spt_b changed since version 3' }],
    });
  });
});

describe('the stage during a Version move', () => {
  it('says the version picked is not shown yet, and what it needs, rather than hold the old version’s frame', async () => {
    const { queryClient } = setup([spot('spt_a', { headline: 'Far too long', note: 'A note' })]);
    let hear: (e: unknown) => void = () => {};
    vi.stubGlobal('window', { addEventListener: (_: string, f: (e: unknown) => void) => (hear = f), innerWidth: 1280, innerHeight: 720 });
    const store = createStore<SpotEditorSlice & AgentSlice & VersionMoveSlice>()((set, get) => ({
      ...createSpotEditorSlice(set as never, get as never, { router, queryClient } as never),
      ...createAgentSlice(set as never, get as never, { router, queryClient } as never),
      ...createVersionMoveSlice(set as never, get as never, { router, queryClient } as never),
    }));
    queryClient.setQueryData(assetsQuery(ORG).queryKey, { assets: [] });
    queryClient.setQueryData(spotPreviewQuery(ORG, { orientation: 'landscape' }).queryKey, {
      preview: { templates: {}, files: {}, dataSources: [] },
      brandKitId: null,
      problems: [],
      timezone: 'Europe/London',
    } as never);
    // 2.0.0 takes a headline of 5 at most.
    vi.mocked(compilePreview).mockImplementation(async ({ draft }) =>
      draft.templateVersionId === 'tv_2' && String(draft.data.headline).length > 5
        ? { problems: ['spot spt_a: field "headline" is longer than 5'], refused: true }
        : { manifest: { screen: 'preview' } as unknown as ScreenManifest, problems: [], refused: false },
    );
    const posted: unknown[] = [];
    const frame: Window = {
      postMessage: (m: never) => posted.push(m),
      frameElement: { getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 400, right: 600 }) },
    } as never;
    store.getState().attachStage({ frame, orgId: ORG, spotId: 'spt_a', orientation: 'landscape' });
    hear({ origin: 'http://cms.test', source: frame, data: { sfPreview: PREVIEW_PROTOCOL, type: 'listening' } });
    await vi.advanceTimersByTimeAsync(100);
    expect(posted).toHaveLength(1);

    store.getState().pickSpotVersion(ORG, 'spt_a', 'tv_2');
    await vi.advanceTimersByTimeAsync(100);
    expect(posted).toHaveLength(1);
    expect(store.getState().spotEditor).toMatchObject({ holding: true, holdingVersion: '2.0.0', refusals: [expect.stringContaining('Headline')] });

    // Filled in, the move draws, and the stage plays it.
    store.getState().editSpotMove('spt_a', (d) => ({ ...d, data: { ...d.data, headline: 'Hi' } }));
    await vi.advanceTimersByTimeAsync(100);
    expect(posted).toHaveLength(2);
    expect(store.getState().spotEditor).toMatchObject({ holding: false, holdingVersion: null });

    // A field made wrong on the version the frame shows still holds that frame, as before.
    store.getState().editSpotMove('spt_a', (d) => ({ ...d, data: { ...d.data, headline: 'Too long again' } }));
    await vi.advanceTimersByTimeAsync(100);
    expect(store.getState().spotEditor).toMatchObject({ holding: true, holdingVersion: null });
  });
});
