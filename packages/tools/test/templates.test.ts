// Template tools: the server's lint on register, immutable versions, status, and base templates
// registered through the platform registry and read by every org.
import { platform, scoped, STORAGE_GRACE_MS } from '@signforge/db';
import { claimFileForSweep, seedOrg, seedOrganization, type SeededOrg, tombstoneFile } from '@signforge/db/testing';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { baseBlobKey, dispatch, orgBlobKey, platformRegistry, registry, templateUploadKey, type Caller, type TemplateChecker } from '../src';
import type { OrgScope, PlatformScope } from '@signforge/db';
import type { TemplateRuntimeReport } from '@signforge/contract';
import { fakeServices } from './services';
import { racing } from './calls';
import { memberOf } from './member';

const encoder = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(s)));

const manifest = (over: Record<string, unknown> = {}) => ({
  id: 'promo',
  version: '1.0.0',
  name: 'Promo',
  fields: { title: { type: 'text', label: 'Title', default: 'Hi' } },
  duration: { defaultMs: 8000, minMs: 4000, maxMs: 60000 },
  orientations: ['landscape'],
  uses: [],
  background: '#000',
  protocol: 1,
  ...over,
});
const html = (css = 'h1{color:red}', script = '"use strict";parent.postMessage({type:"loaded"},"*")') =>
  `<!doctype html><html><head><style>${css}</style></head><body><h1 data-sf="title"></h1><script>${script}</script></body></html>`;
const sources = (main = "import { defineTemplate } from '@signforge/template-sdk';\ndefineTemplate({});\n") =>
  JSON.stringify({ 'index.html': '<h1 data-sf="title"></h1>', 'style.css': 'h1 { color: red; }', 'main.ts': main });

/** A runtime check's report: `problems` decides whether it passed. */
const runtimeReport = (problems: string[] = []): TemplateRuntimeReport => ({
  ok: !problems.length,
  problems,
  runner: { image: 'test-runner', browser: 'Chromium 159' },
  renders: [{ orientation: 'landscape', viewport: { width: 1920, height: 1080 }, readyMs: 80, frames: { count: 60, longestMs: 17 } }],
  cost: { startMs: 0, checkMs: 2800 },
});
/** The checks a fake runtime check was asked for, as `<org>/<template id>`. */
const checked: string[] = [];
const passing: TemplateChecker = async ({ orgId, manifest }) => {
  checked.push(`${orgId}/${manifest.id}`);
  return runtimeReport();
};

let o: SeededOrg;
let owner: Caller;
let system: Caller<PlatformScope>;

/** Upload a bundle and sources under `key`, as `/admin` would, and return their hashes. */
async function upload(key: (sha: string) => string, bundle: string, src: string) {
  const [bundleId, sourcesId] = await Promise.all([sha256(bundle), sha256(src)]);
  await Promise.all([env.BLOBS.put(key(bundleId), bundle), env.BLOBS.put(key(sourcesId), src)]);
  return { bundleId, sourcesId };
}
const orgUpload = (bundle: string, src = sources()) => upload((sha) => orgBlobKey(o.orgId, sha), bundle, src);

const call = async <T = any>(name: string, input: unknown, as: Caller = owner): Promise<T> => {
  const r = await dispatch(registry, name, input, as);
  if (!r.ok) throw new Error(`${name}: ${r.error}: ${r.message}`);
  return r.output as T;
};

beforeAll(async () => {
  o = await seedOrg(env.DB, 'tpl-org');
  owner = memberOf(scoped(env.DB, o.orgId), 'owner', { templateCheck: passing });
  system = {
    org: platform(env.DB),
    role: 'owner',
    scopes: ['content:draft', 'content:publish'],
    actor: { kind: 'system', id: 'sf-push', clientId: 'sf-push' },
    blobs: env.BLOBS,
    services: fakeServices,
  };
});

