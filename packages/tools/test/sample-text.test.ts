// Sample text on the server (#360): a spot New spot starts with its template's sample copy records
// those fields; a saved edit takes a field out; a publish, or a publish request's approval, that
// would put a spot with any live is refused (sample_text) unless a person acknowledges exactly what
// it named (the spot, its version, its fields), and an agent cannot. Spots made before, or another way, have none.
import type { TemplateManifest } from '@signforge/contract';
import { published } from '@signforge/db';
import { seedOrg, seedTeam, testScope, type SeededOrg } from '@signforge/db/testing';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Caller, dispatch, registry, type Role, type Scope } from '../src';
import { call, unlimited } from './calls';
import { fakeServices } from './services';

let orgs = 0;
let o: SeededOrg;

beforeEach(async () => {
  o = await seedOrg(env.DB, `sample-${++orgs}`);
  await seedTeam(env.DB, o.orgId);
});

const person = (role: Role = 'owner'): Caller => ({
  org: testScope(env.DB, o.orgId),
  role,
  actor: { kind: 'user', id: `${o.orgId}-owner`, clientId: 'cms' },
  blobs: env.BLOBS,
  services: fakeServices,
});
const agent = (scopes: Scope[]): Caller => ({
  ...person('editor'),
  scopes,
  actor: { kind: 'agent', id: o.agentGrant, clientId: 'agent-app' },
  agentLimiter: unlimited,
});

/** A spot New spot would make: started with its template's sample copy. The seeded template's one text has no default: its label stands in. */
async function sampleSpot() {
  const templateVersionId = (await testScope(env.DB, o.orgId).spots.get(o.templateSpot))?.templateVersionId;
  return (await call(person(), 'save_spot', { name: 'Fresh', kind: 'template', templateVersionId, sample: true })).spot;
}
const pin = (spot: { id: string; version: number }) => ({ drafts: [{ kind: 'spot', id: spot.id, version: spot.version }] });
const ack = (spot: { id: string; version: number }, fields = ['title']) => [{ spotId: spot.id, version: spot.version, fields }];

