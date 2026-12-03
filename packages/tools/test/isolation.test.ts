// Generated from the registry: every tool, called as org B's owner with one of org A's ids, finds
// nothing and changes nothing. The id fields come from each tool's input schema, optional ones and
// those of one branch included; each is tried on its own, the rest of the input naming org B's
// own rows, so a check on one id cannot hide a missing check on another. A new tool is covered as
// soon as it is registered; a new kind of id field fails here until it is mapped below.
import { scoped, startPairing } from '@signforge/db';
import { ORG_ROW_IDS, seedTeam, seedTwoOrgs, type Seeded, type SeededOrg } from '@signforge/db/testing';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { dispatch, manifestKey, orgBlobKey, registry, templateUploadKey, TOOLS, type AnyTool, type Caller } from '../src';
import { pendingFor } from './connectors-stub';
import { fakeServices } from './services';

/** Each org's manifest for its screen, and its uploaded template bundle and sources. */
const FILES = {
  'org-a': { manifest: 'a'.repeat(64), bundle: 'b'.repeat(64), sources: 'c'.repeat(64) },
  'org-b': { manifest: 'd'.repeat(64), bundle: 'e'.repeat(64), sources: 'f'.repeat(64) },
} as const;

/** An org's row for each kind of id a tool input can name (`screenId` → `screen`). */
const ORG_IDS: Record<string, (o: SeededOrg) => string> = {
  ...ORG_ROW_IDS,
  manifest: (o) => files(o).manifest,
  bundle: (o) => files(o).bundle,
  sources: (o) => files(o).sources,
};
const files = (o: SeededOrg) => FILES[o.orgId as keyof typeof FILES];

/** Ids that name a catalogue every org shares, not an org's row: any org may use them. */
const CATALOGUE_IDS: Record<string, string> = { displayFont: 'base/oswald', bodyFont: 'base/inter' };

/** Ids that name no row at all, so no org has one to lend: an R2 multipart upload's (finalize_upload finds the asset first). */
const NOT_ROWS = new Set(['upload']);

/**
 * Inputs whose ids are only compared with the org's own rows, never read by: `allowSample` (#360)
 * acknowledges sample text in the spots a publish promotes, so org A's spot id matches none of them.
 */
const MATCHED_ONLY = new Set(['allowSample']);

/** The kind of id a field names, if it names one: `screenId` → `screen`, `groupIds` → `group`. */
const kindOf = (key: string) => (key.endsWith('Ids') ? key.slice(0, -3) : key.endsWith('Id') ? key.slice(0, -2) : undefined);

interface IdField {
  path: string[];
  kind: string;
  many: boolean;
  optional: boolean;
}

/** Every id field of an input schema (as JSON Schema), at any depth, optional or not, in every branch. */
function idFields(schema: unknown, path: string[] = []): IdField[] {
  const s = (schema ?? {}) as {
    properties?: Record<string, unknown>;
    required?: string[];
    anyOf?: unknown[];
    items?: { properties?: unknown };
    additionalProperties?: unknown;
  };
  if (MATCHED_ONLY.has(path.at(-1) ?? '')) return [];
  if (s.anyOf) return s.anyOf.flatMap((b) => idFields(b, path));
  // A list of objects (import_screen_labels' screens): each id in it reached through the list's first item, `0`.
  if (s.items?.properties) return idFields(s.items, [...path, '0']);
  // A record's values (a spot's bindings by field name): `*` stands for any key, and REACHED_BY gives the input.
  if (typeof s.additionalProperties === 'object') return idFields(s.additionalProperties, [...path, '*']).map((f) => ({ ...f, optional: true }));
  return Object.entries(s.properties ?? {}).flatMap(([key, prop]) => {
    const kind = kindOf(key);
    if (kind && !CATALOGUE_IDS[kind] && !NOT_ROWS.has(kind)) {
      if (!ORG_IDS[kind]) throw new Error(`input field "${key}" names ids of kind "${kind}": add it to ORG_IDS`);
      return [{ path: [...path, key], kind, many: key.endsWith('Ids'), optional: !s.required?.includes(key) }];
    }
    return idFields(prop, [...path, key]);
  });
}

