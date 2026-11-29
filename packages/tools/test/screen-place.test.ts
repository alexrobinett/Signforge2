// A screen place (#241): set, changed and cleared through the tools, and weather spots on "Each screen's place": each
// placed screen gets its place's forecast and name, an unplaced one the spot's own source, one city one poll, an
// existing spot left alone, and preview_publish naming a place change.
import type { ScreenManifest, TemplateManifest } from '@signforge/contract';
import { seedOrganization, seedTeam, testScope } from '@signforge/db/testing';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { dispatch, manifestKey, registry, type Caller } from '../src';
import { placeSource } from '@signforge/compiler/weather';
import { fakeServices } from './services';

const ORG = 'screen-place';
const scope = () => testScope(env.DB, ORG);
let owner: Caller;
const run = (name: string, input: unknown) => dispatch(registry, name, input, owner);
const call = async (name: string, input: unknown) => {
  const r = await run(name, input);
  if (!r.ok) throw new Error(`${name}: ${r.error}: ${r.message}`);
  return r.output as any;
};
const key = () => crypto.randomUUID();

const AUSTIN = { name: 'Austin', latitude: 30.26715, longitude: -97.74306, timezone: 'America/Chicago' };
// A screen across town from the first: the same tenth of a degree.
const AUSTIN_EAST = { name: 'Austin East', latitude: 30.2611, longitude: -97.7131, timezone: 'America/Chicago' };
const DENVER = { name: 'Denver', latitude: 39.73915, longitude: -104.9847, timezone: 'America/Denver' };

const weather: TemplateManifest = {
  id: 'wx',
  version: '1.0.0',
  name: 'Weather',
  fields: {
    place: { type: 'text', label: 'Place', default: 'Atlanta', maxLength: 40 },
    temp: { type: 'number', label: 'Temperature', default: 70 },
    unit: { type: 'select', label: 'Unit', options: ['°F', '°C'], default: '°F' },
  },
  live: { source: 'open-meteo', fields: { temp: 'current.temperature_2m' }, place: 'place', units: { temperature: 'unit' } },
  duration: { defaultMs: 8000, minMs: 4000, maxMs: 60000 },
  orientations: ['landscape', 'portrait'],
  uses: [],
  background: '#000',
  protocol: 1,
};
const live = { source: 'open-meteo' as const, fields: { temp: 'current.temperature_2m' }, place: 'place', units: { temperature: 'unit' } };

/** The spot editor's Atlanta source, by its id's shape. */
const ATLANTA = 'weather-4180439-f-mph-abc123';
let versionId: string;
/** The spot on "Each screen's place", once made. */
let everywhere: string;
let screens: Record<'austin' | 'east' | 'denver' | 'none', string>;

/** A weather spot bound to Atlanta, on each screen's place or on this place. */
async function weatherSpot(name: string, place?: 'screen') {
  const { spot } = await call('save_spot', {
    name,
    kind: 'template',
    templateVersionId: versionId,
    data: { place: 'Atlanta' },
    bindings: { temp: { dataSourceId: ATLANTA, path: 'current.temperature_2m', ...(place ? { place } : {}) } },
    idempotencyKey: key(),
  });
  return spot.id as string;
}

async function manifestOf(screenId: string): Promise<ScreenManifest> {
  const screen = await scope().screens.get(screenId);
  const obj = await env.BLOBS.get(manifestKey(ORG, screenId, screen!.desiredManifestId!));
  return obj!.json<ScreenManifest>();
}

/** What a screen's manifest shows for the spot: the source its temperature reads and its place text. */
async function shown(screenId: string, spotId: string) {
  const spot = (await manifestOf(screenId)).spots[spotId];
  if (spot?.kind !== 'template') throw new Error(`${spotId} is not on ${screenId}`);
  return { source: spot.bindings?.temp?.source, place: spot.data.place };
}

beforeAll(async () => {
  await seedOrganization(env.DB, ORG);
  await seedTeam(env.DB, ORG);
  owner = { org: scope(), role: 'owner', actor: { kind: 'user', id: `${ORG}-owner`, clientId: 'cms' }, blobs: env.BLOBS, services: fakeServices };
  const o = scope();
  const t = await o.templates.insert({ key: 'wx', name: 'Weather' });
  versionId = (
    await o.templates.versions.insert({
      templateId: t.id,
      version: '1.0.0',
      manifestJson: JSON.stringify(weather),
      bundleSha256: 'd'.repeat(64),
      status: 'approved',
      checkReportJson: JSON.stringify({ ok: true, bundleBytes: 1234, checks: [], checkedAt: 0, sourcesSha256: '0'.repeat(64) }),
    })
  ).id;
  await o.dataSources.insert({ id: ATLANTA, name: 'Weather, Atlanta', format: 'json', urlEncrypted: 'enc:atl', refreshS: 300 });
  const make = async (name: string) => (await o.screens.insert({ name, timezone: 'America/New_York', orientation: 'landscape' })).id;
  screens = { austin: await make('Austin'), east: await make('Austin East'), denver: await make('Denver'), none: await make('Nowhere') };
});