describe('register_template_version', () => {
  it('registers a draft with its check report, and the same bytes again change nothing', async () => {
    const ids = await orgUpload(html());
    const first = await call('register_template_version', { manifest: manifest(), ...ids });
    expect(first.changed).toBe(true);
    expect(first.version).toMatchObject({ key: `${o.orgId}/promo@1.0.0`, status: 'draft', bundleSha256: ids.bundleId });
    expect(first.version.checkReport).toMatchObject({
      ok: true,
      sourcesSha256: ids.sourcesId,
      checks: expect.arrayContaining([{ check: 'forbidden-css', ok: true, problems: [] }]),
    });
    // A colour literal outside var() is a warning: the version still registers.
    expect(first.version.checkReport.warnings).toEqual(['style.css:1: literal colour red in color; use var(--sf-*) with it as the fallback']);

    const again = await call('register_template_version', { manifest: manifest(), ...ids });
    expect(again).toMatchObject({ changed: false, version: { id: first.version.id } });
    expect(await scoped(env.DB, o.orgId).templates.versions.forTemplate(first.template.id)).toHaveLength(1);
  });

  it('refuses a new version while the storage sweep claims its bundle; one already registered changes nothing (#235)', async () => {
    const at = Date.UTC(2026, 4, 1);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at);
    try {
      const ids = await orgUpload(html('h1{color:blue}'));
      const registered = await call('register_template_version', { manifest: manifest({ id: 'swept' }), ...ids });
      await claimFileForSweep(env.DB, o.orgId, ids.bundleId, at + 60_000);
      const audited = async () => (await scoped(env.DB, o.orgId).auditLog.list({ limit: 100 })).filter((e) => e.action === 'register_template_version').length;
      const before = await audited();
      // Registered already: returned as it is, with nothing written, audit row included (review of #429, round 2, 4).
      expect(await call('register_template_version', { manifest: manifest({ id: 'swept' }), ...ids })).toMatchObject({
        changed: false,
        version: { id: registered.version.id },
      });
      expect(await audited()).toBe(before);
      // A new version of the same bytes is refused while the claim holds.
      expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'swept', version: '1.0.1' }), ...ids }, owner)).toMatchObject({
        ok: false,
        error: 'conflict',
        message: expect.stringContaining('storage clean-up'),
      });
      vi.setSystemTime(at + 60_000);
      expect((await call('register_template_version', { manifest: manifest({ id: 'swept', version: '1.0.1' }), ...ids })).changed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a version whose bundle the sweep deletes while its runtime check runs, and one already deleted (review of #434, 2)', async () => {
    const at = Date.UTC(2026, 4, 1, 9);
    vi.useFakeTimers({ toFake: ['Date'], now: at });
    try {
      const ids = await orgUpload(html('h1{color:green}'));
      const input = { manifest: manifest({ id: 'swept-later' }), ...ids };
      // Deleted between the reads and the commit, across the runtime check: refused, nothing registered.
      const raced = racing(owner, () => tombstoneFile(env.DB, o.orgId, ids.bundleId, at));
      expect(await dispatch(registry, 'register_template_version', input, raced)).toMatchObject({ ok: false, error: 'conflict' });
      expect(await scoped(env.DB, o.orgId).templates.ownByKey('swept-later')).toBeUndefined();
      // Deleted already: refused from its read, saying which.
      expect(await dispatch(registry, 'register_template_version', input, owner)).toMatchObject({
        ok: false,
        error: 'conflict',
        details: { deleted: [ids.bundleId] },
      });
      // Uploaded again (/admin clears the tombstone): registered.
      const org = scoped(env.DB, o.orgId);
      await org.commit(org.storage.stage.restored([ids.bundleId], at + 1, at + 1));
      expect((await call('register_template_version', input)).changed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses an existing version with different bytes', async () => {
    const ids = await orgUpload(html('h1{color:blue}'));
    const r = await dispatch(registry, 'register_template_version', { manifest: manifest(), ...ids }, owner);
    expect(r).toMatchObject({ ok: false, error: 'conflict', message: expect.stringMatching(/bump the version/) });
    // A new version is fine.
    expect((await call('register_template_version', { manifest: manifest({ version: '1.1.0' }), ...ids })).version.key).toBe(`${o.orgId}/promo@1.1.0`);
  });

  it('answers the loser of two registers of one version racing with conflict, naming the version that won (#774)', async () => {
    // Both pass their checks and wait at the runtime check until both are there: neither has committed.
    let arrived = 0;
    let release = () => {};
    const both = new Promise<void>((r) => {
      release = r;
    });
    const gated: TemplateChecker = async () => {
      if (++arrived === 2) release();
      await both;
      return runtimeReport();
    };
    const as = memberOf(scoped(env.DB, o.orgId), 'owner', { templateCheck: gated });
    const files = await Promise.all([orgUpload(html('h1{color:peru}')), orgUpload(html('h1{color:tomato}'))]);
    const results = await Promise.all(files.map((ids) => dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'raced' }), ...ids }, as)));
    const org = scoped(env.DB, o.orgId);
    const template = await org.templates.ownByKey('raced');
    const won = template && (await org.templates.versions.ownVersion(template.id, '1.0.0'));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, error: 'conflict', details: { versionId: won?.id } });
  });

  it('answers the loser of two registers of different first versions of a new template with conflict; its retry adds its version (#774)', async () => {
    // Both find no template and wait at the runtime check until both are there: each stages the template's insert.
    let arrived = 0;
    let release = () => {};
    const both = new Promise<void>((r) => {
      release = r;
    });
    const gated: TemplateChecker = async () => {
      if (++arrived === 2) release();
      await both;
      return runtimeReport();
    };
    const as = memberOf(scoped(env.DB, o.orgId), 'owner', { templateCheck: gated });
    const inputs = await Promise.all(
      ['1.0.0', '1.1.0'].map(async (version) => ({
        manifest: manifest({ id: 'first-raced', version }),
        ...(await orgUpload(html(`h1{color:${version === '1.0.0' ? 'thistle' : 'peachpuff'}}`))),
      })),
    );
    const results = await Promise.all(inputs.map((input) => dispatch(registry, 'register_template_version', input, as)));
    const template = await scoped(env.DB, o.orgId).templates.ownByKey('first-raced');
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, error: 'conflict', details: { templateId: template?.id } });
    // Read again, the template is there: the loser's version joins it.
    const lost = inputs[results.findIndex((r) => !r.ok)]!;
    expect((await call('register_template_version', lost)).template.id).toBe(template?.id);
  });

  it('leaves a batch that failed for another reason a fault, though the template it would insert now exists (#774)', async () => {
    const ids = await orgUpload(html('h1{color:gainsboro}'));
    const org = owner.org as OrgScope;
    const failing: Caller = {
      ...owner,
      org: new Proxy(org, {
        get: (t, k) =>
          k === 'commit'
            ? async () => {
                await call('register_template_version', { manifest: manifest({ id: 'first-failed' }), ...(await orgUpload(html('h1{color:mintcream}'))) });
                throw new Error('D1_ERROR: Network connection lost.');
              }
            : Reflect.get(t, k),
      }),
    };
    await expect(
      dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'first-failed', version: '1.1.0' }), ...ids }, failing),
    ).rejects.toThrow('Network connection lost');
  });

  it('leaves a batch D1 committed, then lost the connection, a fault, though its version now exists (#817)', async () => {
    const ids = await orgUpload(html('h1{color:seashell}'));
    const org = owner.org as OrgScope;
    const lost: Caller = {
      ...owner,
      org: new Proxy(org, {
        get: (t, k) =>
          k === 'commit'
            ? async (writes: Parameters<OrgScope['commit']>[0]) => {
                await org.commit(writes);
                throw new Error('D1_ERROR: Network connection lost.');
              }
            : Reflect.get(t, k),
      }),
    };
    await expect(dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'committed-lost' }), ...ids }, lost)).rejects.toThrow(
      'Network connection lost',
    );
  });

  it('refuses a breaking change without a new major, against the nearest lower version on that major by semver (#451)', async () => {
    const ids = await orgUpload(html());
    const title = { type: 'text', label: 'Title', default: 'Hi' };
    const sub = { type: 'text', label: 'Sub', default: 'There' };
    const register = (version: string, fields: Record<string, unknown>) =>
      dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'semver', version, fields }), ...ids }, owner);
    expect(await register('1.0.0', { title })).toMatchObject({ ok: true });
    // A field with a default is minor.
    expect(await register('1.10.0', { title, sub })).toMatchObject({ ok: true });
    // Registered after 1.10.0, but below it: checked against 1.0.0, which has no sub to drop.
    expect(await register('1.2.0', { title })).toMatchObject({ ok: true });
    // A new field with no default whose start value passes is minor (#451): a move fills it.
    expect(await register('1.10.1', { title, sub, on: { type: 'boolean', label: 'On' } })).toMatchObject({ ok: true });
    const count = { type: 'number', label: 'Count', max: -1 };
    expect(await register('1.11.0', { sub, on: { type: 'boolean', label: 'On' }, count })).toMatchObject({
      ok: false,
      error: 'invalid_input',
      message:
        '1.11.0 would break a Version move within major 1, so it needs a new major version: 1.10.1 → 1.11.0: field "title" was dropped; 1.10.1 → 1.11.0: field "count" is new and a moved spot\'s start value fails: field "count" must be at most -1',
      details: [
        { path: 'version', message: '1.10.1 → 1.11.0: field "title" was dropped' },
        { path: 'version', message: '1.10.1 → 1.11.0: field "count" is new and a moved spot\'s start value fails: field "count" must be at most -1' },
      ],
    });
    // A new major may break anything; the first version on it has nothing to be checked against.
    expect(await register('2.0.0', { sub, count })).toMatchObject({ ok: true });
  });

  it('refuses a version that the nearest higher version on its major would break (#451)', async () => {
    const ids = await orgUpload(html());
    const title = { type: 'text', label: 'Title', default: 'Hi' };
    const register = (version: string, fields: Record<string, unknown>) =>
      dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'semver-above', version, fields }), ...ids }, owner);
    expect(await register('1.5.0', { title })).toMatchObject({ ok: true });
    // A move from 1.2.0 to 1.5.0 would drop x inside major 1.
    expect(await register('1.2.0', { title, x: { type: 'text', label: 'X', default: 'x' } })).toMatchObject({
      ok: false,
      error: 'invalid_input',
      details: [{ path: 'version', message: '1.2.0 → 1.5.0: field "x" was dropped' }],
    });
    expect(await register('1.2.0', { title })).toMatchObject({ ok: true });
  });

  it('rejects a bundle with backdrop-filter, with the reason', async () => {
    const ids = await orgUpload(html('.panel{backdrop-filter: blur(8px)}'));
    const r = await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'glass' }), ...ids }, owner);
    expect(r).toMatchObject({ ok: false, error: 'invalid_input', details: [{ path: 'forbidden-css', message: expect.stringMatching(/backdrop-filter/) }] });
    expect(await scoped(env.DB, o.orgId).templates.ownByKey('glass')).toBeUndefined();
  });

  it('rejects scripts a template frame would not run, as the browser reads them', async () => {
    const markup =
      '<script type="&#109;odule">"use strict";m()</script><svg><script href="x.js"/></svg><script type="text/ecmascript">"use strict";e()</script>';
    const ids = await orgUpload(html().replace('<body>', `<body>${markup}`));
    const r = await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'scripts' }), ...ids }, owner);
    expect(r).toMatchObject({
      ok: false,
      error: 'invalid_input',
      details: [
        { path: 'scripts', message: expect.stringMatching(/type "module" does not run/) },
        { path: 'scripts', message: expect.stringMatching(/external script does not run/) },
        { path: 'scripts', message: expect.stringMatching(/type "text\/ecmascript" does not run/) },
      ],
    });
  });

  it("rejects sources that call fetch, though the bundle's SDK reaches its parent", async () => {
    const ids = await orgUpload(html(), sources("const r = await fetch('/data.json');\n"));
    const r = await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'fetcher' }), ...ids }, owner);
    expect(r).toMatchObject({ ok: false, error: 'invalid_input', details: [{ path: 'source-code', message: expect.stringMatching(/network requests/) }] });
  });

  it('rejects an invalid manifest, a bundle over budget and a network reference', async () => {
    const big = await orgUpload(html(`h1{content:"${'x'.repeat(600_001)}"}`));
    expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'big' }), ...big }, owner)).toMatchObject({
      ok: false,
      details: [{ path: 'size', message: expect.stringMatching(/budget/) }],
    });
    const net = await orgUpload(html('h1{background:url(https://example.com/x.png)}'));
    expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'net' }), ...net }, owner)).toMatchObject({
      ok: false,
      details: [{ path: 'network' }],
    });
    const ok = await orgUpload(html());
    expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'Bad Id', duration: {} }), ...ok }, owner)).toMatchObject({
      ok: false,
      details: [{ path: 'manifest' }, { path: 'manifest' }],
    });
  });

  it('needs the files uploaded first', async () => {
    expect(
      await dispatch(registry, 'register_template_version', { manifest: manifest(), bundleId: 'e'.repeat(64), sourcesId: 'e'.repeat(64) }, owner),
    ).toMatchObject({ ok: false, error: 'not_found' });
  });
});

