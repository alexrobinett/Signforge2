/**
 * The build of submitted template source, against the toolchain the image ships (toolchain.ts), in a directory of
 * its own: a base template's sources build to what `sf build` makes of them, and an import outside the allowed two
 * is refused at build with the file and the import.
 */
import { TEMPLATE_SOURCE } from '@signforge/contract';
import { buildTemplate } from '@signforge/template-build';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeToolchain } from '../toolchain';
import { buildSource } from '../src/runner/build';

const clockDir = new URL('../../../templates/clock/', import.meta.url).pathname;
const clock = Object.fromEntries(TEMPLATE_SOURCE.files.map((f) => [f, readFileSync(join(clockDir, f), 'utf8')]));
const out = mkdtempSync(join(tmpdir(), 'sf-toolchain-'));
const toolchain = join(out, 'node_modules');
beforeAll(() => writeToolchain(toolchain));
afterAll(() => rmSync(out, { recursive: true, force: true }));

const refusal = (file: string, path: string) =>
  `${file}:1: ${path} is not allowed: a submitted template imports only @signforge/template-sdk and @signforge/contract/frame`;

describe('a submitted template', () => {
  it("builds the clock's sources to the bundle sf build makes of them, its font included", async () => {
    const { problems, built } = await buildSource(clock, toolchain);
    expect(problems).toEqual([]);
    const local = await buildTemplate(clockDir);
    expect(built).toEqual({ manifest: local.manifest, html: local.html, sources: local.sources });
    expect(built?.html).toContain('data:font/woff2;base64,');
  });

  it.each([
    ['main.ts', "import { readFileSync } from 'node:fs';\n", 'node:fs'],
    ['main.ts', "import { applyLook } from '@signforge/template-looks';\n", '@signforge/template-looks'],
    ['main.ts', "import '@signforge/contract';\n", '@signforge/contract'],
    ['main.ts', "import '@signforge/template-sdk/../../contract/src/index';\n", '@signforge/template-sdk/../../contract/src/index'],
    ['main.ts', "import './node_modules/uqr/dist/index.mjs';\n", './node_modules/uqr/dist/index.mjs'],
    ['main.ts', "import '/etc/passwd';\n", '/etc/passwd'],
    ['style.css', "@import '@signforge/template-looks/looks.css';\n", '@signforge/template-looks/looks.css'],
    ['style.css', "@import '@signforge/template-sdk';\n", '@signforge/template-sdk'],
    ['style.css', ".x { background: url('/etc/hosts'); }\n", '/etc/hosts'],
    ['style.css', ".x { background: url('./node_modules/@signforge/contract/package.json'); }\n", './node_modules/@signforge/contract/package.json'],
  ])('is refused at build when %s imports %s', async (file, line, path) => {
    const { problems, built } = await buildSource({ ...clock, [file]: line + clock[file] }, toolchain);
    expect(built).toBeNull();
    expect(problems).toEqual([refusal(file, path)]);
  });

  it('is refused with what is wrong when it does not build', async () => {
    const broken = await buildSource({ ...clock, 'main.ts': 'const = ;' }, toolchain);
    expect(broken.built).toBeNull();
    expect(broken.problems).toEqual(['main.ts:1: Expected identifier but found "="']);
    const notJson = await buildSource({ ...clock, 'template.json': '{' }, toolchain);
    expect(notJson.problems).toEqual([expect.stringMatching(/^template\.json is not JSON/)]);
  });

  it('is refused with what is wrong with a template.json that is JSON but no manifest, rather than failing', async () => {
    for (const json of ['{"id":{"toString":null},"version":"1.0.0"}', '5', 'null']) {
      const { problems, built } = await buildSource({ ...clock, 'template.json': json }, toolchain);
      expect(built).toBeNull();
      expect(problems.length).toBeGreaterThan(0);
      for (const p of problems) expect(p).toMatch(/^template\.json: /);
    }
  });

  it('writes only the starter files, by their names, and says which are missing', async () => {
    const outside = join(await realpath(tmpdir()), 'sf-escaped.ts');
    const { problems } = await buildSource({ ...clock, '../sf-escaped.ts': 'export {}' }, toolchain);
    expect(problems).toEqual([]);
    expect(existsSync(outside)).toBe(false);
    const { 'main.ts': _, ...withoutMain } = clock;
    expect(await buildSource(withoutMain, toolchain)).toEqual({ problems: ['main.ts is missing'], built: null });
  });

  it("builds the runtime check's hostile fixture: the lint misses it, so the check is what refuses it", async () => {
    const dir = new URL('fixtures/hostile/', import.meta.url).pathname;
    const hostile = Object.fromEntries(TEMPLATE_SOURCE.files.map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
    expect((await buildSource(hostile, toolchain)).problems).toEqual([]);
  });

  it('is refused with the lint, as sf build refuses it', async () => {
    const { problems, built } = await buildSource({ ...clock, 'main.ts': `fetch('https://example.com');\n${clock['main.ts']}` }, toolchain);
    expect(built).toBeNull();
    expect(problems.length).toBeGreaterThan(0);
  });
});
