// A Version move (#451): save_spot moves a template spot's draft to another approved version of its
// template, newer or older, keeping its id, playlists and takeovers. The move maps fields by key, names
// what it drops, carries sample copy, must pass the new version's checks (with the same save's data),
// is an agent's proposal like any agent save, and reaches screens only with the next publish.
import { seedOrg, testScope, type SeededOrg } from '@signforge/db/testing';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { type Caller, dispatch, registry, type Role } from '../src';
import { call, unlimited } from './calls';
import { fakeServices } from './services';

let orgs = 0;
let o: SeededOrg;
const scope = () => testScope(env.DB, o.orgId);
const person = (role: Role = 'editor'): Caller => ({
  org: scope(),
  role,
  actor: { kind: 'user', id: `${o.orgId}-${role}`, clientId: 'cms' },
  blobs: env.BLOBS,
  services: fakeServices,
});
const agent = (): Caller => ({
  ...person(),
  scopes: ['content:read', 'content:draft'],
  actor: { kind: 'agent', id: o.agentGrant, clientId: 'agent-app' },
  agentLimiter: unlimited,
});

/** A version of the seeded menu template (whose 1.0.0 has one text, title, with no default), with `fields`. */
async function menu(version: string, fields: Record<string, unknown>, status: 'draft' | 'approved' | 'retired' = 'approved') {
  const manifest = {
    id: 'menu',
    version,
    name: 'menu',
    fields,
    duration: { defaultMs: 10_000, minMs: 5_000, maxMs: 30_000 },
    orientations: ['landscape', 'portrait'],
    uses: [],
    background: '#000',
  };
  const v = await scope().templates.versions.insert({
    templateId: o.template,
    version,
    manifestJson: JSON.stringify(manifest),
    bundleSha256: 'c'.repeat(64),
    status,
  });
  return v.id;
}

const title = { type: 'text', label: 'Title' };
const spot = async () => (await call(person('viewer'), 'get_spot', { spotId: o.templateSpot })).spot;
const move = (templateVersionId: string, more: Record<string, unknown> = {}, as = person()) =>
  dispatch(registry, 'save_spot', { spotId: o.templateSpot, templateVersionId, ...more }, as);

beforeEach(async () => {
  o = await seedOrg(env.DB, `version-move-${++orgs}`);
});

