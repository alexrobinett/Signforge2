// The version page's preview (src/state/templates.ts): every base template compiles with its stand-ins and is
// posted to the player, and a player kept across a change of version is posted the new one without saying it
// listens again. The player is a stub frame that records what it is posted; the reads are cached in the Query client.
import { readdirSync, readFileSync } from 'node:fs';
import { PREVIEW_PROTOCOL, templateKey, type ScreenManifest, type TemplateManifest } from '@signforge/contract';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { TemplateView } from '../src/lib/spots';
import { spotPreviewQuery, templatesQuery } from '../src/queries/spots';
import { createTemplatesSlice, type TemplatesSlice } from '../src/state/templates';
import { ORG } from './store-kit';

// The reads are cached; their server functions and the tab's org are never reached.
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

const root = new URL('../../../templates/', import.meta.url);
const manifests = readdirSync(root).map((d): TemplateManifest => JSON.parse(readFileSync(new URL(`${d}/template.json`, root), 'utf8')));
const HTML = 'c'.repeat(64);
const versionOf = (m: TemplateManifest) => ({
  id: `tpv_${m.id}`,
  templateId: `tpl_${m.id}`,
  key: templateKey(m),
  version: m.version,
  status: 'draft' as const,
  manifest: m,
  bundleSha256: HTML,
  checkReport: null,
  createdAt: 0,
  updatedAt: 0,
});
const templates: TemplateView[] = manifests.map((m) => ({ id: `tpl_${m.id}`, owner: 'org', key: m.id, name: m.name, versions: [versionOf(m)] }));

let hear: (e: unknown) => void = () => {};

beforeEach(() => {
  // A week after this, a countdown's stand-in target.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-03T09:00:00Z'));
  vi.stubGlobal('window', { addEventListener: (_: string, f: (e: unknown) => void) => (hear = f) });
  vi.stubGlobal('location', { origin: 'http://cms.test' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The player says it listens, as it does once when it loads. */
const listening = (frame: Window) => hear({ origin: 'http://cms.test', source: frame, data: { sfPreview: PREVIEW_PROTOCOL, type: 'listening' } });

interface Posted {
  type: string;
  manifest: ScreenManifest;
  files: Record<string, Blob>;
}

/** The page as the store sees it, and a player frame that records its drafts. */
function page(extra: TemplateManifest[] = []) {
  const all = [...manifests, ...extra];
  const queryClient = new QueryClient();
  queryClient.setQueryData(templatesQuery(ORG).queryKey, {
    templates: [...templates, ...extra.map((m): TemplateView => ({ id: `tpl_${m.id}`, owner: 'org', key: m.id, name: m.name, versions: [versionOf(m)] }))],
  });
  for (const m of all)
    for (const orientation of ['landscape', 'portrait'] as const)
      queryClient.setQueryData(spotPreviewQuery(ORG, { orientation, templateVersionId: `tpv_${m.id}` }).queryKey, {
        preview: { templates: { [templateKey(m)]: { manifest: m, html: HTML } }, files: { [HTML]: { size: 100, type: 'text/html' } }, dataSources: [] },
        brandKitId: null,
        problems: [],
        timezone: 'Europe/London',
      });
  const store = createStore<TemplatesSlice>()((set, get) => createTemplatesSlice(set as never, get as never, { queryClient } as never));
  const posted: Posted[] = [];
  const frame: Window = { postMessage: (m: Posted) => posted.push(m) } as never;
  /** The next draft posted, or the error the player was not posted one for. */
  const next = async () => {
    const before = posted.length;
    await vi.waitUntil(() => posted.length > before || store.getState().templates.preview.error, { timeout: 5000 });
    const error = store.getState().templates.preview.error;
    if (error) throw new Error(error);
    return posted.at(-1)!;
  };
  return { store, frame, next };
}

describe('the template preview', () => {
  it.each(manifests.map((m) => [m.id, m] as const))('draws %s with stand-ins for its images and dates', async (_, m) => {
    const { store, frame, next } = page();
    const orientation = m.orientations[0] ?? 'landscape';
    store.getState().attachTemplatePreview({ frame, orgId: ORG, versionId: `tpv_${m.id}`, orientation });
    listening(frame);
    const draft = await next();
    expect(draft.type).toBe('draft');
    const spot = draft.manifest.spots['template-preview'];
    if (spot?.kind !== 'template') throw new Error('no template spot');
    const images = Object.entries(m.fields).filter(([, d]) => d.type === 'image');
    // Each image field shows the placeholder, posted with the draft under the hash it is used by.
    expect(Object.keys(spot.assets)).toEqual(images.map(([name]) => name));
    for (const sha of Object.values(spot.assets)) expect(draft.files[sha]?.type).toBe('image/svg+xml');
    if (!images.length) expect(draft.files).toEqual({});
  });

  it("gives a countdown's unpicked target a week on", async () => {
    const { store, frame, next } = page();
    store.getState().attachTemplatePreview({ frame, orgId: ORG, versionId: 'tpv_countdown', orientation: 'landscape' });
    listening(frame);
    const spot = (await next()).manifest.spots['template-preview'];
    expect(spot?.kind === 'template' && spot.data.target).toBe('2026-12-10T18:00');
  });

  it("keeps a date field's own default rather than a week on (review of #785)", async () => {
    const countdown = manifests.find((m) => m.id === 'countdown')!;
    const target = countdown.fields.target!;
    if (target.type !== 'datetime') throw new Error("countdown's target is not a datetime");
    const own: TemplateManifest = { ...countdown, id: 'countdown-own', fields: { ...countdown.fields, target: { ...target, default: '2027-01-01T09:00' } } };
    const { store, frame, next } = page([own]);
    store.getState().attachTemplatePreview({ frame, orgId: ORG, versionId: 'tpv_countdown-own', orientation: 'landscape' });
    listening(frame);
    const spot = (await next()).manifest.spots['template-preview'];
    expect(spot?.kind === 'template' && spot.data.target).toBe('2027-01-01T09:00');
  });

  it('posts the next version to a player kept across the change, which says it listens only once', async () => {
    const { store, frame, next } = page();
    store.getState().attachTemplatePreview({ frame, orgId: ORG, versionId: 'tpv_clock', orientation: 'landscape' });
    listening(frame);
    await next();
    store.getState().attachTemplatePreview(null);
    store.getState().attachTemplatePreview({ frame, orgId: ORG, versionId: 'tpv_photo-promo', orientation: 'landscape' });
    const draft = await next();
    expect(draft.manifest.spots['template-preview']?.name).toBe(manifests.find((m) => m.id === 'photo-promo')?.name);
    hear({
      origin: 'http://cms.test',
      source: frame,
      data: { sfPreview: PREVIEW_PROTOCOL, type: 'playing', manifest: draft.manifest.id, spot: 'template-preview' },
    });
    expect(store.getState().templates.preview).toEqual({ playing: true, error: null });
  });
});
