import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { createOrg, d1, hydrated, joinAsEditor, signInAs, tool } from './helpers';
import { ADMIN_TOKEN, API_PORT } from './servers';

/** This spec's own client address, so its sign-in has its own rate limit and leaves the other specs theirs. */
const ADDRESS = '192.0.2.174';

/** Builds a fixture as `sf template push` does and puts its bundle in the org's storage; prints what registering it would store. */
const BUILD_AND_UPLOAD = `
import { createHash } from 'node:crypto';
import { buildTemplate } from '@signforge/template-build';
const { SEED_DIR, SEED_API, SEED_ORG, SEED_TOKEN } = process.env;
(async () => {
const built = await buildTemplate(SEED_DIR);
if (built.problems.length) throw new Error(built.problems.join('; '));
const sha = createHash('sha256').update(built.html).digest('hex');
const res = await fetch(SEED_API + '/admin/orgs/' + SEED_ORG + '/blobs/' + sha, {
  method: 'PUT',
  headers: { authorization: 'Bearer ' + SEED_TOKEN, 'content-type': 'text/html' },
  body: built.html,
});
if (!res.ok) throw new Error('blob upload: ' + res.status);
console.log(JSON.stringify({ sha, manifest: built.manifest, report: built.report }));
})();
`;

/**
 * An org's draft version of a fixture, as an agent's submission would land: in SQL, because registering one runs the
 * API's runtime check, which needs a container the local API has not. Its bundle is really uploaded, so the preview plays it.
 */
async function seedDraft(orgId: string, templateId: string, fixture: string, runtime?: object) {
  const run = spawnSync('pnpm', ['exec', 'tsx', '-e', BUILD_AND_UPLOAD], {
    cwd: fileURLToPath(new URL('../../../packages/cli/', import.meta.url)),
    env: {
      ...process.env,
      SEED_DIR: fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url)),
      SEED_API: `http://127.0.0.1:${API_PORT}`,
      SEED_ORG: orgId,
      SEED_TOKEN: ADMIN_TOKEN,
    },
    encoding: 'utf8',
  });
  expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  const { sha, manifest, report } = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '');
  const at = Date.now();
  const stored = JSON.stringify({ ...report, ...(runtime && { runtime }), checkedAt: at, sourcesSha256: '0'.repeat(64) });
  const id = `tv_e2e_${manifest.version.replaceAll('.', '_')}_${at}`;
  await d1(
    'INSERT INTO template_versions (id, org_id, template_id, version, manifest_json, bundle_sha256, status, check_report_json, created_at, updated_at) ' +
      `VALUES ('${id}', '${orgId}', '${templateId}', '${manifest.version}', '${JSON.stringify(manifest)}', '${sha}', 'draft', '${stored}', ${at}, ${at})`,
  );
  return id;
}

test.describe.configure({ mode: 'serial' });

let page: Page;
let orgId: string;
const ids: Record<string, string> = {};

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  await signInAs(page, `e2e-templates-${Date.now()}@example.com`, ADDRESS);
  await createOrg(page, 'Harbour Print', ADDRESS);
  orgId = (await (await page.request.get('/api/session')).json()).organization.id;
  const at = Date.now();
  const templateId = `tpl_e2e_${at}`;
  await d1(
    `INSERT INTO templates (id, org_id, key, name, created_at, updated_at) VALUES ('${templateId}', '${orgId}', 'version-card', 'Harbour card', ${at}, ${at})`,
  );
  // The runtime check's part of the report, as the API's container would have stored it.
  ids['1.0.0'] = await seedDraft(orgId, templateId, 'version-card', {
    ok: true,
    problems: [],
    runner: { image: 'signforge-template-check@sha256:e2e', browser: 'Chromium 140' },
    renders: [
      { orientation: 'landscape', viewport: { width: 1920, height: 1080 }, readyMs: 412, frames: { count: 58, longestMs: 24 } },
      { orientation: 'portrait', viewport: { width: 1080, height: 1920 }, readyMs: 455, frames: { count: 57, longestMs: 26 } },
    ],
    cost: { startMs: 0, checkMs: 1380 },
  });
  ids['2.0.0'] = await seedDraft(orgId, templateId, 'version-card-2');
});
test.afterAll(() => page.context().close());

test('an owner reads a draft’s check report and preview, approves it, and can retire it', async () => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Templates' }).click();
  await hydrated(page);
  await expect(page).toHaveURL(/\/templates$/);
  // The org's own template and the platform's, each with its versions and their status.
  await expect(page.getByRole('heading', { name: 'Harbour card' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Menu Board' })).toBeVisible();
  await page.getByRole('link', { name: 'Harbour card 1.0.0, draft' }).click();
  await hydrated(page);

  await expect(page.getByRole('heading', { name: /Version card \(test\)/, level: 1 })).toBeVisible();
  await expect(page.getByText('Every check passed.')).toBeVisible();
  await expect(page.getByText('Chromium 140 in signforge-template-check@sha256:e2e')).toBeVisible();
  await expect(page.getByText('ready in 412 ms, 58 frames in the first second, the longest 24 ms')).toBeVisible();
  // The draft's bundle on the real player, which draws it although no spot may use a draft.
  await expect(page.getByText('Preview ready')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retire' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('button', { name: 'Retire' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  const status = async () =>
    (await tool(page, 'list_templates', {})).templates
      .flatMap((t: { versions: { id: string; status: string }[] }) => t.versions)
      .find((v: { id: string }) => v.id === ids['1.0.0']).status;
  expect(await status()).toBe('approved');

  await page.getByRole('button', { name: 'Retire' }).click();
  await expect(page.getByRole('button', { name: 'Retire' })).toHaveCount(0);
  await expect(page.getByText('Retired', { exact: true })).toBeVisible();
  expect(await status()).toBe('retired');
});

test('a template with an image or an unpicked date previews, with a placeholder and a date a week on', async () => {
  for (const name of ['Photo Promo', 'Countdown']) {
    await page.goto('/templates');
    await hydrated(page);
    await page
      .getByRole('link', { name: new RegExp(`^${name} .*approved$`) })
      .first()
      .click();
    await hydrated(page);
    await expect(page.getByText('Preview ready')).toBeVisible();
  }
});

test('a platform template is read-only, and an editor sees a draft’s status with nothing to press', async ({ browser }) => {
  await page.goto('/templates');
  await hydrated(page);
  await page
    .getByRole('link', { name: /^Menu Board .*approved$/ })
    .first()
    .click();
  await hydrated(page);
  await expect(page.getByText('A platform template')).toBeVisible();
  await expect(page.getByRole('button', { name: /^(Approve|Retire)$/ })).toHaveCount(0);

  const editor = await (await browser.newContext()).newPage();
  await joinAsEditor(page, editor, `e2e-templates-editor-${Date.now()}@example.com`, '192.0.2.175');
  await editor.goto(`/templates/${ids['2.0.0']}`);
  await hydrated(editor);
  await expect(editor.getByRole('heading', { name: /Version card \(test\)/, level: 1 })).toBeVisible();
  await expect(editor.getByText('Draft', { exact: true })).toBeVisible();
  await expect(editor.getByRole('button', { name: /^(Approve|Retire)$/ })).toHaveCount(0);
  await editor.context().close();
});