describe('create_template_upload (M4-12)', () => {
  /** A bundle and sources as the tool claims them, with their bytes. */
  const files = async (bundle: string, src = sources(`defineTemplate({});\n// ${bundle.length}${bundle.slice(30, 60)}\n`)) => {
    const [b, s] = [encoder.encode(bundle), encoder.encode(src)];
    const [bundleId, sourcesId] = await Promise.all([sha256(bundle), sha256(src)]);
    return {
      bytes: { [bundleId]: b, [sourcesId]: s },
      ids: { bundleId, sourcesId },
      input: { bundle: { sha256: bundleId, size: b.byteLength }, sources: { sha256: sourcesId, size: s.byteLength } },
    };
  };
  /** What a client's PUT to each URL stores: `bytes` for the file the URL is for, unless `instead` replaces it. */
  const put = async (uploads: { url: string; sha256: string }[], bytes: Record<string, Uint8Array>, instead: Record<string, Uint8Array> = {}) => {
    for (const u of uploads) await env.BLOBS.put(decodeURIComponent(new URL(u.url).pathname.replace(/^\/blobs\//, '')), instead[u.sha256] ?? bytes[u.sha256]!);
  };

  it("signs a PUT of each file's size and type into the caller's upload area; registering checks and stores them as a draft with its runtime report", async () => {
    const f = await files(html('h1{color:navy}'));
    const { uploads } = await call('create_template_upload', f.input);
    expect(uploads.map((u: { sha256: string }) => u.sha256)).toEqual([f.ids.bundleId, f.ids.sourcesId]);
    for (const [u, type, size] of [
      [uploads[0], 'text/html', f.input.bundle.size],
      [uploads[1], 'application/json', f.input.sources.size],
    ] as const) {
      const url = new URL(u.url);
      expect(url.pathname).toBe(`/blobs/${templateUploadKey(o.orgId, u.sha256)}`);
      expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
      expect(u).toMatchObject({ method: 'PUT', headers: { 'content-type': type } });
      expect(f.bytes[u.sha256]!.byteLength).toBe(size);
    }
    await put(uploads, f.bytes);

    const out = await call('register_template_version', { manifest: manifest({ id: 'pushed' }), ...f.ids });
    expect(out.version).toMatchObject({ status: 'draft', bundleSha256: f.ids.bundleId });
    expect(out.version.checkReport.runtime).toEqual(runtimeReport());
    // Moved to the content-addressed keys; nothing left in the upload area.
    expect(await (await env.BLOBS.get(orgBlobKey(o.orgId, f.ids.bundleId)))?.text()).toBe(html('h1{color:navy}'));
    expect(await env.BLOBS.head(orgBlobKey(o.orgId, f.ids.sourcesId))).not.toBeNull();
    expect((await env.BLOBS.list({ prefix: `up/${o.orgId}/t/` })).objects).toEqual([]);
    // Held now: no URL for either.
    expect((await call('create_template_upload', f.input)).uploads).toEqual([]);
  });

  it('refuses a file whose bytes do not match its hash, deletes it, and registers nothing', async () => {
    const f = await files(html('h1{color:olive}'));
    const { uploads } = await call('create_template_upload', f.input);
    // Same length and type, other bytes: the signature binds those, not the content.
    await put(uploads, f.bytes, { [f.ids.bundleId]: new Uint8Array(f.input.bundle.size).fill(32) });
    expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'tampered' }), ...f.ids }, owner)).toMatchObject({
      ok: false,
      error: 'invalid_input',
      details: [{ path: 'bundleId', message: 'does not match the uploaded file' }],
    });
    expect(await env.BLOBS.head(templateUploadKey(o.orgId, f.ids.bundleId))).toBeNull();
    expect(await env.BLOBS.head(orgBlobKey(o.orgId, f.ids.bundleId))).toBeNull();
    expect(await scoped(env.DB, o.orgId).templates.ownByKey('tampered')).toBeUndefined();
  });

  it('refuses sources whose bytes do not match their hash, as for the bundle', async () => {
    const f = await files(html('h1{color:sienna}'));
    const { uploads } = await call('create_template_upload', f.input);
    await put(uploads, f.bytes, { [f.ids.sourcesId]: new Uint8Array(f.input.sources.size).fill(32) });
    expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'tampered-src' }), ...f.ids }, owner)).toMatchObject({
      ok: false,
      error: 'invalid_input',
      details: [{ path: 'sourcesId', message: 'does not match the uploaded file' }],
    });
    expect(await env.BLOBS.head(templateUploadKey(o.orgId, f.ids.sourcesId))).toBeNull();
    expect(await env.BLOBS.head(orgBlobKey(o.orgId, f.ids.sourcesId))).toBeNull();
    expect(await scoped(env.DB, o.orgId).templates.ownByKey('tampered-src')).toBeUndefined();
  });

  it("never stores an upload that fails the lint or the runtime check in the org's storage", async () => {
    const failing: TemplateChecker = async () => runtimeReport(['did not report ready within 2000 ms']);
    for (const [id, bundle, as, error] of [
      ['glass-pushed', html('.panel{backdrop-filter: blur(3px)}'), owner, 'forbidden-css'],
      ['leaky-pushed', html('h1{color:plum}'), { ...owner, services: { ...owner.services, templateCheck: failing } }, 'runtime'],
    ] as const) {
      const f = await files(bundle);
      await put((await call('create_template_upload', f.input)).uploads, f.bytes);
      expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id }), ...f.ids }, as)).toMatchObject({
        ok: false,
        error: 'invalid_input',
        details: [{ path: error }],
      });
      for (const sha of [f.ids.bundleId, f.ids.sourcesId]) expect(await env.BLOBS.head(orgBlobKey(o.orgId, sha)), id).toBeNull();
      expect(await scoped(env.DB, o.orgId).templates.ownByKey(id)).toBeUndefined();
    }
  });

  it('refuses and deletes an uploaded file over the budget without reading it', async () => {
    const f = await files(html('h1{color:tan}'));
    await env.BLOBS.put(templateUploadKey(o.orgId, f.ids.bundleId), new Uint8Array(600_001));
    expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'oversized' }), ...f.ids }, owner)).toMatchObject({
      ok: false,
      error: 'invalid_input',
      details: [{ path: 'bundleId', message: 'is over the template budget' }],
    });
    expect(await env.BLOBS.head(templateUploadKey(o.orgId, f.ids.bundleId))).toBeNull();
  });

  it('refuses to sign while the storage sweep claims a file, and signs once the claim ends (#235)', async () => {
    const at = Date.UTC(2026, 4, 2);
    vi.useFakeTimers({ toFake: ['Date'], now: at });
    try {
      const f = await files(html('h1{color:linen}'));
      await claimFileForSweep(env.DB, o.orgId, f.ids.bundleId, at + 60_000);
      expect(await dispatch(registry, 'create_template_upload', f.input, owner)).toMatchObject({
        ok: false,
        error: 'conflict',
        message: expect.stringContaining('storage clean-up'),
      });
      vi.setSystemTime(at + 60_000);
      expect((await call('create_template_upload', f.input)).uploads).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a file over the 600 kB budget before signing anything', async () => {
    const f = await files(html('h1{color:maroon}'));
    expect(await dispatch(registry, 'create_template_upload', { ...f.input, bundle: { ...f.input.bundle, size: 600_001 } }, owner)).toMatchObject({
      ok: false,
      error: 'invalid_input',
      details: [{ path: 'bundle.size', message: 'a template file may be at most 600 kB' }],
    });
  });

  it('uploads again a file the storage sweep deleted, and registering it clears the tombstone (#235)', async () => {
    const f = await files(html('h1{color:indigo}'));
    await env.BLOBS.put(orgBlobKey(o.orgId, f.ids.bundleId), f.bytes[f.ids.bundleId]!);
    await tombstoneFile(env.DB, o.orgId, f.ids.bundleId, Date.now() - 1000);
    const { uploads } = await call('create_template_upload', f.input);
    expect(uploads.map((u: { sha256: string }) => u.sha256)).toEqual([f.ids.bundleId, f.ids.sourcesId]);
    await put(uploads, f.bytes);
    expect((await call('register_template_version', { manifest: manifest({ id: 'swept-pushed' }), ...f.ids })).changed).toBe(true);
    expect(await scoped(env.DB, o.orgId).storage.deleted([f.ids.bundleId], Date.now())).toEqual([]);
  });

  it('leaves the storage sweep the files it stored for a version whose batch failed, and keeps them once one names them (#766)', async () => {
    const at = Date.UTC(2026, 4, 3);
    vi.useFakeTimers({ toFake: ['Date'], now: at });
    try {
      // An org with nothing published: the sweep takes no file while a published manifest's files are unknown.
      const orgId = 'tpl-failed-batch';
      await seedOrganization(env.DB, orgId);
      const org = scoped(env.DB, orgId);
      const as = memberOf(org, 'owner', { templateCheck: passing });
      const [lost, retried] = await Promise.all([files(html('h1{color:salmon}')), files(html('h1{color:orchid}'))]);
      for (const [f, id] of [
        [lost, 'lost'],
        [retried, 'retried'],
      ] as const) {
        await put((await call('create_template_upload', f.input, as)).uploads, f.bytes);
        // Another register of the same version, with other files, commits between the move into the org's storage and
        // this batch: the batch fails, and nothing names the files it moved.
        const other = await upload((sha) => orgBlobKey(orgId, sha), html(`h2{color:${id === 'lost' ? 'red' : 'blue'}}`), sources());
        const raced = racing(as, () => call('register_template_version', { manifest: manifest({ id }), ...other }, as));
        expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id }), ...f.ids }, raced)).toMatchObject({
          ok: false,
          error: 'conflict',
        });
        expect(await env.BLOBS.head(orgBlobKey(orgId, f.ids.bundleId))).not.toBeNull();
      }
      // A retry finds the stored copies, and the version it registers names them.
      expect((await call('register_template_version', { manifest: manifest({ id: 'retried', version: '1.0.1' }), ...retried.ids }, as)).changed).toBe(true);

      const later = at + STORAGE_GRACE_MS + 1;
      expect(await org.storage.lease('sweep', later)).toBe(true);
      expect((await org.storage.claim('sweep', later, 100)).files.sort()).toEqual([lost.ids.bundleId, lost.ids.sourcesId].sort());
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the tombstone of a file it stored that the sweep deleted before its failed batch was cleaned up (#774)', async () => {
    const at = Date.UTC(2026, 4, 4);
    vi.useFakeTimers({ toFake: ['Date'], now: at });
    try {
      const f = await files(html('h1{color:wheat}'));
      await put((await call('create_template_upload', f.input)).uploads, f.bytes);
      // After the call stored the bundle, the sweep deletes it, which refuses the batch; the clean-up runs later still.
      const raced = racing(owner, async () => {
        await tombstoneFile(env.DB, o.orgId, f.ids.bundleId, at + 1000);
        vi.setSystemTime(at + 2000);
      });
      expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'swept-stored' }), ...f.ids }, raced)).toMatchObject({
        ok: false,
        error: 'conflict',
      });
      // The file is gone: a push that checked it before the delete is still refused at its commit.
      expect(await scoped(env.DB, o.orgId).storage.deleted([f.ids.bundleId], Date.now())).toEqual([f.ids.bundleId]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('records each grant of upload URLs in the audit log, and a retry with its key gets the first response without a second row', async () => {
    const f = await files(html('h1{color:teal}'));
    const audited = async () => (await owner.org.auditLog.list({ limit: 1000 })).filter((r) => r.action === 'create_template_upload');
    const before = (await audited()).length;
    const keyed = { ...f.input, idempotencyKey: 'tpl-upload-teal' };
    const first = await call('create_template_upload', keyed);
    expect(first.uploads).toHaveLength(2);
    expect(await audited()).toHaveLength(before + 1);
    // Held now, so a fresh call would sign only the sources: the retry gets the first response, both URLs.
    await env.BLOBS.put(orgBlobKey(o.orgId, f.ids.bundleId), f.bytes[f.ids.bundleId]!);
    expect(await call('create_template_upload', keyed)).toEqual(first);
    expect(await audited()).toHaveLength(before + 1);
    expect((await call('create_template_upload', f.input)).uploads.map((u: { sha256: string }) => u.sha256)).toEqual([f.ids.sourcesId]);
  });

  it('refuses a key reused with other files as a conflict', async () => {
    const [a, b] = await Promise.all([files(html('h1{color:coral}')), files(html('h1{color:khaki}'))]);
    await call('create_template_upload', { ...a.input, idempotencyKey: 'tpl-upload-reused' });
    expect(await dispatch(registry, 'create_template_upload', { ...b.input, idempotencyKey: 'tpl-upload-reused' }, owner)).toMatchObject({
      ok: false,
      error: 'conflict',
      details: { idempotencyKey: true },
    });
  });

  it('is for editors', async () => {
    const f = await files(html());
    expect(await dispatch(registry, 'create_template_upload', f.input, memberOf(scoped(env.DB, o.orgId), 'viewer'))).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
  });
});

