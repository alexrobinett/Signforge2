// Overview (#357) and its setup checklist (#334): worked out from the tools' answers, so each step
// ticks itself off only once screens have it, Playing now shows what screens report applying, and
// hiding the checklist is kept per browser like the sidebar's fold, merged across tabs.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { NotCurrent } from '../src/components/screens/not-current';
import { listOutOfDate } from '../src/lib/fleet-status';
import { playingNow, SHOWN_DRAFTS, setupSteps, unpublished } from '../src/lib/overview';
import type { ScreenView } from '../src/lib/screen-types';
import { connectUi, createUiSlice, type UiSlice } from '../src/state/ui';

vi.mock('~/lib/theme', () => ({ applyTheme: vi.fn(), onSystemThemeChange: vi.fn(), readStoredTheme: () => 'system', storeTheme: vi.fn() }));

type State = ScreenView['state'];
const state = (kind: State['kind'], reason: State['reason'] = null): State => ({ kind, reason, wakesAt: null, filesMissing: null });
const showing = (spot: string, over: Partial<NonNullable<ScreenView['showing']>> = {}): ScreenView['showing'] => ({
  asleep: false,
  wakesAt: null,
  playlist: { id: 'p1', name: 'Main loop' },
  takeover: false,
  byDefault: false,
  spot: { id: spot, name: `Spot ${spot}`, kind: 'template', template: 'base/clock@1.2.4', templateName: 'Clock', image: null },
  spots: 1,
  ...over,
});
/** A screen playing `spot`, which has taken its publish unless `reported` says otherwise. */
const screen = (kind: State['kind'], spot: string | null, over: { reason?: State['reason']; reported?: string | null; asleep?: boolean } = {}) => ({
  state: state(kind, over.reason ?? null),
  showing: spot ? showing(spot, { asleep: over.asleep ?? false }) : null,
  desiredManifestId: 'm2',
  reportedManifestId: over.reported === undefined ? 'm2' : over.reported,
});

describe('setupSteps', () => {
  const published = { publishedSpotCount: 1 };

  it('ticks each step only once screens have it', () => {
    const none = { templateSpot: false, defaultPlaylist: null, screens: [] };
    expect(setupSteps(none)).toEqual({ spot: false, default: false, screen: false });
    expect(setupSteps({ ...none, templateSpot: true })).toEqual({ spot: true, default: false, screen: false });
    // A default never published, or published empty, is not one screens play, whatever its draft holds since (#397).
    const emptyButDrafted = { publishedSpotCount: 0, spotIds: ['s1'] };
    expect(setupSteps({ ...none, defaultPlaylist: emptyButDrafted }).default).toBe(false);
    expect(setupSteps({ ...none, defaultPlaylist: published }).default).toBe(true);
    // A screen counts once it has taken a publish, and only with a published default.
    expect(setupSteps({ ...none, defaultPlaylist: published, screens: [screen('online', 's1', { reported: null })] }).screen).toBe(false);
    // Behind on a later publish, it has still taken one: the checklist does not come back.
    expect(setupSteps({ ...none, defaultPlaylist: published, screens: [screen('needs_you', 's1', { reason: 'behind', reported: 'm1' })] }).screen).toBe(true);
    expect(setupSteps({ ...none, defaultPlaylist: published, screens: [screen('online', 's1')] }).screen).toBe(true);
    expect(setupSteps({ ...none, screens: [screen('online', 's1')] }).screen).toBe(false);
  });

  it('does not count a retired screen', () => {
    expect(setupSteps({ templateSpot: true, defaultPlaylist: published, screens: [screen('needs_you', null, { reason: 'revoked' })] }).screen).toBe(false);
  });
});

describe('unpublished', () => {
  it('names the newest edits of all three lists, saying what screens have of each', () => {
    const spot = (id: string, updatedAt: number, published = false) => ({ id, name: id, published, updatedAt });
    const rows = unpublished({
      spots: [spot('Edited', 9, true), spot('Opening', 1), spot('Old', 0)],
      playlists: [{ id: 'p1', name: 'Main loop', published: false, updatedAt: 2 }],
      entries: [
        { id: 'e1', takeover: false, deleted: true, published: true, updatedAt: 5, playlistName: 'Main loop' },
        { id: 'e2', takeover: true, deleted: false, published: false, updatedAt: 3, playlistName: 'Flash sale' },
      ],
    });
    expect(rows).toHaveLength(SHOWN_DRAFTS);
    expect(rows.map((r) => [r.kind, r.name, r.word])).toEqual([
      ['spot', 'Edited', 'changes not published'],
      ['entry', 'Schedule: Main loop', 'removed, not published'],
      ['entry', 'Takeover: Flash sale', 'never published'],
      ['playlist', 'Main loop', 'never published'],
      ['spot', 'Opening', 'never published'],
    ]);
  });
});

