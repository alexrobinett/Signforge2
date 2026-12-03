/**
 * Templates: read the catalogue, register a built version, submit source for the server to build, approve or retire one.
 *
 * The registering and status tools are shared: dispatched with an org's scope they write the
 * org's own templates, dispatched by `/admin` with `platform(db)` (the platform registry) they
 * write base templates. Reads go through an org's scope and see its own templates and base ones.
 *
 * Registering repeats `sf build`'s checks on what was uploaded (`checkTemplateBundle` in the
 * contract): the manifest, forbidden CSS, the size budget and network references on the bundle,
 * the forbidden-code list on the author's sources. These are a lint. The template sandbox and its
 * no-network policy are the guarantee; the bundle carries the SDK, which itself calls
 * `parent.postMessage`, so the code list cannot run on it.
 *
 * An org's new version is then rendered by the runtime check (`apps/template-check`, through
 * `templateCheck`), which sees what the lint cannot: a request, a navigation, an error, no ready.
 * Base templates skip it here; CI checks every one, so a failure there fails a build, not a seed.
 *
 * Submitted source (M4-14) is built in the org's check container by the API's build queue (`templateBuilds`), which
 * then runs `register_template_version` as the submitter, so a submission meets exactly the checks an upload does.
 */
import {
  canonicalJson,
  checkTemplateBundle,
  parseTemplateManifest,
  TEMPLATE_BUDGET,
  templateKey,
  type TemplateCheckReport,
  type TemplateManifest,
  type TemplateRuntimeReport,
} from '@signforge/contract';
import { breakingChanges, compareVersions, majorOf } from '@signforge/compiler/versions';
import type { Template, TemplateSubmission, TemplateVersion } from '@signforge/db';
import { z } from 'zod';
import { page, type SortKey } from './paging';
import { baseBlobKey, orgBlobKey, templateUploadKey } from './r2';
import { clearOfSweep, UPLOAD_URL_SECONDS } from './assets';
import { defineSharedTool, defineTool, notFound, ToolError, type DataScope } from './tool';
import { outputs, type TemplateSubmissionView, type TemplateVersionView, type TemplateView } from './outputs';
import { inputs } from './inputs';

export type StoredCheckReport = TemplateCheckReport & { checkedAt: number; sourcesSha256: string };