describe('a screen place through the tools', () => {
  it('is set, changed and cleared by update_screen, and read back, leaving the time zone alone', async () => {
    const id = screens.none;
    const set = await call('update_screen', { screenId: id, place: DENVER });
    expect(set.screen).toMatchObject({ place: DENVER, timezone: 'America/New_York' });
    expect((await call('update_screen', { screenId: id, place: AUSTIN })).screen.place).toEqual(AUSTIN);
    expect((await call('get_screen', { screenId: id })).screen.place).toEqual(AUSTIN);
    expect((await call('update_screen', { screenId: id, place: null })).screen.place).toBeNull();
    expect((await call('list_screens', {})).screens.find((s: { id: string }) => s.id === id).place).toBeNull();
  });

  it('refuses a place not shaped as find_places gives one', async () => {
    expect(await run('update_screen', { screenId: screens.none, place: { name: 'Mars', latitude: 120, longitude: 0, timezone: 'UTC' } })).toMatchObject({
      ok: false,
      error: 'invalid_input',
    });
    expect(await run('update_screen', { screenId: screens.none, place: { ...AUSTIN, timezone: 'Austin' } })).toMatchObject({ ok: false });
  });
});

describe('save_spot with place screen', () => {
  it('takes it on a weather field bound to a source made from a place, and gives it back', async () => {
    const id = await weatherSpot('Weather everywhere', 'screen');
    expect((await call('get_spot', { spotId: id })).spot.bindings.temp).toEqual({ dataSourceId: ATLANTA, path: 'current.temperature_2m', place: 'screen' });
  });

  it('refuses it on a source not made from a place, which has no units to follow', async () => {
    await scope().dataSources.insert({ id: 'my-forecast', name: 'My forecast', format: 'json', urlEncrypted: 'enc:mine', refreshS: 300 });
    const r = await run('save_spot', {
      name: 'Typed URL',
      kind: 'template',
      templateVersionId: versionId,
      bindings: { temp: { dataSourceId: 'my-forecast', path: 'current.temperature_2m', place: 'screen' } },
      idempotencyKey: key(),
    });
    expect(r).toMatchObject({ ok: false, error: 'invalid_input' });
    expect(r.ok ? '' : r.message).toMatch(/not made from a place/);
  });
});

describe("publishing a spot on each screen's place", () => {
  let second: string;
  let fixed: string;

  beforeAll(async () => {
    await call('update_screen', { screenId: screens.austin, place: AUSTIN });
    await call('update_screen', { screenId: screens.east, place: AUSTIN_EAST });
    await call('update_screen', { screenId: screens.denver, place: DENVER });
    everywhere = await weatherSpot('Weather here', 'screen');
    second = await weatherSpot('Weather again', 'screen');
    // Made before #241, or left on this place: Atlanta's everywhere.
    fixed = await weatherSpot('Weather in Atlanta');
    const { playlist } = await call('save_playlist', { name: 'Lobby', spotIds: [everywhere, second, fixed], idempotencyKey: key() });
    await call('set_default_playlist', { playlistId: playlist.id });
    await call('publish', {});
  });

  it("gives each placed screen its own place's forecast and name, and one with no place the spot's own", async () => {
    const austin = await placeSource(live, { id: ATLANTA, refreshS: 300 }, AUSTIN);
    const denver = await placeSource(live, { id: ATLANTA, refreshS: 300 }, DENVER);
    expect(await shown(screens.austin, everywhere)).toEqual({ source: austin?.id, place: 'Austin' });
    expect(await shown(screens.denver, everywhere)).toEqual({ source: denver?.id, place: 'Denver' });
    expect(await shown(screens.none, everywhere)).toEqual({ source: ATLANTA, place: 'Atlanta' });
    expect((await manifestOf(screens.austin)).dataSources).toHaveProperty(austin!.id);
  });

  it('leaves a spot on this place as it was: the same source and place text on every screen', async () => {
    for (const id of Object.values(screens)) expect(await shown(id, fixed)).toEqual({ source: ATLANTA, place: 'Atlanta' });
  });

  it('polls one forecast for a city, however many screens and spots show it, and lists none as a source', async () => {
    const east = await shown(screens.east, everywhere);
    expect(east.place).toBe('Austin East');
    expect((await shown(screens.austin, second)).source).toBe((await shown(screens.austin, everywhere)).source);
    expect(east.source).toBe((await shown(screens.austin, everywhere)).source);
    const places = await scope().dataSources.places.list();
    expect(places).toHaveLength(2);
    expect(places.find((p) => p.id === east.source)?.placeUrl).toMatch(/latitude=30\.3&longitude=-97\.7&.*timezone=auto/);
    const { dataSources } = await call('list_data_sources', {});
    expect(dataSources.map((d: { id: string }) => d.id)).not.toContain(east.source);
    expect(dataSources.find((d: { id: string }) => d.id === ATLANTA).places).toBe(2);
  });

  it('changes nothing on a place change until the next publish, which preview_publish names', async () => {
    const before = await shown(screens.denver, everywhere);
    await call('update_screen', { screenId: screens.denver, place: AUSTIN });
    await call('update_screen', { screenId: screens.austin, place: null });
    expect(await shown(screens.denver, everywhere)).toEqual(before);
    const preview = await call('preview_publish', {});
    const reasons = Object.fromEntries(preview.screens.map((s: { screenId: string; reasons: string[] }) => [s.screenId, s.reasons]));
    expect(reasons).toEqual({ [screens.denver]: ['place changed to Austin'], [screens.austin]: ['place cleared'] });

    await call('publish', {});
    expect(await shown(screens.denver, everywhere)).toMatchObject({ place: 'Austin' });
    expect(await shown(screens.austin, everywhere)).toEqual({ source: ATLANTA, place: 'Atlanta' });
  });

  it("drops a place source once no screen's manifest, nor the one before it, reads it", async () => {
    const urls = async () => (await scope().dataSources.places.list()).map((p) => p.placeUrl);
    await call('update_screen', { screenId: screens.denver, place: null });
    await call('update_screen', { screenId: screens.east, place: null });
    await call('publish', {});
    // Their manifests before read Austin: Undo would send them back to it. No screen's reads Denver.
    expect(await urls()).toEqual([expect.stringMatching(/latitude=30\.3/)]);
    // Kept only for Undo: no screen shows it now, so the source covers no place.
    expect((await call('list_data_sources', {})).dataSources.find((d: { id: string }) => d.id === ATLANTA).places).toBe(0);
    await call('update_screen', { screenId: screens.denver, place: DENVER });
    await call('publish', {});
    // Austin's screen and East's did not switch: their manifests before still read it.
    expect(await urls()).toHaveLength(2);
    await call('update_screen', { screenId: screens.austin, place: DENVER });
    await call('update_screen', { screenId: screens.east, place: DENVER });
    await call('publish', {});
    expect(await urls()).toEqual([expect.stringMatching(/latitude=39\.7/)]);
  });
});