describe('playingNow', () => {
  it('counts the screens that report playing their publish, by spot, the most screens first', () => {
    const rows = playingNow([
      screen('online', 'a'),
      screen('online', 'b'),
      // Unreachable on the latest version: it keeps playing it from its cache.
      screen('unreachable', 'b'),
      // Still fetching the new publish, or behind and unreachable: not playing it yet.
      screen('updating', 'c', { reported: 'm1' }),
      screen('needs_you', 'c', { reason: 'behind', reported: 'm1' }),
      screen('asleep', 'd', { asleep: true }),
      // Asleep by its state while what it shows still says awake, as while the screens are read again (#397).
      screen('asleep', 'f'),
      screen('needs_you', 'e', { reason: 'revoked' }),
      screen('needs_you', null, { reason: 'nothing_published', reported: null }),
    ]);
    expect(rows.map((r) => [r.spot.id, r.screens, r.playlist])).toEqual([
      ['b', 2, 'Main loop'],
      ['a', 1, 'Main loop'],
    ]);
  });

  it('gives a spot shown from two playlists a row for each, whatever order the screens come in', () => {
    const from = (id: string, name: string) => ({ ...screen('online', 'a'), showing: showing('a', { playlist: { id, name } }) });
    const screens = [from('p1', 'Main loop'), from('p2', 'Lunch'), from('p2', 'Lunch')];
    const rows = (list: typeof screens) => playingNow(list).map((r) => [r.spot.id, r.playlist, r.screens]);
    expect(rows(screens)).toEqual([
      ['a', 'Lunch', 2],
      ['a', 'Main loop', 1],
    ]);
    expect(rows(screens.toReversed())).toEqual(rows(screens));
  });

  it('is read again when a screen reports a new manifest, so the cards move as screens take a publish', () => {
    const list = [{ id: 's1', ...screen('updating', 'a', { reported: 'm1' }) }];
    const took = [{ id: 's1', ...screen('updating', 'a') }];
    expect(listOutOfDate(list as never, took as never)).toBe(true);
    expect(listOutOfDate(took as never, took as never)).toBe(false);
  });
});

describe('hiding the setup checklist', () => {
  const router = { subscribe: vi.fn() };
  const uiStore = () => createStore<UiSlice>()((set, get) => createUiSlice(set as never, get as never, { router } as never));
  const storage = () => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k, v) });
    return map;
  };
  afterEach(() => vi.unstubAllGlobals());

  it('is kept per org for the next visit in this browser', () => {
    storage();
    const store = uiStore();
    store.getState().hideSetup('org_a');
    expect(store.getState().ui.setupHidden).toEqual(['org_a']);

    const next = uiStore();
    expect(next.getState().ui.setupHidden).toEqual([]);
    connectUi(next as never, { router } as never);
    expect(next.getState().ui.setupHidden).toEqual(['org_a']);
  });

  it('keeps what another tab hid since this one read storage', () => {
    const saved = storage();
    const one = uiStore();
    const two = uiStore();
    connectUi(one as never, { router } as never);
    connectUi(two as never, { router } as never);
    one.getState().hideSetup('org_a');
    two.getState().hideSetup('org_b');
    expect(JSON.parse(saved.get('sf-setup-hidden') ?? '[]')).toEqual(['org_a', 'org_b']);
  });

  it('drops anything else storage holds, and works without storage for this page', () => {
    vi.stubGlobal('localStorage', { getItem: () => '{"not":"a list"}', setItem: vi.fn() });
    const store = uiStore();
    connectUi(store as never, { router } as never);
    expect(store.getState().ui.setupHidden).toEqual([]);

    vi.stubGlobal('localStorage', undefined);
    const blocked = uiStore();
    connectUi(blocked as never, { router } as never);
    blocked.getState().hideSetup('org_b');
    expect(blocked.getState().ui.setupHidden).toEqual(['org_b']);
  });
});

describe('the not-current notice', () => {
  const html = (heardAt: number) => renderToStaticMarkup(createElement(NotCurrent, { failing: true, heardAt, now: 3_600_000 }));

  it('says nothing has been heard yet when the first read failed, with no time', () => {
    expect(html(0)).toContain('Status is not current.</strong> SignForge hasn’t answered yet. This page keeps trying.');
    expect(html(0)).not.toMatch(/since|ago|1970/);
  });

  it('says since when after a read that worked', () => {
    expect(html(60_000)).toContain('59 min ago');
  });
});
