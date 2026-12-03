// The brand tool group, and brand kits through the publish: a kit is frozen into each manifest
// and an edit reaches screens only at the next publish.
import type { Spot, TemplateManifest } from '@signforge/contract';
import { fontById } from '@signforge/compiler';
import type { OrgScope } from '@signforge/db';
import { seedOrganization, testScope } from '@signforge/db/testing';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { type AgentLimiter, type Caller, describeTools, dispatch, grantOf, publishOrg, registry, type Scope } from '../src';
import { racing } from './calls';
import { memberOf } from './member';
import { sha256Hex } from '../src/dispatch';

const opts = { hash: sha256Hex, now: new Date('2026-11-17T12:00:00.000Z') };
const sha = (c: string) => c.repeat(64);

const COLORS = { primary: '#1d4ed8', accent: '#ffcc00', background: '#0b0f17', surface: '#1a2130', text: '#f5f7fa', muted: '#a3acbb' };

const branded: TemplateManifest = {
  id: 'branded',
  version: '1.0.0',
  name: 'Branded',
  fields: { title: { type: 'text', label: 'Title', default: 'Hello' }, accent: { type: 'color', label: 'Accent', default: '$brand.accent' } },
  duration: { defaultMs: 8000, minMs: 4000, maxMs: 60000 },
  orientations: ['landscape', 'portrait'],
  uses: [],
  background: '#000',
  protocol: 2,
};

/** An org with two screens in group "front", one spot on the branded template, published content. */
async function setup(orgId: string) {
  await seedOrganization(env.DB, orgId);
  const org = testScope(env.DB, orgId);
  const lobby = await org.screens.insert({ name: 'Lobby', timezone: 'UTC', orientation: 'landscape' });
  const hall = await org.screens.insert({ name: 'Hall', timezone: 'UTC', orientation: 'landscape' });
  const front = await org.screenGroups.insert({ id: `${orgId}-front`, name: 'Front' });
  const back = await org.screenGroups.insert({ id: `${orgId}-back`, name: 'Back' });
  await org.screenGroups.setMembers(front.id, [lobby.id, hall.id]);
  const t = await org.templates.insert({ key: 'branded', name: 'Branded' });
  const v = await org.templates.versions.insert({
    templateId: t.id,
    version: '1.0.0',
    manifestJson: JSON.stringify(branded),
    bundleSha256: sha('a'),
    status: 'approved',
    checkReportJson: JSON.stringify({ ok: true, bundleBytes: 1000, checks: [], checkedAt: 0, sourcesSha256: sha('0') }),
  });
  await org.spots.insert({
    id: `${orgId}-hello`,
    name: 'Hello',
    kind: 'template',
    durationMs: 8000,
    templateVersionId: v.id,
    dataJson: '{}',
    assetMapJson: '{}',
  });
  const main = await org.playlists.insert({ id: `${orgId}-main`, name: 'Main', transitionJson: JSON.stringify({ type: 'cut' }) });
  await org.playlists.setItems(main.id, [`${orgId}-hello`]);
  await org.commit((await org.settings.stage.set({ defaultPlaylistId: main.id })).writes);
  const owner = memberOf(org, 'owner');
  const call = async <T = any>(name: string, input: unknown): Promise<T> => {
    const r = await dispatch(registry, name, input, owner);
    if (!r.ok) throw new Error(`${name}: ${r.error}: ${r.message}`);
    return r.output as T;
  };
  const refusal = (name: string, input: unknown) => dispatch(registry, name, input, owner);
  return { org, lobby, hall, front, back, call, refusal, spot: `${orgId}-hello` };
}

/** Publish as the publish tool does: commit the writes and make each manifest desired, in one batch. */
async function publish(org: OrgScope) {
  const result = await publishOrg(org, opts);
  await org.commit([
    ...result.writes,
    ...result.screens.flatMap((s) => (s.manifest ? org.screens.stage.setDesiredManifest(s.screenId, s.manifest.id, null, []).writes : [])),
  ]);
  return result;
}
const accentOf = (r: Awaited<ReturnType<typeof publishOrg>>, screenId: string, spot: string) =>
  (r.screens.find((s) => s.screenId === screenId)?.manifest?.spots[spot] as Extract<Spot, { kind: 'template' }> | undefined)?.data.accent;