const unique = (fields: IdField[]) => [...new Map(fields.map((f) => [f.path.join('.'), f])).values()];

/** A copy of `v` with `value` at `path` (undefined removes it). */
function setPath(v: unknown, path: string[], value: unknown): unknown {
  const [key, ...rest] = path;
  // A list's item, by its place: the list copied as a list.
  const obj = (/^\d+$/.test(key!) ? [...(Array.isArray(v) ? v : [])] : { ...(v ?? {}) }) as Record<string, unknown>;
  if (rest.length) obj[key!] = setPath(obj[key!], rest, value);
  else if (value === undefined) delete obj[key!];
  else obj[key!] = value;
  return obj;
}
const getPath = (v: unknown, path: string[]): unknown => path.reduce<unknown>((x, k) => (x as Record<string, unknown> | undefined)?.[k], v);

/** The value of an id field naming `o`'s row: a list names it once. */
const own = (f: IdField, o: SeededOrg) => (f.many ? [ORG_IDS[f.kind]!(o)] : ORG_IDS[f.kind]!(o));

/** `example` with every id field it has naming org B's own rows. */
function withOwnIds(tool: AnyTool, fields: IdField[], b: SeededOrg): unknown {
  let input: unknown = tool.example;
  for (const f of fields) if (getPath(input, f.path) != null) input = setPath(input, f.path, own(f, b));
  return input;
}

/**
 * An input naming org A's row in `field` and org B's own rows everywhere else, valid for the tool:
 * the example (B's ids), with the field and every other optional id field filled; failing that,
 * with only this field added; failing that, without the other optional id fields (a branch).
 */
function oneForeignId(tool: AnyTool, fields: IdField[], field: IdField, s: Seeded): unknown {
  const a = s.a;
  const foreign = field.many ? [ORG_IDS[field.kind]!(s.b), ORG_IDS[field.kind]!(a)] : ORG_IDS[field.kind]!(a);
  const base = withOwnIds(tool, fields, s.b);
  const others = fields.filter((f) => f !== field && f.optional);
  const candidates = [
    others.reduce((v, f) => (getPath(v, f.path) == null ? setPath(v, f.path, own(f, s.b)) : v), base),
    base,
    others.reduce((v, f) => setPath(v, f.path, undefined), base),
  ].map((v) => setPath(v, field.path, foreign));
  if (field.path.includes('*')) throw new Error(`${tool.name}: ${field.path.join('.')} is inside a record; give it an input in REACHED_BY`);
  const valid = candidates.find((c) => tool.input.safeParse(c).success);
  if (!valid) throw new Error(`${tool.name}: no valid input names org A's ${field.path.join('.')}; give the tool an example that reaches it`);
  return valid;
}

/**
 * Tools that list what org B's own calls were given, which this test fills with org A's ids: the
 * audit log. Each must list exactly org B's own rows instead.
 */
const LISTS_CALLS: Record<string, (out: unknown) => unknown> = {
  list_audit_log: (out) => (out as { entries: { at: number; action: string; actor: { id: string } }[] }).entries.map((e) => [e.at, e.action, e.actor.id]),
};

/**
 * Tools whose ids sit in a list of draft pins, `{ kind, id, version }`, which no field's name says:
 * each runs with org B's own draft here, and is refused org A's below.
 */
/** What `delete` deletes, by its `type`, and the kind of id each names. */
const DELETED: Record<string, string> = { asset: 'asset', data_source: 'dataSource', playlist: 'playlist', schedule_entry: 'scheduleEntry' };

const PINNED: Record<string, (o: SeededOrg) => unknown> = {
  request_publish: (o) => ({ drafts: [{ kind: 'spot', id: o.templateSpot, version: 1 }], reason: 'Weekend hours' }),
};