describe('sample text on the server', () => {
  it('records what New spot started with; spots made another way have none', async () => {
    const spot = await sampleSpot();
    expect(spot).toMatchObject({ data: { title: 'Title' }, sampleFields: { texts: ['title'], lists: {} } });
    expect((await call(person(), 'get_spot', { spotId: o.templateSpot })).spot.sampleFields).toBeNull();
    expect(
      await dispatch(registry, 'save_spot', { name: 'x', kind: 'template', templateVersionId: spot.templateVersionId, sample: true, data: {} }, person()),
    ).toMatchObject({
      ok: false,
      error: 'invalid_input',
    });
  });

  it('does not mark a field bound to a source at create: screens show the source', async () => {
    const templateVersionId = (await testScope(env.DB, o.orgId).spots.get(o.templateSpot))?.templateVersionId;
    const { spot } = await call(person(), 'save_spot', {
      name: 'Bound',
      kind: 'template',
      templateVersionId,
      sample: true,
      bindings: { title: { dataSourceId: o.dataSource, path: 't' } },
    });
    expect(spot.sampleFields).toBeNull();
  });

  it('refuses a publish that would put it live, naming the spot and its fields, and writes nothing', async () => {
    const spot = await sampleSpot();
    expect(await dispatch(registry, 'publish', pin(spot), person())).toMatchObject({
      ok: false,
      error: 'sample_text',
      details: { spots: [{ id: spot.id, name: 'Fresh', version: spot.version, fields: ['title'] }] },
    });
    // Every changed draft, as ⌘K's publish with no drafts sends it: refused the same way.
    expect(await dispatch(registry, 'publish', {}, person())).toMatchObject({ ok: false, error: 'sample_text' });
    expect(published((await testScope(env.DB, o.orgId).spots.get(spot.id))!)).toBeUndefined();
  });

  it('publishes it when a person acknowledges what was named; an agent may not, even with the right to publish', async () => {
    const spot = await sampleSpot();
    expect(await dispatch(registry, 'publish', { ...pin(spot), allowSample: ack(spot) }, agent(['content:read', 'content:publish']))).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    const made = await call(person(), 'publish', { ...pin(spot), allowSample: ack(spot) });
    expect(made.promoted).toContainEqual({ kind: 'spot', id: spot.id });
  });

  it('covers only the spots, versions and fields acknowledged: anything else is refused again', async () => {
    const spot = await sampleSpot();
    // A field the person was not shown, or another version of the spot.
    expect(await dispatch(registry, 'publish', { allowSample: ack(spot, []) }, person())).toMatchObject({ ok: false, error: 'sample_text' });
    expect(await dispatch(registry, 'publish', { allowSample: ack({ ...spot, version: spot.version + 1 }) }, person())).toMatchObject({
      ok: false,
      error: 'sample_text',
    });
    // A draft with sample text made after the person was asked: every changed draft, as ⌘K sends it, names only that one.
    const later = await sampleSpot();
    expect(await dispatch(registry, 'publish', { allowSample: ack(spot) }, person())).toMatchObject({
      ok: false,
      error: 'sample_text',
      details: { spots: [{ id: later.id }] },
    });
    const made = await call(person(), 'publish', { allowSample: [...ack(spot), ...ack(later)] });
    expect(made.promoted).toEqual(
      expect.arrayContaining([
        { kind: 'spot', id: spot.id },
        { kind: 'spot', id: later.id },
      ]),
    );
  });

  it('lets a field go once a saved edit changes it, and then publishes without asking', async () => {
    const spot = await sampleSpot();
    const same = (await call(person(), 'save_spot', { spotId: spot.id, data: { title: 'Title' }, ifVersion: spot.version })).spot;
    expect(same.sampleFields).toEqual({ texts: ['title'], lists: {} });
    const edited = (await call(person(), 'save_spot', { spotId: spot.id, data: { title: 'Fresh picked' }, ifVersion: same.version })).spot;
    expect(edited.sampleFields).toBeNull();
    expect((await call(person(), 'publish', pin(edited))).promoted).toContainEqual({ kind: 'spot', id: spot.id });
  });

  it('refuses an approval the same way, unless the approving person allows it', async () => {
    const spot = await sampleSpot();
    const { request } = await call(agent(['content:read', 'content:draft']), 'request_publish', { ...pin(spot), reason: 'The new menu' });
    expect(await dispatch(registry, 'approve_publish_request', { publishRequestId: request.id }, person())).toMatchObject({
      ok: false,
      error: 'sample_text',
      details: { spots: [{ id: spot.id, fields: ['title'] }] },
    });
    const { request: approved } = await call(person(), 'approve_publish_request', { publishRequestId: request.id, allowSample: ack(spot) });
    expect(approved.status).toBe('approved');
  });
});

/** An Announcement's shape: a photo and a QR code, each with its element's toggle, `showQr` switching `qrLabel` too. */
const notice: TemplateManifest = {
  id: 'notice',
  version: '1.0.0',
  name: 'Notice',
  fields: {
    headline: { type: 'text', label: 'Headline', default: 'Pier 9 opens', maxLength: 40 },
    qrLabel: { type: 'text', label: 'QR code label', default: 'Scan for the floor plan', maxLength: 40 },
    photo: { type: 'image', label: 'Photo' },
    showPhoto: { type: 'boolean', label: 'Show the photo', default: true },
    showQr: { type: 'boolean', label: 'Show the QR code', default: true },
  },
  duration: { defaultMs: 10000, minMs: 5000, maxMs: 60000 },
  orientations: ['landscape', 'portrait'],
  uses: [],
  background: '#000',
  protocol: 2,
};