describe('a place source a screen may go back to', () => {
  const placeId = async (place: typeof AUSTIN) => (await placeSource(live, { id: ATLANTA, refreshS: 300 }, place))!.id;
  const placeIds = async () => (await scope().dataSources.places.list()).map((p) => p.id);

  it('outlives an Undo of a publish made after a roll back, which sends the screen back to it', async () => {
    await call('update_screen', { screenId: screens.austin, place: AUSTIN });
    const v1 = (await call('publish', {})).publish;
    await call('update_screen', { screenId: screens.austin, place: DENVER });
    const v2 = (await call('publish', {})).publish;
    const v3 = (await call('roll_back_publish', { publishId: v1.id, ifLatest: v2.id })).publish;
    const v4 = (await call('publish', {})).publish;
    await call('roll_back_publish', { publishId: v3.id, ifLatest: v4.id });
    const austin = await placeId(AUSTIN);
    expect((await shown(screens.austin, everywhere)).source).toBe(austin);
    expect(await placeIds()).toContain(austin);
  });

  it('outlives two publishes in a row in which the screen showing it cannot be compiled', async () => {
    const SEATTLE = { name: 'Seattle', latitude: 47.60621, longitude: -122.33207, timezone: 'America/Los_Angeles' };
    await call('update_screen', { screenId: screens.east, place: SEATTLE });
    await call('publish', {});
    // Two groups choosing different brand kits: the screen cannot be compiled, and keeps what it plays.
    const o = scope();
    for (const [i, kit] of ['House', 'Winter'].entries()) {
      const group = await o.screenGroups.insert({ id: `${ORG}-kit-${i}`, name: kit });
      await o.screenGroups.setMembers(group.id, [screens.east]);
      const { brandKit } = await call('save_brand_kit', {
        name: kit,
        colors: { primary: '#1d4ed8', accent: i ? '#00aaff' : '#ffcc00', background: '#0b0f17', surface: '#1a2130', text: '#f5f7fa', muted: '#a3acbb' },
      });
      await call('assign_brand_kit', { brandKitId: brandKit.id, groupId: group.id });
    }
    for (const place of [AUSTIN, DENVER]) {
      await call('update_screen', { screenId: screens.denver, place });
      const out = await call('publish', {});
      expect(out.screens.find((s: { screenId: string }) => s.screenId === screens.east).outcome).toBe('failed');
    }
    const seattle = await placeId(SEATTLE);
    expect((await shown(screens.east, everywhere)).source).toBe(seattle);
    expect(await placeIds()).toContain(seattle);
  });
});

describe('save_data_source on a place source id', () => {
  it('is refused, whether or not a publish has made that place source yet', async () => {
    const [made] = await scope().dataSources.places.list();
    for (const id of ['wxp-f-mph-none-300-n0e0', made!.id]) {
      const r = await run('save_data_source', { id, name: 'Mine', format: 'json', feedUrl: 'https://example.com/forecast.json', idempotencyKey: key() });
      expect(r).toMatchObject({ ok: false, error: 'invalid_input' });
    }
  });
});