/** Fields whose foreign id is refused by the check of another field, which the tool makes first. */
const REFUSED_BY_ANOTHER = new Set([
  // The credential is looked up first and must belong to the screen named.
  'revoke_screen_credential.screenId',
]);

/**
 * Fields the tool's one example cannot reach with every other optional id filled, because the
 * spot tools take a flat input whose fields belong to one kind of spot: the input that reaches
 * each, naming org A's row there and org B's own rows elsewhere.
 */
const REACHED_BY: Record<string, (s: Seeded) => unknown> = {
  // A change names the row, and takes none of a new one's fields.
  'save_spot.spotId': (s) => ({ spotId: s.a.templateSpot, name: 'Theirs' }),
  'save_data_source.dataSourceId': (s) => ({ dataSourceId: s.a.dataSource, name: 'Theirs' }),
  'save_spot.templateVersionId': (s) => ({ name: 'Menu', kind: 'template', templateVersionId: s.a.templateVersion }),
  'save_spot.assetId': (s) => ({ name: 'Logo', kind: 'image', assetId: s.a.asset }),
  'save_spot.bindings.*.dataSourceId': (s) => ({
    name: 'Menu',
    kind: 'template',
    templateVersionId: s.b.templateVersion,
    bindings: { title: { dataSourceId: s.a.dataSource, path: 't' } },
  }),
  // A schedule entry is aimed at a group or a screen, never both: one input for each.
  'save_schedule_entry.screenId': (s) => ({ playlistId: s.b.playlist, target: 'screen', screenId: s.a.screen }),
  'start_takeover.groupId': (s) => ({ playlistId: s.b.playlist, target: 'group', groupId: s.a.group, endsAt: '2026-11-17T20:00:00Z' }),
  'start_takeover.screenId': (s) => ({ playlistId: s.b.playlist, target: 'screen', screenId: s.a.screen, endsAt: '2026-11-17T20:00:00Z' }),
  'takeover.groupId': (s) => ({ action: 'publish', playlistId: s.b.playlist, target: 'group', groupId: s.a.group, endsAt: '2026-11-17T20:00:00Z' }),
  'takeover.screenId': (s) => ({ action: 'publish', playlistId: s.b.playlist, target: 'screen', screenId: s.a.screen, endsAt: '2026-11-17T20:00:00Z' }),
  'takeover.scheduleEntryId': (s) => ({ action: 'end', scheduleEntryId: s.a.scheduleEntry }),
  // An assetId renews an image's upload, and takes nothing else.
  'start_upload.assetId': (s) => ({ kind: 'image', assetId: s.a.asset }),
  'save_schedule_entry.groupId': (s) => ({ scheduleEntryId: s.b.scheduleEntry, target: 'group', groupId: s.a.group, ifVersion: 1 }),
  // A provider source takes a resource with its connection, and no feed URL.
  'save_data_source.connectionId': (s) => ({ name: 'Rooms', format: 'json', connectionId: s.a.connection, resource: 'calendar-1' }),
};

let s: Seeded;
let callerB: Caller;
let before: unknown;

/** Everything of org A's that a tool could change. */
async function orgAState() {
  const a = scoped(env.DB, 'org-a');
  return {
    screens: await a.screens.list(),
    groups: await a.screenGroups.list(),
    members: await a.screenGroups.members(s.a.group),
    credentials: await a.screens.credentials.list(),
    templates: await a.templates.list(),
    templateVersions: await a.templates.versions.list(),
    assets: await a.assets.list(),
    renditions: await a.assets.renditions.list(),
    audit: await a.auditLog.list(),
    brandKits: await a.brandKits.list(),
    brandAssignments: await a.brandKits.assignments.list(),
    dataSources: await a.dataSources.list(),
    connections: await a.connections.list(),
    authorizations: await a.connections.authorizations.list(),
    snapshots: await a.dataSources.snapshots([s.a.dataSource]),
    spots: await a.spots.list(),
    scheduleEntries: await a.scheduleEntries.list(),
    alertChannels: await a.alertChannels.list(),
    alertDeliveries: await a.alertDeliveries.list({ take: 100 }),
    team: await a.members.list(),
    invitations: await a.invitations.pending(),
  };
}