describe('brand tools', () => {
  it('lists the curated fonts with their licences', async () => {
    const { call } = await setup('brand-fonts');
    const { fonts, next } = await call('list_fonts', {});
    expect(next).toBeNull();
    expect(fonts.length).toBeGreaterThanOrEqual(6);
    expect(fonts[0]).toMatchObject({ id: expect.stringMatching(/^base\//), licence: { spdx: 'OFL-1.1' } });
  });

  it('creates a kit with derived on-colours and warnings, makes the first the default, and shows where it reaches', async () => {
    const { call, lobby, hall } = await setup('brand-create');
    const { brandKit, madeDefault } = await call('save_brand_kit', { name: 'House', colors: { ...COLORS, muted: '#22272f' }, displayFontId: 'base/oswald' });
    expect(madeDefault).toBe(true);
    expect(brandKit.id).toMatch(/^bk_/);
    expect(brandKit).toMatchObject({
      name: 'House',
      shape: 'soft',
      colors: { ...COLORS, muted: '#22272f', onPrimary: '#ffffff', onAccent: '#000000' },
      derived: ['onPrimary', 'onAccent'],
      displayFont: { id: 'base/oswald', family: 'Oswald' },
      bodyFont: null,
      logo: null,
      isDefault: true,
      reach: [hall.id, lobby.id].sort(),
      warnings: ['muted on background is 1.27:1, below 4.5:1'],
    });
    const second = await call('save_brand_kit', { name: 'Winter', colors: COLORS, shape: 'round' });
    expect(second).toMatchObject({ brandKit: { isDefault: false, reach: [], warnings: [] }, madeDefault: false });
    // The first kit, made the default without makeDefault, is found under Made the default; the second is not (#507).
    const { entries } = await call('list_audit_log', { action: 'set_default_brand_kit' });
    expect(entries.map((e: { target: { id: string } }) => e.target.id)).toEqual([brandKit.id]);
    const { brandKits, next } = await call('list_brand_kits', {});
    expect(brandKits.map((k: { name: string }) => k.name).sort()).toEqual(['House', 'Winter']);
    expect(next).toBeNull();
  });

  it('refuses a font not in the catalogue and a logo that is not an image of this org', async () => {
    const { refusal } = await setup('brand-refuse');
    expect(await refusal('save_brand_kit', { name: 'x', colors: COLORS, bodyFontId: 'base/comic-sans' })).toMatchObject({
      ok: false,
      error: 'invalid_input',
    });
    expect(await refusal('save_brand_kit', { name: 'x', colors: { ...COLORS, accent: 'yellow' } })).toMatchObject({ ok: false, error: 'invalid_input' });
    expect(await refusal('save_brand_kit', { name: 'x', colors: COLORS, logoOnDarkAssetId: 'ast_nothing' })).toMatchObject({ ok: false, error: 'not_found' });
  });

  it('assigns kits to screens and groups, and a group conflict shows on that screen only', async () => {
    const { call, refusal, lobby, hall, front, back, org } = await setup('brand-assign');
    const house = (await call('save_brand_kit', { name: 'House', colors: COLORS })).brandKit;
    const winter = (await call('save_brand_kit', { name: 'Winter', colors: { ...COLORS, accent: '#00aaff' } })).brandKit;
    await call('assign_brand_kit', { brandKitId: winter.id, groupId: back.id });
    await org.screenGroups.setMembers(back.id, [lobby.id]);

    // Lobby is in front (no choice) and back (winter): back's choice applies.
    expect((await call('get_brand_kit', { brandKitId: winter.id })).brandKit).toMatchObject({ groupIds: [back.id], reach: [lobby.id] });
    await call('assign_brand_kit', { brandKitId: house.id, groupId: front.id });
    const { brandKit } = await call('get_brand_kit', { brandKitId: house.id });
    expect(brandKit).toMatchObject({ groupIds: [front.id], reach: [hall.id] });
    expect(brandKit.conflicts).toEqual([
      {
        screenId: lobby.id,
        problem: `groups ${[back.id, front.id].sort().join(' and ')} choose different brand kits (${[house.id, winter.id].sort().join(', ')}); choose one for the screen`,
      },
    ]);

    const result = await publishOrg(org, opts);
    expect(result.screens.find((s) => s.screenId === hall.id)).toMatchObject({ problems: [] });
    const torn = result.screens.find((s) => s.screenId === lobby.id)!;
    expect(torn.manifest).toBeUndefined();
    expect(torn.problems).toEqual([`brand: ${brandKit.conflicts[0].problem}`]);

    // The screen's own choice settles it; null removes it again.
    await call('assign_brand_kit', { brandKitId: winter.id, screenId: lobby.id });
    expect((await call('get_brand_kit', { brandKitId: winter.id })).brandKit).toMatchObject({ screenIds: [lobby.id], reach: [lobby.id], conflicts: [] });
    await call('assign_brand_kit', { brandKitId: null, screenId: lobby.id });
    expect((await call('get_brand_kit', { brandKitId: winter.id })).brandKit).toMatchObject({ screenIds: [], reach: [] });

    expect(await refusal('assign_brand_kit', { brandKitId: house.id })).toMatchObject({ ok: false, error: 'invalid_input' });
    expect(await refusal('assign_brand_kit', { brandKitId: house.id, screenId: lobby.id, groupId: front.id })).toMatchObject({
      ok: false,
      error: 'invalid_input',
    });
  });

  it('sets the default', async () => {
    const { call } = await setup('brand-default');
    await call('save_brand_kit', { name: 'House', colors: COLORS });
    const winter = (await call('save_brand_kit', { name: 'Winter', colors: COLORS })).brandKit;
    expect((await call('save_brand_kit', { brandKitId: winter.id, makeDefault: true })).brandKit).toMatchObject({ isDefault: true, reach: expect.any(Array) });
    const { brandKits } = await call('list_brand_kits', {});
    expect(brandKits.filter((k: { isDefault: boolean }) => k.isDefault).map((k: { id: string }) => k.id)).toEqual([winter.id]);
  });

  it('updates a kit: a hand-set on-colour is kept, null derives it again', async () => {
    const { call } = await setup('brand-update');
    const kit = (await call('save_brand_kit', { name: 'House', colors: { ...COLORS, onAccent: '#333333' } })).brandKit;
    expect(kit.derived).toEqual(['onPrimary']);
    const { brandKit } = await call('save_brand_kit', { brandKitId: kit.id, colors: { accent: '#ff0000', onAccent: null }, shape: 'square', name: 'Home' });
    expect(brandKit).toMatchObject({
      name: 'Home',
      shape: 'square',
      colors: { accent: '#ff0000', onAccent: '#000000', primary: COLORS.primary },
      derived: ['onPrimary', 'onAccent'],
    });
  });
});

describe('brand at publish', () => {
  it('leaves stored manifests unchanged when a kit is edited, until the next publish', async () => {
    const { call, org, lobby, spot } = await setup('brand-frozen');
    const kit = (await call('save_brand_kit', { name: 'House', colors: COLORS })).brandKit;
    const first = await publish(org);
    expect(accentOf(first, lobby.id, spot)).toBe('#ffcc00');
    expect(first.screens.find((s) => s.screenId === lobby.id)?.manifest?.brand).toMatchObject({
      id: kit.id,
      colors: { accent: '#ffcc00', onAccent: '#000000' },
      shape: 'soft',
    });
    const stored = await org.screens.get(lobby.id);

    await call('save_brand_kit', { brandKitId: kit.id, colors: { accent: '#ff0000' } });
    expect(await org.screens.get(lobby.id)).toEqual(stored);

    const second = await publish(org);
    expect(accentOf(second, lobby.id, spot)).toBe('#ff0000');
    expect((await org.screens.get(lobby.id))?.desiredManifestId).not.toBe(stored?.desiredManifestId);
  });

  it('carries the logo as the rendition for the screen, and the catalogue font with its files', async () => {
    const { call, org, lobby } = await setup('brand-logo');
    const logo = await org.assets.insert({
      kind: 'image',
      name: 'logo.png',
      sha256: sha('c'),
      type: 'image/png',
      size: 500,
      width: 400,
      height: 200,
      status: 'verified',
    });
    await org.assets.renditions.insert({ assetId: logo.id, orientation: 'landscape', sha256: sha('c'), type: 'image/png', size: 500, width: 400, height: 200 });
    await org.assets.renditions.insert({ assetId: logo.id, orientation: 'portrait', sha256: sha('d'), type: 'image/png', size: 500, width: 400, height: 200 });
    await call('save_brand_kit', { name: 'House', colors: COLORS, logoOnDarkAssetId: logo.id, bodyFontId: 'base/inter' });
    const manifest = (await publishOrg(org, opts)).screens.find((s) => s.screenId === lobby.id)!.manifest!;
    expect(manifest.brand?.logo).toEqual({ onDark: sha('c') });
    expect(manifest.files[sha('c')]).toEqual({ size: 500, type: 'image/png' });
    const inter = fontById('base/inter')!;
    expect(manifest.brand?.fonts.body).toEqual({
      id: 'base/inter',
      family: 'Inter',
      files: inter.files.map(({ weight, style, file }) => ({ weight, style, file })),
    });
    expect(manifest.brand?.fonts.display).toBeUndefined();
    for (const f of inter.files) expect(manifest.files[f.file]).toEqual({ size: f.size, type: 'font/woff2' });
  });

  it('refuses a logo that is still being checked or was rejected, in the words the publish uses', async () => {
    const { refusal, org } = await setup('brand-logo-unverified');
    for (const [status, message] of [
      ['pending', 'is still being checked'],
      ['rejected', 'was rejected'],
    ] as const) {
      const logo = await org.assets.insert({
        kind: 'image',
        name: 'logo.png',
        sha256: sha('f'),
        type: 'image/png',
        size: 500,
        width: 400,
        height: 200,
        status,
      });
      expect(await refusal('save_brand_kit', { name: 'House', colors: COLORS, logoOnDarkAssetId: logo.id })).toMatchObject({
        ok: false,
        error: 'invalid_input',
        details: [{ path: 'logoOnDarkAssetId', message: `asset ${logo.id} ${message}` }],
      });
    }
  });

  it('refuses to delete an asset a kit uses as its logo', async () => {
    const { call, refusal, org } = await setup('brand-logo-delete');
    const logo = await org.assets.insert({
      kind: 'image',
      name: 'logo.svg',
      sha256: sha('e'),
      type: 'image/svg+xml',
      size: 500,
      width: 0,
      height: 0,
      status: 'verified',
    });
    const kit = (await call('save_brand_kit', { name: 'House', colors: COLORS, logoOnDarkAssetId: logo.id })).brandKit;
    expect(await refusal('delete', { type: 'asset', id: logo.id })).toMatchObject({ ok: false, error: 'conflict', details: { brandKitIds: [kit.id] } });
  });
});

// Kits have no drafts: every publish reads them live, so an agent changes one only with the right to publish (#388).
describe('who may change a kit (#388)', () => {
  const unlimited: AgentLimiter = { take: async () => ({ ok: true }), audited: async () => {} };
  const agentOf = (org: OrgScope, role: Caller['role'], scopes: Scope[]): Caller => ({
    org,
    role,
    scopes,
    actor: { kind: 'agent', id: `grant-${role}`, clientId: 'agent-app' },
    blobs: env.BLOBS,
    services: {},
    agentLimiter: unlimited,
  });
  const DRAFT: Scope[] = ['content:read', 'content:draft'];
  const PUBLISH: Scope[] = [...DRAFT, 'content:publish'];
  const editorsPublish = async (org: OrgScope, on: boolean) =>
    expect(await dispatch(registry, 'update_org_settings', { editorsPublish: on }, memberOf(org, 'owner'))).toMatchObject({ ok: true });
  const kitCalls = (kitId: string, screenId: string) =>
    [
      ['save_brand_kit', { name: 'Agent kit', colors: COLORS }],
      ['save_brand_kit', { brandKitId: kitId, colors: { accent: '#ff0000' } }],
      ['save_brand_kit', { brandKitId: kitId, makeDefault: true }],
      ['assign_brand_kit', { brandKitId: kitId, screenId }],
    ] as const;

  it('refuses an agent without content:publish every kit write, and writes nothing', async () => {
    const { call, org, lobby } = await setup('brand-agent-draft');
    await call('save_brand_kit', { name: 'House', colors: COLORS });
    const other = (await call('save_brand_kit', { name: 'Other', colors: COLORS })).brandKit;
    const before = { kits: await call('list_brand_kits', {}), assignments: await org.brandKits.assignments.list() };
    for (const [name, input] of kitCalls(other.id, lobby.id)) {
      const r = await dispatch(registry, name, input, agentOf(org, 'owner', DRAFT));
      expect(r, `${name} ${JSON.stringify(input)}`).toMatchObject({ ok: false, error: 'forbidden' });
      expect((r as { message: string }).message).toMatch(/content:publish/);
      expect((r as { message: string }).message).toMatch(/next publish/);
    }
    expect(await call('list_brand_kits', {})).toEqual(before.kits);
    expect(await org.brandKits.assignments.list()).toEqual(before.assignments);
  });

  it('lets an agent with content:publish make the same calls', async () => {
    const { call, org, lobby } = await setup('brand-agent-publish');
    const other = (await call('save_brand_kit', { name: 'Other', colors: COLORS })).brandKit;
    for (const [name, input] of kitCalls(other.id, lobby.id))
      expect(await dispatch(registry, name, input, agentOf(org, 'editor', PUBLISH)), name).toMatchObject({ ok: true });
  });

  it('refuses the agent of an editor where only owners publish, in those words', async () => {
    const { call, org, lobby } = await setup('brand-agent-owners');
    const other = (await call('save_brand_kit', { name: 'Other', colors: COLORS })).brandKit;
    await editorsPublish(org, false);
    for (const [name, input] of kitCalls(other.id, lobby.id))
      expect(await dispatch(registry, name, input, agentOf(org, 'editor', PUBLISH)), name).toMatchObject({
        ok: false,
        error: 'forbidden',
        message: 'Only owners publish in this organization',
      });
  });

  it('refuses the agent of an editor whose grant lost content:publish where only owners publish, in those words', async () => {
    const { call, org, lobby } = await setup('brand-agent-owners-draft');
    const other = (await call('save_brand_kit', { name: 'Other', colors: COLORS })).brandKit;
    await editorsPublish(org, false);
    for (const [name, input] of kitCalls(other.id, lobby.id))
      expect(await dispatch(registry, name, input, agentOf(org, 'editor', DRAFT)), name).toMatchObject({
        ok: false,
        error: 'forbidden',
        message: 'Only owners publish in this organization',
      });
  });

  it("names the kit writes in describe(brand_kit)'s changedBy only to an agent with the right to publish", async () => {
    const { org } = await setup('brand-agent-describe');
    const changedBy = async (scopes: Scope[]) => {
      const r = await dispatch(registry, 'describe', { type: 'brand_kit' }, agentOf(org, 'owner', scopes));
      return (r as { output: { changedBy: string[] } }).output.changedBy;
    };
    expect(await changedBy(DRAFT)).not.toEqual(expect.arrayContaining(['save_brand_kit']));
    expect(await changedBy(DRAFT)).not.toContain('assign_brand_kit');
    expect(await changedBy(PUBLISH)).toEqual(expect.arrayContaining(['save_brand_kit', 'assign_brand_kit']));
  });

  it("holds an editor's agent's right to publish to the commit: one whose editors stop publishing meanwhile writes nothing", async () => {
    const { call, org, lobby } = await setup('brand-agent-race');
    const other = (await call('save_brand_kit', { name: 'Other', colors: COLORS })).brandKit;
    const userId = 'brand-agent-race-editor';
    await env.DB.batch([
      env.DB.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)').bind(
        userId,
        'Editor',
        `${userId}@signforge.test`,
      ),
      env.DB.prepare('INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, 0)').bind(
        `${userId}-m`,
        'brand-agent-race',
        userId,
        'editor',
      ),
    ]);
    const before = await org.brandKits.assignments.list();
    const raced = racing({ ...agentOf(org, 'editor', PUBLISH), member: userId }, () => editorsPublish(org, false));
    expect(await dispatch(registry, 'assign_brand_kit', { brandKitId: other.id, screenId: lobby.id }, raced)).toMatchObject({
      ok: false,
      error: 'forbidden',
      message: 'Only owners publish in this organization',
    });
    expect(await org.brandKits.assignments.list()).toEqual(before);
  });

  it("keeps kits an editor's to change in the CMS, whether or not editors publish", async () => {
    const { org, lobby } = await setup('brand-person-editor');
    for (const on of [true, false]) {
      await editorsPublish(org, on);
      const editor = memberOf(org, 'editor');
      const made = await dispatch(registry, 'save_brand_kit', { name: `Kit ${on}`, colors: COLORS }, editor);
      expect(made).toMatchObject({ ok: true });
      const kitId = (made as { output: { brandKit: { id: string } } }).output.brandKit.id;
      for (const [name, input] of kitCalls(kitId, lobby.id).slice(1)) expect(await dispatch(registry, name, input, editor), name).toMatchObject({ ok: true });
    }
  });

  it('lists the kit writes to an agent only with the right to publish', async () => {
    const { org } = await setup('brand-agent-list');
    const listed = async (c: Caller) => describeTools(registry, await grantOf(c)).map((t) => t.name);
    expect(await listed(agentOf(org, 'owner', DRAFT))).not.toContain('save_brand_kit');
    expect(await listed(agentOf(org, 'owner', DRAFT))).not.toContain('assign_brand_kit');
    expect(await listed(agentOf(org, 'owner', DRAFT))).toContain('save_spot');
    expect(await listed(agentOf(org, 'owner', PUBLISH))).toEqual(expect.arrayContaining(['save_brand_kit', 'assign_brand_kit']));
    expect(await listed(memberOf(org, 'editor'))).toEqual(expect.arrayContaining(['save_brand_kit', 'assign_brand_kit']));
  });
});

// The preview names each screen a kit change reaches, against the kit in the manifest that screen has (#388).
describe('the publish preview names kit changes (#388)', () => {
  const reasons = (out: { screens: { name: string; reasons: string[] }[] }) => out.screens.map((s) => [s.name, s.reasons]);

  it('names the kit whose contents changed on each screen using it', async () => {
    const { call } = await setup('brand-preview-colors');
    const house = (await call('save_brand_kit', { name: 'House style', colors: COLORS })).brandKit;
    await call('publish', {});
    expect((await call('preview_publish', {})).screens).toEqual([]);
    await call('save_brand_kit', { brandKitId: house.id, colors: { accent: '#ff0000' } });
    expect(reasons(await call('preview_publish', {}))).toEqual([
      ['Hall', ['brand kit House style changed']],
      ['Lobby', ['brand kit House style changed']],
    ]);
  });

  it('names the kit a screen would now get, after an assignment or a new default', async () => {
    const { call, lobby } = await setup('brand-preview-assign');
    await call('save_brand_kit', { name: 'House style', colors: COLORS });
    const winter = (await call('save_brand_kit', { name: 'Winter', colors: { ...COLORS, primary: '#0000ff' } })).brandKit;
    await call('publish', {});
    await call('assign_brand_kit', { brandKitId: winter.id, screenId: lobby.id });
    expect(reasons(await call('preview_publish', {}))).toEqual([['Lobby', ['gets brand kit Winter']]]);
    await call('publish', {});
    await call('save_brand_kit', { brandKitId: winter.id, makeDefault: true });
    expect(reasons(await call('preview_publish', {}))).toEqual([['Hall', ['gets brand kit Winter']]]);
  });

  it("names no kit change for a screen turned to portrait, whose logo is the kit's other rendition", async () => {
    const { call, org, lobby } = await setup('brand-preview-rotate');
    const logo = await org.assets.insert({
      kind: 'image',
      name: 'logo.png',
      sha256: sha('c'),
      type: 'image/png',
      size: 500,
      width: 400,
      height: 200,
      status: 'verified',
    });
    await org.assets.renditions.insert({ assetId: logo.id, orientation: 'landscape', sha256: sha('c'), type: 'image/png', size: 500, width: 400, height: 200 });
    await org.assets.renditions.insert({ assetId: logo.id, orientation: 'portrait', sha256: sha('d'), type: 'image/png', size: 500, width: 400, height: 200 });
    await call('save_brand_kit', { name: 'House style', colors: COLORS, logoOnDarkAssetId: logo.id });
    await call('publish', {});
    await call('update_screen', { screenId: lobby.id, orientation: 'portrait' });
    const lobbyReasons = reasons(await call('preview_publish', {})).find(([name]) => name === 'Lobby')?.[1];
    expect(lobbyReasons).toBeDefined();
    expect(lobbyReasons).not.toContain('brand kit House style changed');
  });

  it('keeps the reasons of a change that is not the kit, and adds no kit reason', async () => {
    const { call, spot } = await setup('brand-preview-other');
    await call('save_brand_kit', { name: 'House style', colors: COLORS });
    await call('publish', {});
    await call('save_spot', { spotId: spot, durationMs: 9000 });
    expect(reasons(await call('preview_publish', {}))).toEqual([
      ['Hall', ['spot Hello changed']],
      ['Lobby', ['spot Hello changed']],
    ]);
  });
});