describe('the runtime check', () => {
  it('runs on a new org version, and its report is stored with the version', async () => {
    const ids = await orgUpload(html('h1{color:teal}'));
    const out = await call('register_template_version', { manifest: manifest({ id: 'rendered' }), ...ids });
    expect(checked).toContain(`${o.orgId}/rendered`);
    expect(out.version.checkReport.runtime).toEqual(runtimeReport());
  });

  it("runs in the caller's org, from its scope, whatever the input names", async () => {
    const other = await seedOrg(env.DB, 'tpl-other');
    const as: Caller = { ...owner, org: scoped(env.DB, other.orgId) };
    const ids = await upload((sha) => orgBlobKey(other.orgId, sha), html('h1{color:lime}'), sources());
    await call('register_template_version', { manifest: manifest({ id: 'scoped' }), ...ids, orgId: o.orgId }, as);
    expect(checked).toContain(`${other.orgId}/scoped`);
    expect(checked).not.toContain(`${o.orgId}/scoped`);
  });

  it('refuses a version that fails it, with each problem, and stores nothing', async () => {
    const ids = await orgUpload(html('h1{color:olive}'));
    const failing: TemplateChecker = async () => runtimeReport(['requested https://example.com/x (blocked)', 'did not report ready within 2000 ms']);
    const r = await dispatch(
      registry,
      'register_template_version',
      { manifest: manifest({ id: 'leaky' }), ...ids },
      { ...owner, services: { ...owner.services, templateCheck: failing } },
    );
    expect(r).toMatchObject({
      ok: false,
      error: 'invalid_input',
      message: 'the template failed its runtime check: requested https://example.com/x (blocked); did not report ready within 2000 ms',
      details: [
        { path: 'runtime', message: 'requested https://example.com/x (blocked)' },
        { path: 'runtime', message: 'did not report ready within 2000 ms' },
      ],
    });
    expect(await scoped(env.DB, o.orgId).templates.ownByKey('leaky')).toBeUndefined();
  });

  it("counts against the org's rate limit, and over it is refused before the check runs", async () => {
    const ids = await orgUpload(html('h1{color:coral}'));
    const buckets: string[] = [];
    const over: Caller = {
      ...owner,
      services: {
        ...owner.services,
        rateLimit: async (bucket) => {
          buckets.push(bucket);
          return false;
        },
      },
    };
    const before = checked.length;
    expect(await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'busy' }), ...ids }, over)).toMatchObject({
      ok: false,
      error: 'rate_limited',
      message: 'too many template checks for this org; wait a minute and try again',
      details: { retryAfterSeconds: 60 },
    });
    expect(buckets).toEqual(['template_check']);
    expect(checked.length).toBe(before);
  });

  it('does not run again for a version already registered', async () => {
    const ids = await orgUpload(html('h1{color:navy}'));
    await call('register_template_version', { manifest: manifest({ id: 'once' }), ...ids });
    const before = checked.length;
    expect((await call('register_template_version', { manifest: manifest({ id: 'once' }), ...ids })).changed).toBe(false);
    expect(checked.length).toBe(before);
  });

  it('is required for an org template: without one, registering is refused rather than skip it', async () => {
    const ids = await orgUpload(html('h1{color:maroon}'));
    const { templateCheck: _, ...unchecked } = owner.services;
    expect(
      await dispatch(registry, 'register_template_version', { manifest: manifest({ id: 'unchecked' }), ...ids }, { ...owner, services: unchecked }),
    ).toEqual({ ok: false, error: 'forbidden', message: 'register_template_version needs the runtime check, and this caller has none' });
  });

  it('does not run on base templates, which CI checks', async () => {
    const ids = await upload(baseBlobKey, html('h1{color:gold}'), sources());
    const never: TemplateChecker = () => Promise.reject(new Error('the runtime check ran on a base template'));
    const reg = await dispatch(
      platformRegistry,
      'register_template_version',
      { manifest: manifest({ id: 'base-unchecked' }), ...ids },
      { ...system, services: { ...system.services, templateCheck: never } },
    );
    expect(reg).toMatchObject({ ok: true });
    expect((reg as { output: { version: { checkReport: object } } }).output.version.checkReport).not.toHaveProperty('runtime');
  });
});