beforeAll(async () => {
  s = await seedTwoOrgs(env.DB);
  for (const o of [s.a, s.b]) {
    await seedTeam(env.DB, o.orgId);
    await env.BLOBS.put(manifestKey(o.orgId, o.screen, files(o).manifest), '{}');
    await env.BLOBS.put(orgBlobKey(o.orgId, files(o).bundle), '<!doctype html>');
    await env.BLOBS.put(orgBlobKey(o.orgId, files(o).sources), '{}');
  }
  callerB = {
    org: scoped(env.DB, 'org-b'),
    role: 'owner',
    actor: { kind: 'user', id: 'user-b', clientId: 'test' },
    blobs: env.BLOBS,
    services: fakeServices,
  };
  // finish_connection's example state, pending for org B's owner.
  await pendingFor('org-b', 'user-b');
  // claim_screen's example code, open to claim.
  await startPairing(env.DB, { code: 'ABC234', pollTokenHash: 'a'.repeat(64), now: Date.now() });
  before = await orgAState();
});

describe("every tool, as org B's owner with one of org A's ids", () => {
  it('covers the whole registry', () => {
    expect(TOOLS.length).toBe(registry.size);
    expect(TOOLS.length).toBeGreaterThan(0);
  });

  it('finds the id fields that are optional or in one branch only', () => {
    const paths = (name: string) =>
      unique(idFields(z.toJSONSchema(registry.get(name)!.input, { io: 'input', unrepresentable: 'any' }))).map((f) => f.path.join('.'));
    expect(paths('assign_brand_kit')).toEqual(['brandKitId', 'screenId', 'groupId']);
    expect(paths('save_brand_kit')).toEqual(['brandKitId', 'logoOnDarkAssetId', 'logoOnLightAssetId']);
    expect(paths('save_group')).toEqual(['groupId', 'screenIds']);
    expect(paths('save_spot')).toContain('bindings.*.dataSourceId');
  });

  it("signs template uploads into org B's upload area only, and registers none of org A's uploads (M4-12)", async () => {
    const theirs = files(s.a).bundle;
    const created = await dispatch(
      registry,
      'create_template_upload',
      { bundle: { sha256: theirs, size: 15 }, sources: { sha256: 'a'.repeat(64), size: 2 } },
      callerB,
    );
    expect(created).toMatchObject({
      ok: true,
      output: {
        uploads: [
          { url: expect.stringContaining(`/blobs/${templateUploadKey('org-b', theirs)}?`) },
          { url: expect.stringContaining(`/blobs/${templateUploadKey('org-b', 'a'.repeat(64))}?`) },
        ],
      },
    });

    // Org A's upload, PUT and not registered yet: org B's register neither finds it nor, as a mismatch, deletes it.
    await env.BLOBS.put(templateUploadKey('org-a', theirs), '<!doctype html>');
    const registered = await dispatch(registry, 'register_template_version', { manifest: {}, bundleId: theirs, sourcesId: files(s.b).sources }, callerB);
    expect(registered).toMatchObject({ ok: false, error: 'not_found', message: expect.stringContaining(theirs) });
    expect(await env.BLOBS.head(templateUploadKey('org-a', theirs))).not.toBeNull();
  });

  it("refuses a draft pin naming org A's draft as not there (version 0), for publish and request_publish", async () => {
    const pins = [{ kind: 'spot', id: s.a.templateSpot, version: 1 }];
    for (const [name, input] of [
      ['publish', { drafts: pins }],
      ['request_publish', { drafts: pins, reason: 'Weekend hours' }],
    ] as const) {
      expect(await dispatch(registry, name, input, callerB), name).toMatchObject({
        ok: false,
        error: 'conflict',
        details: { id: s.a.templateSpot, version: 0 },
      });
    }
  });

  // `delete` names its id by its type (#345), which no field's name says: each type is a case of its own.
  for (const [type, kind] of Object.entries(DELETED)) {
    it(`delete: finds nothing of org A as a ${type}`, async () => {
      const result = await dispatch(registry, 'delete', { type, id: ORG_IDS[kind]!(s.a) }, callerB);
      expect(result, JSON.stringify(result)).toMatchObject({ ok: false, error: 'not_found', message: expect.stringContaining(ORG_IDS[kind]!(s.a)) });
    });
  }

  for (const tool of TOOLS) {
    const fields = unique(idFields(z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' })));
    if (!fields.length && tool.name !== 'delete') {
      it(`${tool.name}: names no ids, and works on org B alone`, async () => {
        const result = await dispatch(registry, tool.name, PINNED[tool.name]?.(s.b) ?? tool.example, callerB);
        expect(result.ok, JSON.stringify(result)).toBe(true);
        const calls = LISTS_CALLS[tool.name];
        if (calls && result.ok) {
          const own = await scoped(env.DB, 'org-b').auditLog.list({ limit: 200 });
          expect(calls(result.output)).toEqual(own.map((e) => [e.at, e.action, e.actorId]));
          return;
        }
        // Names and content ids say org-a; server ids (a screen's scr_…) do not, so look for each of org A's ids too.
        const out = JSON.stringify(result);
        expect(out).not.toContain('org-a');
        for (const id of Object.values(s.a).filter((v) => typeof v === 'string')) expect(out, id).not.toContain(id);
      });
    }
    for (const field of fields) {
      it(`${tool.name}: finds nothing of org A in ${field.path.join('.')}`, async () => {
        const name = `${tool.name}.${field.path.join('.')}`;
        const input = REACHED_BY[name]?.(s) ?? oneForeignId(tool, fields, field, s);
        const result = await dispatch(registry, tool.name, input, callerB);
        // Refused for org A's id, not for another field.
        const named = REFUSED_BY_ANOTHER.has(name) ? expect.any(String) : expect.stringContaining(ORG_IDS[field.kind]!(s.a));
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, error: 'not_found', message: named });
      });
    }
  }

  it("finds nothing of org A's in save_group's screens, whichever membership: remove ignores a screen not in the group, as of another org", async () => {
    const theirs = s.a.screen;
    for (const input of [
      { name: 'Theirs', screenIds: [s.b.screen, theirs] },
      { groupId: s.b.group, screenIds: [theirs], membership: 'set' },
      { groupId: s.b.group, screenIds: [theirs], membership: 'add' },
    ])
      expect(await dispatch(registry, 'save_group', input, callerB), JSON.stringify(input)).toMatchObject({
        ok: false,
        error: 'not_found',
        message: expect.stringContaining(theirs),
      });
    const removed = await dispatch(registry, 'save_group', { groupId: s.b.group, screenIds: [theirs], membership: 'remove' }, callerB);
    expect(removed.ok, JSON.stringify(removed)).toBe(true);
    expect(JSON.stringify(removed)).not.toContain(theirs);
  });

  it("finds nothing of org A in a change to org B's spot either: an asset, or a binding's source (#345 PR 4)", async () => {
    for (const input of [
      { spotId: s.b.imageSpot, assetId: s.a.asset },
      { spotId: s.b.templateSpot, bindings: { title: { dataSourceId: s.a.dataSource, path: 't' } } },
    ]) {
      const named = 'assetId' in input ? s.a.asset : s.a.dataSource;
      expect(await dispatch(registry, 'save_spot', input, callerB), JSON.stringify(input)).toMatchObject({
        ok: false,
        error: 'not_found',
        message: expect.stringContaining(named),
      });
    }
  });

  it("leaves org A's data and audit log as they were", async () => {
    expect(await orgAState()).toEqual(before);
  });
});
