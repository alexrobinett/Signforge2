import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { buildTemplate } from '@signforge/template-build';
// The fonts entry, not the index: Node loads this config, and the compiler's index uses extensionless imports.
import { FONTS, fontFilePath } from '@signforge/compiler/fonts';
import { buildSource } from '@signforge/template-check/build';
import { writeToolchain } from '@signforge/template-check/toolchain';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import { experimental_readRawConfig, unstable_readConfig } from 'wrangler';

// Tests run inside workerd with the bindings of wrangler.jsonc's `dev` environment, backed by local storage.
// ADMIN_TOKEN and PLAYER_RELEASE_ADMIN_SECRET are fixed test values here, so a local .dev.vars never changes what the tests see.
// `test/setup.ts` applies packages/db's migrations, the same ones `wrangler d1 migrations apply` runs.
// TEMPLATE_BUILDS holds every template in templates/, built here in Node as `sf template push`
// builds them (esbuild cannot run in workerd), for test/templates.test.ts to push.
async function templateBuilds() {
  const root = new URL('../../templates/', import.meta.url).pathname;
  const builds = [];
  // Only folders that hold a template: a stray .DS_Store or README must not break the run.
  for (const dir of readdirSync(root)
    .filter((d) => existsSync(`${root}${d}/template.json`))
    .sort()) {
    const { manifest, html, sources, problems } = await buildTemplate(`${root}${dir}`);
    builds.push({ dir, manifest, html, sources, problems });
  }
  return JSON.stringify(builds);
}

// The toolchain the check container builds submitted source against, written once for the stand-in's builds.
const toolchain = join(mkdtempSync(join(tmpdir(), 'sf-api-toolchain-')), 'node_modules');
writeToolchain(toolchain);

// TEMPLATE_CHECK: the check Worker (apps/template-check), replaced here by a stand-in in Node. Its builds
// (`/build/org/<id>`) are the container's own build, run here; one whose main.ts holds `sf-build-down` is a 503. Its checks
// pass every template except one whose bundle holds `sf-runtime-fail` (refused with a request) or
// `sf-runtime-garbage` (answered with a report the contract refuses), `sf-runtime-down` (a 503,
// as when its container cannot start or is over its limit), `sf-runtime-not-json` (a 200 whose body
// is not JSON) or `sf-runtime-cut` (a 200 whose body breaks off). Its runner image names the
// org path it was called on, as the check Worker picks the org's container by it. The real runner's
// tests are apps/template-check's.
async function templateCheck(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path.startsWith('/build/')) {
    const { files }: { files: Record<string, string> } = await request.json();
    if (files['main.ts']?.includes('sf-build-down')) return Response.json({ error: 'the check container did not start' }, { status: 503 });
    const { problems, built } = await buildSource(files, toolchain);
    return Response.json({ ok: !problems.length, problems, built, cost: { startMs: 0, buildMs: 40 } });
  }
  const { manifest, html }: { manifest: { orientations: ('landscape' | 'portrait')[] }; html: string } = await request.json();
  if (html.includes('sf-runtime-garbage')) return Response.json({ ok: 'yes' });
  if (html.includes('sf-runtime-down')) return Response.json({ error: 'the check container did not start' }, { status: 503 });
  if (html.includes('sf-runtime-not-json')) return new Response('<html>Bad gateway</html>');
  if (html.includes('sf-runtime-cut')) {
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"ok":'));
        c.error(new Error('the connection was lost'));
      },
    });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  }
  const problems = html.includes('sf-runtime-fail') ? ['requested https://example.com/leak (blocked)'] : [];
  return Response.json({
    ok: !problems.length,
    problems,
    runner: { image: `stand-in ${path}`, browser: 'Chromium 159' },
    renders: manifest.orientations.map((orientation) => ({
      orientation,
      viewport: orientation === 'landscape' ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 },
      readyMs: 80,
      frames: { count: 60, longestMs: 17 },
    })),
    cost: { startMs: 0, checkMs: 2800 },
  });
}