describe('a Version move', () => {
  it('moves the draft to a newer approved version, keeping its id and playlist, a field with a default starting as it', async () => {
    const newer = await menu('1.1.0', { title, size: { type: 'select', label: 'Size', options: ['s', 'l'], default: 'l' } });
    expect(await move(newer)).toMatchObject({
      ok: true,
      output: { spot: { id: o.templateSpot, templateVersionId: newer, data: { title: 'Hello' } }, dropped: [] },
    });
    expect(await scope().playlists.items(o.playlist)).toContain(o.templateSpot);
  });

  it('moves to an older approved version too', async () => {
    const older = await menu('0.9.0', { title });
    expect(await move(older)).toMatchObject({ ok: true, output: { spot: { templateVersionId: older } } });
  });

  it('refuses a draft or retired version, and another template’s, by name', async () => {
    const draft = await menu('1.2.0', { title }, 'draft');
    const retired = await menu('1.3.0', { title }, 'retired');
    expect(await move(draft)).toMatchObject({
      ok: false,
      error: 'invalid_input',
      message: `${o.orgId}/menu@1.2.0 is draft: a spot moves only to an approved version`,
    });
    expect(await move(retired)).toMatchObject({ ok: false, message: `${o.orgId}/menu@1.3.0 is retired: a spot moves only to an approved version` });
    const other = await scope().templates.insert({ key: 'other', name: 'Other' });
    const elsewhere = await scope().templates.versions.insert({
      templateId: other.id,
      version: '1.0.0',
      manifestJson: JSON.stringify({ ...JSON.parse((await scope().templates.versions.get(o.templateVersion))!.manifestJson), id: 'other' }),
      bundleSha256: 'c'.repeat(64),
      status: 'approved',
    });
    expect(await move(elsewhere.id)).toMatchObject({ ok: false, message: expect.stringMatching(/is another template's version/) });
    expect((await spot()).templateVersionId).toBe(o.templateVersion);
  });

  it('discards the values of fields the version dropped, and names them', async () => {
    const two = await menu('2.0.0', { heading: { type: 'text', label: 'Heading', default: 'Menu' } });
    expect(await move(two)).toMatchObject({ ok: true, output: { spot: { data: { heading: '' } }, dropped: ['title'] } });
    expect((await spot()).data).toEqual({ heading: '' });
  });

  it('refuses a move the version’s checks fail, naming the field, and takes it with the data that version asks for in the same save', async () => {
    const two = await menu('2.0.0', { title: { type: 'text', label: 'Title', maxLength: 3 }, count: { type: 'number', label: 'Count', min: 3, max: 9 } });
    expect(await move(two)).toMatchObject({ ok: false, error: 'invalid_input', message: 'field "title" is longer than 3' });
    const before = await spot();
    expect(before.templateVersionId).toBe(o.templateVersion);
    expect(await move(two, { data: { title: 'Hi', count: 5 }, ifVersion: before.version })).toMatchObject({
      ok: true,
      output: { spot: { templateVersionId: two, data: { title: 'Hi', count: 5 } } },
    });
  });

  it('gives sample copy still unedited the new version’s, still marked, and a new text its sample copy', async () => {
    const fresh = (await call(person(), 'save_spot', { name: 'Fresh', kind: 'template', templateVersionId: o.templateVersion, sample: true })).spot;
    expect(fresh).toMatchObject({ data: { title: 'Title' }, sampleFields: { texts: ['title'] } });
    const newer = await menu('1.1.0', {
      title: { type: 'text', label: 'Title', default: 'Today' },
      note: { type: 'text', label: 'Note', default: 'Fresh daily' },
    });
    const r = await call(person(), 'save_spot', { spotId: fresh.id, templateVersionId: newer });
    expect(r.spot).toMatchObject({ data: { title: 'Today', note: 'Fresh daily' }, sampleFields: { texts: ['title', 'note'], lists: {} } });
    // The publish's sample-text refusal (#360) still holds it back.
    expect(await dispatch(registry, 'publish', {}, person('owner'))).toMatchObject({
      ok: false,
      error: 'sample_text',
      message: expect.stringContaining(fresh.id),
    });
  });

  it("is an agent's proposal: Reject puts the person's version back with its content", async () => {
    const two = await menu('2.0.0', { heading: { type: 'text', label: 'Heading', default: 'Menu' } });
    const read = await spot();
    const moved = await move(two, { ifVersion: read.version }, agent());
    expect(moved).toMatchObject({ ok: true, output: { dropped: ['title'] } });
    expect(await call(person('viewer'), 'get_agent_draft', { spotId: o.templateSpot })).toMatchObject({ proposed: true });
    // Held to the version it read.
    expect(await move(two, { ifVersion: read.version }, agent())).toMatchObject({ ok: false, error: 'conflict' });
    const back = await call(person(), 'revert_spot_draft', { spotId: o.templateSpot, ifVersion: read.version + 1 });
    expect(back).toMatchObject({ rejected: true, spot: { templateVersionId: o.templateVersion, data: { title: 'Hello' } } });
  });

  it('reaches screens only with the next publish, which promotes it', async () => {
    await call(person('owner'), 'publish', {});
    const newer = await menu('1.1.0', { title, size: { type: 'select', label: 'Size', options: ['s', 'l'], default: 'l' } });
    await call(person(), 'save_spot', { spotId: o.templateSpot, templateVersionId: newer });
    const live = () => call(person('viewer'), 'get_spot', { spotId: o.templateSpot, published: true });
    expect((await live()).spot.templateVersionId).toBe(o.templateVersion);
    expect((await spot()).draftChanged).toBe(true);
    await call(person('owner'), 'publish', {});
    expect((await live()).spot.templateVersionId).toBe(newer);
  });

  it('is no move to the version the spot is on, and none for a spot with no template', async () => {
    expect(await move(o.templateVersion)).toMatchObject({ ok: true, output: { spot: { templateVersionId: o.templateVersion }, dropped: [] } });
    expect(await dispatch(registry, 'save_spot', { spotId: o.imageSpot, templateVersionId: o.templateVersion }, person())).toMatchObject({
      ok: false,
      message: 'a image spot has no template',
    });
  });
});