const versionView = (v: TemplateVersion): TemplateVersionView => {
  const manifest = JSON.parse(v.manifestJson) as TemplateManifest;
  return {
    id: v.id,
    templateId: v.templateId,
    key: templateKey(manifest, v.orgId ?? 'base'),
    version: v.version,
    status: v.status,
    manifest,
    bundleSha256: v.bundleSha256,
    checkReport: v.checkReportJson ? (JSON.parse(v.checkReportJson) as StoredCheckReport) : null,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
};

const templateView = (t: Template, versions: TemplateVersion[]): TemplateView => ({
  id: t.id,
  owner: t.orgId === null ? 'base' : 'org',
  key: t.key,
  name: t.name,
  versions: versions.map(versionView),
});

/** Where a scope's uploads live in R2: base templates under `sys/b/`, an org's under its prefix. */
const blobKey = (scope: DataScope, sha256: string) => (scope.orgId === null ? baseBlobKey(sha256) : orgBlobKey(scope.orgId, sha256));

/** Base templates first, then by name as people read it, then by id. */
const byOwnerThenName = (a: SortKey, b: SortKey) =>
  Number(a[0]) - Number(b[0]) || String(a[1]).localeCompare(String(b[1])) || (a[2] === b[2] ? 0 : String(a[2]) < String(b[2]) ? -1 : 1);

const listTemplates = defineTool({
  name: 'list_templates',
  description:
    "List the templates this org can use for spots: the platform's base templates and the org's own. Each has its versions, oldest first, with the version's manifest (name, fields, duration range, orientations), status (draft, approved or retired) and the server's check report. Only approved versions should be offered for new spots. Pass status to list only versions with that status; templates with none are left out. Base templates come first, then by name, a page at a time. Returns { templates: Template[], next }; pass next as cursor for the following page.",
  scope: 'content:read',
  minRole: 'viewer',
  mutates: false,
  input: inputs.list_templates,
  output: outputs.list_templates,
  example: {},
  handler: async ({ org, input }) => {
    const templates = await org.templates.list();
    const out: TemplateView[] = [];
    for (const t of templates) {
      const versions = (await org.templates.versions.forTemplate(t.id)).filter((v) => !input.status || v.status === input.status);
      if (input.status && !versions.length) continue;
      out.push(templateView(t, versions));
    }
    const { rows, next } = page(out, (t) => [t.owner === 'base' ? 0 : 1, t.name, t.id], input, byOwnerThenName);
    return { templates: rows, next };
  },
});

const getTemplate = defineTool({
  name: 'get_template',
  description:
    "Get one template this org can use (its own or a base one) with every version: manifest, status and the server's check report. Returns { template }.",
  scope: 'content:read',
  minRole: 'viewer',
  mutates: false,
  input: inputs.get_template,
  output: outputs.get_template,
  example: { templateId: 'tpl_example' },
  handler: async ({ org, input }) => {
    const t = await org.templates.get(input.templateId);
    if (!t) throw notFound('template', input.templateId);
    return { template: templateView(t, await org.templates.versions.forTemplate(t.id)) };
  },
});

/** The type each file is PUT and stored as. */
const FILE_TYPES = { bundle: 'text/html', sources: 'application/json' } as const;

const createTemplateUpload = defineTool({
  name: 'create_template_upload',
  description:
    "Upload a built template's bundle and sources, by SHA-256 and size: PUT each, then call register_template_version. describe(template) has the rules. Returns { uploads }.",
  scope: 'content:draft',
  minRole: 'editor',
  mutates: true,
  idempotent: true,
  needs: ['uploads'],
  input: inputs.create_template_upload,
  output: outputs.create_template_upload,
  example: { bundle: { sha256: '0'.repeat(64), size: 412_000 }, sources: { sha256: '1'.repeat(64), size: 9_000 } },
  handler: async ({ org, blobs, input, write, services: { uploads } }) => {
    const files = [
      { ...input.bundle, type: FILE_TYPES.bundle },
      { ...input.sources, type: FILE_TYPES.sources },
    ];
    // Said now, not after the PUTs at register_template_version, which checks again. The guard it stages is a write, so
    // each grant is audited and its idempotency key recorded, with no `alwaysAudited` (#766).
    await clearOfSweep(
      org,
      write,
      files.map((f) => f.sha256),
    );
    // A copy the sweep deleted is uploaded again; register_template_version refuses one it deletes from here on.
    const deleted = await org.storage.deleted(
      files.map((f) => f.sha256),
      Date.now(),
    );
    const targets = [];
    for (const f of files) {
      if (!deleted.includes(f.sha256) && (await blobs.head(orgBlobKey(org.orgId, f.sha256)))) continue;
      // Outside the content-addressed key: the PUT binds the size and type, not the bytes, which register checks.
      const signed = await uploads.presignPut(templateUploadKey(org.orgId, f.sha256), {
        contentType: f.type,
        contentLength: f.size,
        expiresInSeconds: UPLOAD_URL_SECONDS,
      });
      targets.push({ sha256: f.sha256, method: 'PUT' as const, url: signed.url, headers: { 'content-type': f.type }, expiresAt: signed.expiresAt });
    }
    return { uploads: targets };
  },
});

/**
 * A file a version names, as text: PUT through `create_template_upload` (`bytes` set), its hash checked here since the
 * PUT does not bind the bytes, else stored already. Null when neither. One that does not match is deleted and refused.
 */
async function readTemplateFile(scope: DataScope, blobs: R2Bucket, sha256: string, path: 'bundleId' | 'sourcesId') {
  const upload = scope.orgId === null ? null : await blobs.get(templateUploadKey(scope.orgId, sha256));
  if (upload) {
    // The PUT binds the size the call claimed, at most the budget; read no more than that into memory.
    if (upload.size > TEMPLATE_BUDGET.maxBundleBytes) {
      await upload.body.cancel();
      await blobs.delete(upload.key);
      throw new ToolError(
        'invalid_input',
        `the uploaded file is ${upload.size} bytes, over the ${TEMPLATE_BUDGET.maxBundleBytes} a template file may be; it was deleted`,
        [{ path, message: 'is over the template budget' }],
      );
    }
    const bytes = await upload.arrayBuffer();
    const actual = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (actual !== sha256) {
      await blobs.delete(upload.key);
      throw new ToolError('invalid_input', `the uploaded file's SHA-256 is ${actual}, not ${path} ${sha256}; it was deleted: upload it again`, [
        { path, message: 'does not match the uploaded file' },
      ]);
    }
    return { text: new TextDecoder().decode(bytes), bytes };
  }
  const stored = await blobs.get(blobKey(scope, sha256));
  return stored && { text: await stored.text(), bytes: null };
}

/** Sources as uploaded: a JSON object of file name to text. */
const sourcesSchema = z.record(z.string(), z.string());

/** D1's error for a template insert that lost to another of the same key: an org's (`templates_org_key_uq`) or a base one's. */
const TEMPLATE_KEY_TAKEN = /UNIQUE constraint failed: templates\.(org_id, templates\.)?key\b/;

const registerTemplateVersion = defineSharedTool({
  name: 'register_template_version',
  description:
    "Register a built template version from its uploaded bundle and sources. The server lints it and renders an org's version in the sandbox; one that fails is refused with each problem, nothing stored. describe(template) has the checks and version rules. A new version is a draft. Returns { template, version, changed }.",
  scope: 'content:draft',
  minRole: 'editor',
  mutates: true,
  // Only an org's new version uses them; /admin passes them for base templates too.
  needs: ['templateCheck', 'rateLimit'],
  input: inputs.register_template_version,
  output: outputs.register_template_version,
  example: {
    manifest: {
      id: 'promo',
      version: '1.0.0',
      name: 'Promo',
      fields: { title: { type: 'text', label: 'Title', default: 'Hello' } },
      duration: { defaultMs: 8000, minMs: 4000, maxMs: 60000 },
      orientations: ['landscape'],
      uses: [],
      background: '#000',
      protocol: 1,
    },
    bundleId: '0'.repeat(64),
    sourcesId: '1'.repeat(64),
  },
  target: (_input, output) => (output ? { kind: 'template_version', id: output.version.id } : undefined),
  handler: async ({ org, blobs, input, write, onDiscard, services: { templateCheck, rateLimit } }) => {
    // Before any file is read: what the sweep deletes from here on refuses storing an upload (review of #434).
    const since = Date.now();
    const [bundle, sourcesFile] = await Promise.all([
      readTemplateFile(org, blobs, input.bundleId, 'bundleId'),
      readTemplateFile(org, blobs, input.sourcesId, 'sourcesId'),
    ]);
    if (!bundle) throw new ToolError('not_found', `bundle ${input.bundleId} has not been uploaded`);
    if (!sourcesFile) throw new ToolError('not_found', `sources ${input.sourcesId} have not been uploaded`);
    const html = bundle.text;
    let sources: Record<string, string>;
    try {
      sources = sourcesSchema.parse(JSON.parse(sourcesFile.text));
    } catch (e) {
      // biome-ignore lint/style/useErrorCause: the cause is passed, in the options argument; the rule reads only the second argument.
      throw new ToolError(
        'invalid_input',
        'the sources are not a JSON object of file name to text',
        [{ path: 'sourcesId', message: 'not a JSON object of file name to text' }],
        false,
        { cause: e },
      );
    }

    const report = checkTemplateBundle({ manifest: input.manifest, html, sources });
    // The parse fails only when the report's manifest check does, so the problems below are never empty.
    const parsed = parseTemplateManifest(input.manifest);
    if (!report.ok || !parsed.ok) {
      const problems = report.checks.flatMap((c) => c.problems.map((message) => ({ path: c.check, message })));
      throw new ToolError('invalid_input', `the template failed its checks: ${problems.map((p) => p.message).join('; ')}`, problems);
    }
    const manifest = parsed.value;
    const manifestJson = JSON.stringify(manifest);

    const existing = await org.templates.ownByKey(manifest.id);
    if (existing) {
      const prior = await org.templates.versions.ownVersion(existing.id, manifest.version);
      if (prior) {
        const same = prior.bundleSha256 === input.bundleId && canonicalJson(JSON.parse(prior.manifestJson)) === canonicalJson(manifest);
        if (!same) {
          throw new ToolError(
            'conflict',
            `${templateKey(manifest, org.orgId ?? 'base')} is already registered with a different bundle or manifest; versions never change, so bump the version`,
            {
              versionId: prior.id,
              bundleSha256: prior.bundleSha256,
            },
          );
        }
        return { template: templateView(existing, [prior]), version: versionView(prior), changed: false };
      }
      // Semver (#451): a Version move within one major fits, either way, so the new version may break no draft made on
      // the nearest lower version on its major, and the nearest higher one may break none made on it.
      const major = (await org.templates.versions.forTemplate(existing.id))
        .filter((v) => majorOf(v.version) === majorOf(manifest.version))
        .sort((a, b) => compareVersions(a.version, b.version));
      const below = major.findLast((v) => compareVersions(v.version, manifest.version) < 0);
      const above = major.find((v) => compareVersions(v.version, manifest.version) > 0);
      const breaks = [
        ...(below ? breakingChanges(JSON.parse(below.manifestJson), manifest).map((b) => `${below.version} → ${manifest.version}: ${b}`) : []),
        ...(above ? breakingChanges(manifest, JSON.parse(above.manifestJson)).map((b) => `${manifest.version} → ${above.version}: ${b}`) : []),
      ];
      if (breaks.length)
        throw new ToolError(
          'invalid_input',
          `${manifest.version} would break a Version move within major ${majorOf(manifest.version)}, so it needs a new major version: ${breaks.join('; ')}`,
          breaks.map((message) => ({ path: 'version', message })),
        );
    }
    // An org's bundle and sources are content-addressed in its own prefix, as uploads are: not while a sweep deletes them.
    // After the version already registered returns, which writes nothing (review of #429, round 2).
    // Uploads are stored once the version passes its checks; the files held already must still be there.
    const uploaded = [
      bundle.bytes && { sha256: input.bundleId, bytes: bundle.bytes, type: FILE_TYPES.bundle },
      sourcesFile.bytes && { sha256: input.sourcesId, bytes: sourcesFile.bytes, type: FILE_TYPES.sources },
    ].filter((f) => f !== null);
    const held = [input.bundleId, input.sourcesId].filter((sha) => !uploaded.some((f) => f.sha256 === sha));
    if ('storage' in org) {
      await clearOfSweep(org, write, [input.bundleId, input.sourcesId]);
      // Read above, and held across the runtime check below, which takes seconds: refused if the sweep has deleted
      // either, from here or at the commit (review of #434, 2).
      const now = Date.now();
      const deleted = await org.storage.deleted(held, now);
      if (deleted.length) throw new ToolError('conflict', 'the storage clean-up deleted files this version names: upload them again', { deleted });
      write({ row: undefined, writes: org.storage.stage.notDeleted(held, now) });
    }

    let runtime: TemplateRuntimeReport | undefined;
    if (org.orgId !== null) {
      // An org's checks share its one container: a push loop is slowed here, before it reaches it.
      if (!(await rateLimit('template_check'))) {
        throw new ToolError('rate_limited', 'too many template checks for this org; wait a minute and try again', { retryAfterSeconds: 60 });
      }
      runtime = await templateCheck({ orgId: org.orgId, manifest, html });
      if (!runtime.ok) {
        throw new ToolError(
          'invalid_input',
          `the template failed its runtime check: ${runtime.problems.join('; ')}`,
          runtime.problems.map((message) => ({ path: 'runtime', message })),
        );
      }
    }

    if (uploaded.length && 'storage' in org) {
      const stored: string[] = [];
      // A batch that fails leaves what this call stored to the sweep, which deletes it once nothing names it. Not deleted
      // here: a concurrent register of the same bytes may have found it stored and named it in a batch that committed.
      // Queued as of `since`: a tombstone from since then stays, for the sweep may have deleted what this call stored (#774).
      onDiscard(() => org.commit(org.storage.stage.queue(stored, since).writes));
      for (const f of uploaded) {
        // R2 checks the hash again as it writes, so the content-addressed key never holds other bytes.
        if (!(await blobs.head(orgBlobKey(org.orgId, f.sha256)))) {
          await blobs.put(orgBlobKey(org.orgId, f.sha256), f.bytes, { httpMetadata: { contentType: f.type }, sha256: f.sha256 });
          stored.push(f.sha256);
        }
      }
      await blobs.delete(uploaded.map((f) => templateUploadKey(org.orgId, f.sha256)));
      // Stored again since `since`: a tombstone from before goes (review of #434, 3).
      write({
        row: undefined,
        writes: org.storage.stage.restored(
          uploaded.map((f) => f.sha256),
          Date.now(),
          since,
        ),
      });
    }

    // A new template and its first version are written together.
    const template = existing
      ? write(org.templates.stage.update(existing, { name: manifest.name }))
      : write(org.templates.stage.insert({ key: manifest.id, name: manifest.name }));
    const stored: StoredCheckReport = { ...report, ...(runtime ? { runtime } : {}), checkedAt: Date.now(), sourcesSha256: input.sourcesId };
    const version = write(
      org.templates.versions.stage.insert({
        templateId: template.id,
        version: manifest.version,
        manifestJson,
        bundleSha256: input.bundleId,
        status: 'draft',
        checkReportJson: JSON.stringify(stored),
      }),
    );
    return { template: templateView(template, [version]), version: versionView(version), changed: true };
  },
  // Another register committed first: of the same version, whose template or version insert failed this batch, or of
  // another first version of a template this call found missing, whose template insert did (#774).
  refuseFailedCommit: async ({ org, input, err }) => {
    // Parsed by the handler, or there would be no batch.
    const parsed = parseTemplateManifest(input.manifest);
    if (!parsed.ok) return undefined;
    const manifest = parsed.value;
    const existing = await org.templates.ownByKey(manifest.id);
    if (!existing) return undefined;
    const prior = await org.templates.versions.ownVersion(existing.id, manifest.version);
    if (prior) {
      return new ToolError('conflict', `${templateKey(manifest, org.orgId ?? 'base')} was registered by another call meanwhile; read it before trying again`, {
        versionId: prior.id,
        bundleSha256: prior.bundleSha256,
      });
    }
    // The template being there now does not say this batch inserted it: only the index it failed on does.
    if (!TEMPLATE_KEY_TAKEN.test(String(err))) return undefined;
    return new ToolError('conflict', `template ${manifest.id} was created by another call meanwhile; read it, then register ${manifest.version} again`, {
      templateId: existing.id,
    });
  },
});

/** Submissions an org may send in a UTC day: each starts its check container and runs a build and a check. */
export const TEMPLATE_SUBMISSIONS_PER_DAY = 50;
const DAY_MS = 24 * 60 * 60_000;
/** The start of `now`'s UTC day, in ms. */
const utcDay = (now: number) => now - (now % DAY_MS);

const submissionView = (s: TemplateSubmission): TemplateSubmissionView => ({
  id: s.id,
  status: s.status,
  problems: s.problemsJson ? z.array(z.string()).parse(JSON.parse(s.problemsJson)) : [],
  templateVersionId: s.templateVersionId,
  cost: s.costJson ? submissionCost.parse(JSON.parse(s.costJson)) : null,
  createdAt: s.createdAt,
  updatedAt: s.updatedAt,
});
const submissionCost = z.object({ startMs: z.number(), buildMs: z.number(), checkMs: z.number().nullable() });

const submitTemplateSource = defineTool({
  name: 'submit_template_source',
  description:
    "Send a template's source for the server to build, check and register as a draft version, which a person approves. describe(template) has the rules. Returns { submission }; read template_submission for how it ends.",
  scope: 'content:draft',
  minRole: 'editor',
  mutates: true,
  idempotent: true,
  needs: ['templateBuilds'],
  input: inputs.submit_template_source,
  output: outputs.submit_template_source,
  example: {
    files: {
      'template.json': '{"id":"promo","version":"1.0.0"}',
      'index.html': '<!doctype html>',
      'style.css': 'body{}',
      'main.ts': "import { defineTemplate } from '@signforge/template-sdk';",
    },
  },
  target: (_input, output) => (output ? { kind: 'template_submission', id: output.submission.id } : undefined),
  refuseFailedCommit: async ({ org }) => {
    const now = Date.now();
    const day = utcDay(now);
    if ((await org.templateSubmissions.countSince(day)) < TEMPLATE_SUBMISSIONS_PER_DAY) return undefined;
    return new ToolError('rate_limited', `the org has sent ${TEMPLATE_SUBMISSIONS_PER_DAY} template submissions today (UTC); try again tomorrow`, {
      retryAfterSeconds: Math.ceil((day + DAY_MS - now) / 1000),
    });
  },
  handler: async ({ org, actor, input, write, onCommit, services: { templateBuilds } }) => {
    if (actor.kind !== 'user' && actor.kind !== 'agent') throw new ToolError('forbidden', 'only a person or an agent submits template source');
    // Counted as the batch commits: submissions racing in the org cannot pass the cap between them.
    write(org.templateSubmissions.under(utcDay(Date.now()), TEMPLATE_SUBMISSIONS_PER_DAY));
    const submission = write(
      org.templateSubmissions.stage.insert({
        actorKind: actor.kind,
        actorId: actor.id,
        clientId: actor.clientId ?? null,
        sourcesJson: JSON.stringify(input.files),
      }),
    );
    onCommit(() => templateBuilds({ orgId: org.orgId, submissionId: submission.id }));
    return { submission: submissionView(submission) };
  },
});

const getTemplateSubmission = defineTool({
  name: 'get_template_submission',
  description: 'Get a template submission: building, refused with each problem, or registered with its draft version. Returns { submission }.',
  scope: 'content:read',
  minRole: 'viewer',
  mutates: false,
  input: inputs.get_template_submission,
  output: outputs.get_template_submission,
  example: { submissionId: 'tsb_example' },
  handler: async ({ org, input }) => {
    const submission = await org.templateSubmissions.get(input.submissionId);
    if (!submission) throw notFound('template submission', input.submissionId);
    return { submission: submissionView(submission) };
  },
});

const setTemplateVersionStatus = defineSharedTool({
  name: 'set_template_version_status',
  description:
    'Approve a template version, so spots may use it, or retire it, so no new spot does. Spots already using a retired version keep playing it. Base templates belong to the platform; an org can change only its own. Setting the status it already has changes nothing. People only: an agent is refused. Returns { version, changed }.',
  scope: 'content:publish',
  minRole: 'owner',
  mutates: true,
  // Approving code that runs on every screen showing it is a person's review (#122): an agent could otherwise approve the
  // version it registered.
  people: true,
  input: inputs.set_template_version_status,
  output: outputs.set_template_version_status,
  example: { templateVersionId: 'tpv_example', status: 'approved' },
  target: (input) => ({ kind: 'template_version', id: input.templateVersionId }),
  handler: async ({ org, input, write }) => {
    // The scope's own version only: an org may read a base version but not change it.
    const current = await org.templates.versions.get(input.templateVersionId);
    if (!current || current.orgId !== org.orgId) throw notFound('template version', input.templateVersionId);
    if (current.status === input.status) return { version: versionView(current), changed: false };
    return { version: versionView(write(org.templates.versions.stage.update(current, { status: input.status }))), changed: true };
  },
});

export const templateTools = [
  listTemplates,
  getTemplate,
  createTemplateUpload,
  registerTemplateVersion,
  submitTemplateSource,
  getTemplateSubmission,
  setTemplateVersionStatus,
];

/** The tools `/admin` runs with `platform(db)` on base templates. */
export const platformTemplateTools = [registerTemplateVersion, setTemplateVersionStatus];