// RATE_LIMITS: each rate limit binding's limit and period in the `dev` environment, by name, for
// test/client.ts's `clockLimits`, which counts them on the tests' clock.
function rateLimits() {
  const { ratelimits } = unstable_readConfig({ config: new URL('wrangler.jsonc', import.meta.url).pathname, env: 'dev' }, { hideWarnings: true });
  return JSON.stringify(Object.fromEntries(ratelimits.map((r: { name: string; simple: { limit: number; period: number } }) => [r.name, r.simple])));
}

const PUB_FILE = new URL('../../device/pi/player-release.pub', import.meta.url).pathname;

// DEPLOYED_VARS: each environment's Worker vars, by environment, so a test parses them as the Worker does and a
// malformed one fails CI, not every queue batch once deployed (#508).
function deployedVars() {
  const config = new URL('wrangler.jsonc', import.meta.url).pathname;
  // Every environment the config names, so one added later is parsed too (review of #548).
  const names = Object.keys(experimental_readRawConfig({ config }).rawConfig.env ?? {});
  return JSON.stringify(Object.fromEntries(names.map((env) => [env, unstable_readConfig({ config, env }, { hideWarnings: true }).vars])));
}

// FONT_FILES: the catalogue's WOFF2 files from fonts/, by repo path, base64, for `sf fonts push`.
function fontFiles() {
  const root = new URL('../../', import.meta.url).pathname;
  const paths = FONTS.flatMap((f) => f.files.map((x) => fontFilePath(f, x)));
  return JSON.stringify(Object.fromEntries(paths.map((p) => [p, readFileSync(`${root}${p}`).toString('base64')])));
}

/** The workerd pool with the test bindings, and `extra` over them: the agent eval's live model (vitest.eval.config.ts). */
export const workers = (extra: Record<string, string> = {}) =>
  cloudflareTest(async () => ({
    wrangler: { configPath: './wrangler.jsonc', environment: 'dev' },
    miniflare: {
      bindings: {
        ADMIN_TOKEN: 'test-admin-token-of-32-characters',
        PLAYER_RELEASE_ADMIN_SECRET: 'test-release-secret',
        // The release key screens check, once it is committed: demo's PLAYER_RELEASE_PUBLIC_KEY must be it (releases.test.ts).
        RELEASE_PUB_FILE: existsSync(PUB_FILE) ? readFileSync(PUB_FILE, 'utf8') : '',
        // find_places's geocoder: a closed port, so no test reaches Open-Meteo.
        GEOCODING_URL: 'http://127.0.0.1:9/v1/search',
        // Every feed fetch (the poller's default guards, read_table): a closed port too.
        FEED_STUB_URL: 'http://127.0.0.1:9',
        TEST_MIGRATIONS: await readD1Migrations(new URL('../../packages/db/migrations', import.meta.url).pathname),
        TEMPLATE_BUILDS: await templateBuilds(),
        FONT_FILES: fontFiles(),
        RATE_LIMITS: rateLimits(),
        DEPLOYED_VARS: deployedVars(),
        ...extra,
      },
      serviceBindings: { TEMPLATE_CHECK: templateCheck },
      // DIRECTORY_DB: a second server's database, for the pairing handoff's tests (test/pair-handoff.test.ts), which run
      // the app twice, as the default pairing server and as a server claiming its codes.
      d1Databases: { DIRECTORY_DB: 'directory-db' },
    },
  }));

/** What every run of these tests sets, the eval's too. */
export const testOptions = {
  setupFiles: ['test/setup.ts'],
  // No module cache on disk: with it, a worker that starts after another gets every cached module inlined
  // into one message, over workerd's 32 MiB limit, and dies (docs/ci.md, "The API's workerd tests").
  fsModuleCache: false,
};

export default defineConfig({ plugins: [workers()], test: testOptions });