describe('base templates', () => {
  let baseVersion: string;

  it('are registered and approved through the platform registry, audited outside any org', async () => {
    const ids = await upload(baseBlobKey, html(), sources());
    const reg = await dispatch(platformRegistry, 'register_template_version', { manifest: manifest({ id: 'base-promo' }), ...ids }, system);
    expect(reg).toMatchObject({ ok: true, output: { changed: true, version: { key: 'base/base-promo@1.0.0', status: 'draft' } } });
    baseVersion = (reg as { output: { version: { id: string } } }).output.version.id;
    expect(await dispatch(platformRegistry, 'set_template_version_status', { templateVersionId: baseVersion, status: 'approved' }, system)).toMatchObject({
      ok: true,
      output: { changed: true, version: { status: 'approved' } },
    });

    const audit = await platform(env.DB).auditLog.list({ limit: 2 });
    expect(audit.map((a) => a.action)).toEqual(['set_template_version_status', 'register_template_version']);
    expect(audit[0]).toMatchObject({ actorKind: 'system', actorId: 'sf-push', clientId: 'sf-push', targetKind: 'template_version', targetId: baseVersion });
  });

  it("does not look in an org's prefix for a base template's files", async () => {
    const ids = await orgUpload(html('h1{color:green}'));
    expect(await dispatch(platformRegistry, 'register_template_version', { manifest: manifest({ id: 'stray' }), ...ids }, system)).toMatchObject({
      ok: false,
      error: 'not_found',
    });
  });

  it('are listed for every org, which can read but not change them', async () => {
    const { templates } = await call('list_templates', { status: 'approved' });
    expect(templates[0]).toMatchObject({ owner: 'base', key: 'base-promo', versions: [{ id: baseVersion, status: 'approved', manifest: { name: 'Promo' } }] });
    expect(templates.every((t: { versions: { status: string }[] }) => t.versions.every((v) => v.status === 'approved'))).toBe(true);
    const got = await call('get_template', { templateId: templates[0].id });
    expect(got.template.versions[0].checkReport).toMatchObject({ ok: true });

    expect(await dispatch(registry, 'set_template_version_status', { templateVersionId: baseVersion, status: 'retired' }, owner)).toMatchObject({
      ok: false,
      error: 'not_found',
    });
    // Registering the same id and version in the org makes the org's own template, not a change to the base one.
    const ids = await orgUpload(html('h1{color:purple}'));
    expect((await call('register_template_version', { manifest: manifest({ id: 'base-promo' }), ...ids })).version.key).toBe(`${o.orgId}/base-promo@1.0.0`);
  });
});