describe('a toggle switched off', () => {
  async function noticeSpot() {
    const org = testScope(env.DB, o.orgId);
    const t = await org.templates.insert({ key: notice.id, name: notice.name });
    const v = await org.templates.versions.insert({
      templateId: t.id,
      version: '1.0.0',
      manifestJson: JSON.stringify(notice),
      bundleSha256: 'a'.repeat(64),
      status: 'approved',
      checkReportJson: JSON.stringify({ ok: true, bundleBytes: 1234, checks: [], checkedAt: 0, sourcesSha256: '0'.repeat(64) }),
    });
    return (await call(person(), 'save_spot', { name: 'Notice', kind: 'template', templateVersionId: v.id, sample: true })).spot;
  }

  it('New spot starts an image it has no asset for switched off, so the spot is valid at once (#851)', async () => {
    const spot = await noticeSpot();
    expect(spot.data).toMatchObject({ showPhoto: false, headline: 'Pier 9 opens' });
    expect(spot.data).not.toHaveProperty('showQr');
    expect(spot.sampleFields).toEqual({ texts: ['headline', 'qrLabel'], lists: {} });
  });

  // Before #854 the photo showed whatever saved it; New spot starting it off must not hide a photo an agent gives.
  it.each([
    ['a person', () => person()],
    ['an agent', () => agent(['content:read', 'content:draft'])],
  ])('ticks the photo on when %s saves one, and the published spot shows it (#851)', async (_, by) => {
    const spot = await noticeSpot();
    const saved = (await call(by(), 'save_spot', { spotId: spot.id, assets: { photo: o.asset }, ifVersion: spot.version })).spot;
    expect(saved).toMatchObject({ data: { showPhoto: true }, assets: { photo: o.asset } });
    await call(person(), 'publish', { ...pin(saved), allowSample: ack(saved, ['headline', 'qrLabel']) });
    expect((await call(person(), 'get_spot', { spotId: spot.id, published: true })).spot).toMatchObject({
      data: { showPhoto: true },
      assets: { photo: o.asset },
    });
  });

  it.each([
    ['a person', () => person()],
    ['an agent', () => agent(['content:read', 'content:draft'])],
  ])('keeps the photo off when %s gives one and sets showPhoto false in the same save', async (_, by) => {
    const spot = await noticeSpot();
    const saved = (
      await call(by(), 'save_spot', { spotId: spot.id, data: { ...spot.data, showPhoto: false }, assets: { photo: o.asset }, ifVersion: spot.version })
    ).spot;
    expect(saved).toMatchObject({ data: { showPhoto: false }, assets: { photo: o.asset } });
  });

  it('asks nothing of sample text its toggle switched off, and asks again once it is ticked on (#850)', async () => {
    const spot = await noticeSpot();
    const edited = (await call(person(), 'save_spot', { spotId: spot.id, data: { ...spot.data, headline: 'Pier 9 opens Monday' }, ifVersion: spot.version }))
      .spot;
    // Ticked on (by default), the QR code's label is named.
    expect(await dispatch(registry, 'publish', pin(edited), person())).toMatchObject({
      ok: false,
      error: 'sample_text',
      details: { spots: [{ id: spot.id, fields: ['qrLabel'] }] },
    });
    const off = (await call(person(), 'save_spot', { spotId: spot.id, data: { ...edited.data, showQr: false }, ifVersion: edited.version })).spot;
    // The mark stays: only the question goes.
    expect(off.sampleFields).toEqual({ texts: ['qrLabel'], lists: {} });
    expect((await call(person(), 'publish', pin(off))).promoted).toContainEqual({ kind: 'spot', id: spot.id });
    const on = (await call(person(), 'save_spot', { spotId: spot.id, data: { ...off.data, showQr: true }, ifVersion: off.version })).spot;
    expect(await dispatch(registry, 'publish', pin(on), person())).toMatchObject({
      ok: false,
      error: 'sample_text',
      details: { spots: [{ id: spot.id, fields: ['qrLabel'] }] },
    });
  });
});
