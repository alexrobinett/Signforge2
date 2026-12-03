// The Integrations store's news photos switch (#195): optimistic state while saving, cleared once
// the refreshed source lands, and rolled back with an error when update_data_source is refused.
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { ListedSource } from '../src/lib/integrations';
import { Refusal } from '../src/lib/tools';
import { connectionKeys } from '../src/queries/integrations';
import { dataSourceKeys } from '../src/queries/spots';
import { createIntegrationsSlice, type IntegrationsSlice } from '../src/state/integrations';

const callTool = vi.fn();
vi.mock('~/lib/tools', async (actual) => ({ ...(await actual<object>()), callTool: (name: string, input: unknown) => callTool(name, input) }));
vi.mock('~/server/integrations.functions', () => ({ getConnections: vi.fn() }));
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

const ORG = 'org_1';
const feed: ListedSource = {
  id: 'src_news',
  name: 'Local news',
  format: 'rss',
  connectionId: null,
  places: 0,
  refreshS: 300,
  horizonDays: null,
  rowsPath: null,
  photos: true,
  nextPollAt: null,
  failures: 0,
  lastError: null,
  pushRefusedAt: null,
  version: 3,
  createdAt: 0,
  updatedAt: 0,
  lastCheckedAt: null,
  spots: [],
};

function makeStore() {
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
  const store = createStore<IntegrationsSlice>()((set, get) => createIntegrationsSlice(set as never, get as never, { queryClient } as never));
  return { store, invalidate };
}

beforeEach(() => {
  callTool.mockReset();
});

describe('setSourcePhotos', () => {
  it('shows the new state while saving, invalidates data sources on success, and clears settingPhotos', async () => {
    let resolveCall: () => void = () => {};
    callTool.mockImplementationOnce(() => new Promise<void>((r) => (resolveCall = r)));
    const { store, invalidate } = makeStore();

    const saving = store.getState().setSourcePhotos(ORG, feed, false);
    expect(store.getState().integrations.settingPhotos).toEqual({ id: 'src_news', photos: false });
    expect(store.getState().integrations.pending).toBe(true);

    resolveCall();
    await saving;
    expect(callTool).toHaveBeenCalledWith('save_data_source', { dataSourceId: 'src_news', photos: false, ifVersion: 3 });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: dataSourceKeys.all(ORG), exact: true });
    expect(store.getState().integrations).toMatchObject({ settingPhotos: null, pending: false, error: null });
  });

  it('rolls back settingPhotos and reports the error when update_data_source is refused', async () => {
    let rejectCall: (err: unknown) => void = () => {};
    callTool.mockImplementationOnce(() => new Promise<void>((_, reject) => (rejectCall = reject)));
    const { store, invalidate } = makeStore();

    const saving = store.getState().setSourcePhotos(ORG, feed, false);
    expect(store.getState().integrations.settingPhotos).toEqual({ id: 'src_news', photos: false });
    rejectCall(new Refusal('conflict', 'stale version', { version: 4 }));
    await saving;
    expect(invalidate).not.toHaveBeenCalled();
    expect(store.getState().integrations).toMatchObject({
      settingPhotos: null,
      pending: false,
      error: 'This changed since you opened it. Close this and open it again to see it.',
    });

    callTool.mockRejectedValueOnce(new Refusal('forbidden', 'Editors and owners only.'));
    await store.getState().setSourcePhotos(ORG, feed, false);
    expect(store.getState().integrations).toMatchObject({
      settingPhotos: null,
      pending: false,
      error: 'Editors and owners only.',
    });
  });
});

describe('push sources (#86)', () => {
  const KEY = /^[A-Za-z0-9_-]{32,128}$/;
  // Opening the dialog notes what had focus; these tests run without a page.
  beforeEach(() => void vi.stubGlobal('document', { activeElement: null }));
  afterEach(() => void vi.unstubAllGlobals());

  it('adds one with a token and secret made here, and keeps them only until they are saved', async () => {
    callTool.mockResolvedValueOnce({ dataSource: { id: 'src_till' } });
    const { store } = makeStore();
    store.getState().openSources('push', { adding: true });
    store.getState().editNewSource({ name: 'Till', pushFormat: 'push-table' });
    await store.getState().addSource(ORG, 'push-table');
    const [name, input] = callTool.mock.calls[0]!;
    expect(name).toBe('save_data_source');
    expect(input).toMatchObject({ name: 'Till', format: 'push-table', ingestToken: expect.stringMatching(KEY), signingSecret: expect.stringMatching(KEY) });
    expect(input.ingestToken).not.toBe(input.signingSecret);
    expect(store.getState().integrations).toMatchObject({
      adding: false,
      issued: { sourceId: 'src_till', token: input.ingestToken, secret: input.signingSecret },
    });
    store.getState().dismissKeys();
    expect(store.getState().integrations.issued).toBeNull();
  });

  it('makes new keys with the version read, shows them once, and forgets them when the dialog closes', async () => {
    callTool.mockResolvedValueOnce({ dataSource: { id: 'src_till' } });
    const { store } = makeStore();
    const till = { ...feed, id: 'src_till', format: 'push-table' as const, version: 7 };
    store.getState().openSources('push');
    store.getState().askToRotateKeys('src_till');
    await store.getState().rotateKeys(ORG, till);
    const [, input] = callTool.mock.calls[0]!;
    expect(input).toEqual({ dataSourceId: 'src_till', ingestToken: expect.stringMatching(KEY), signingSecret: expect.stringMatching(KEY), ifVersion: 7 });
    expect(store.getState().integrations).toMatchObject({ rotating: null, issued: { sourceId: 'src_till', token: input.ingestToken } });
    store.getState().openSources(null);
    expect(store.getState().integrations.issued).toBeNull();
  });
});