describe('set_template_version_status', () => {
  it("approves and retires the org's own versions, owners only", async () => {
    const { templates } = await call('list_templates', { status: 'draft' });
    const draft = templates.find((t: { key: string }) => t.key === 'promo').versions[0].id;
    const editor = { ...owner, role: 'editor' as const };
    expect(await dispatch(registry, 'set_template_version_status', { templateVersionId: draft, status: 'approved' }, editor)).toMatchObject({
      ok: false,
      error: 'forbidden',
    });
    expect((await call('set_template_version_status', { templateVersionId: draft, status: 'approved' })).changed).toBe(true);
    expect((await call('set_template_version_status', { templateVersionId: draft, status: 'approved' })).changed).toBe(false);
    expect((await call('set_template_version_status', { templateVersionId: draft, status: 'retired' })).version.status).toBe('retired');
  });
});

describe('list_templates', () => {
  it('pages through names in any script', async () => {
    const intl = await seedOrg(env.DB, 'tpl-intl');
    const as: Caller = { ...owner, org: scoped(env.DB, intl.orgId) };
    const ids = await upload((sha) => orgBlobKey(intl.orgId, sha), html(), sources());
    const names = ['Zürich', '東京', 'القاهرة', '😀 Promo'];
    for (const [i, name] of names.entries()) await call('register_template_version', { manifest: manifest({ id: `intl-${i}`, name }), ...ids }, as);

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const out = await call<{ templates: { owner: string; name: string }[]; next: string | null }>('list_templates', { limit: 1, cursor }, as);
      seen.push(...out.templates.filter((t) => t.owner !== 'base').map((t) => t.name));
      cursor = out.next ?? undefined;
    } while (cursor);
    // The seeded org has its own template too.
    expect(seen.filter((n) => names.includes(n)).sort()).toEqual([...names].sort());
    expect(new Set(seen).size).toBe(seen.length);
  });
});