describe('adding a source from a connection (#89)', () => {
  beforeEach(() => void vi.stubGlobal('document', { activeElement: null }));
  afterEach(() => void vi.unstubAllGlobals());
  const connection = {
    id: 'con_sq',
    provider: 'square',
    nickname: 'Square 1',
    account: 'Corner Café',
    scopes: [],
    status: 'active' as const,
    expiresAt: null,
    createdBy: 'u',
    lastError: null,
    createdAt: 0,
    updatedAt: 0,
  };

  it("lists the connection's locations, then adds the one picked as a provider source and closes", async () => {
    const { store, invalidate } = makeStore();
    callTool.mockResolvedValueOnce({ resources: [{ id: 'L1MAIN', name: 'Main St', kind: 'Location' }] });
    await store.getState().pickResource(connection);
    expect(callTool).toHaveBeenLastCalledWith('find_connection_resources', { connectionId: 'con_sq' });
    expect(store.getState().integrations.picking).toEqual({ connection, resources: [{ id: 'L1MAIN', name: 'Main St', kind: 'Location' }] });

    callTool.mockResolvedValueOnce({ dataSource: { id: 'main-st' } });
    await store.getState().addResourceSource(ORG, { id: 'L1MAIN', name: 'Main St', kind: 'Location' });
    expect(callTool).toHaveBeenLastCalledWith('save_data_source', {
      name: 'Main St',
      format: 'json-table',
      connectionId: 'con_sq',
      resource: 'L1MAIN',
      idempotencyKey: expect.any(String),
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: dataSourceKeys.all(ORG), exact: true });
    expect(store.getState().integrations.picking).toBeNull();
  });

  it('says why the locations could not be read, and keeps the dialog open', async () => {
    const { store } = makeStore();
    callTool.mockRejectedValueOnce(new Refusal('conflict', 'the provider no longer accepts this connection; connect the account again'));
    await store.getState().pickResource(connection);
    expect(store.getState().integrations).toMatchObject({
      picking: { connection, resources: null },
      error: 'the provider no longer accepts this connection; connect the account again',
    });
  });
});

describe("a connection's nickname (#726)", () => {
  beforeEach(() => {
    vi.stubGlobal('document', { activeElement: null });
    vi.stubGlobal('window', { location: { assign: vi.fn() } });
  });
  afterEach(() => void vi.unstubAllGlobals());
  const connection = {
    id: 'con_g',
    provider: 'google-calendar',
    nickname: 'Google Calendar 1',
    account: null,
    scopes: [],
    status: 'active' as const,
    expiresAt: null,
    createdBy: 'u',
    lastError: null,
    createdAt: 0,
    updatedAt: 0,
  };

  it('is sent with a new connection when typed, and left to the default when blank or reconnecting', async () => {
    const { store } = makeStore();
    callTool.mockResolvedValue({ authorizeUrl: 'https://provider.test/authorize' });
    store.getState().typeNickname('  Front desk calendar ');
    await store.getState().connect('google-calendar');
    expect(callTool).toHaveBeenLastCalledWith('start_connection', { provider: 'google-calendar', nickname: 'Front desk calendar' });
    await store.getState().connect('google-calendar', 'con_g');
    expect(callTool).toHaveBeenLastCalledWith('start_connection', { provider: 'google-calendar', connectionId: 'con_g' });
    store.getState().typeNickname('   ');
    await store.getState().connect('google-calendar');
    expect(callTool).toHaveBeenLastCalledWith('start_connection', { provider: 'google-calendar' });
  });

  it('is renamed from the dialog, which closes once the connections are read again, and says why when refused', async () => {
    const { store, invalidate } = makeStore();
    store.getState().askToRename(connection);
    expect(store.getState().integrations.renaming).toEqual({ connection, nickname: 'Google Calendar 1' });
    store.getState().typeRename('Lobby rooms');
    callTool.mockRejectedValueOnce(new Refusal('invalid_input', 'nickname: too long'));
    await store.getState().rename(ORG);
    expect(store.getState().integrations).toMatchObject({ renaming: { nickname: 'Lobby rooms' }, error: 'nickname: too long' });
    callTool.mockResolvedValueOnce({ connection: { ...connection, nickname: 'Lobby rooms' } });
    await store.getState().rename(ORG);
    expect(callTool).toHaveBeenLastCalledWith('rename_connection', { connectionId: 'con_g', nickname: 'Lobby rooms' });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: connectionKeys.all(ORG), exact: true });
    expect(store.getState().integrations.renaming).toBeNull();
  });
});
