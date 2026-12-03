/**
 * The build of submitted template source (M4-14). The starter's files are written to a directory of their own whose
 * node_modules is the image's toolchain (toolchain.ts), and `buildTemplate` bundles them as `sf build` does, with no
 * install step and no network. What the submitted files import is held to `TEMPLATE_SOURCE.imports` and the look
 * kit's font files; the toolchain's own imports resolve as they do in the repo. esbuild runs no template code.
 */
import { parseTemplateManifest, PROTOCOL_VERSION, TEMPLATE_SOURCE, type TemplateBuildResult } from '@signforge/contract';
import { buildTemplate } from '@signforge/template-build';
import type { BuildFailure, Plugin } from 'esbuild';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/** The SDK, or one of its subpaths, or the frame contract. */
const ALLOWED = /^(?:@signforge\/template-sdk(?:\/[a-z-]+)?|@signforge\/contract\/frame)$/;
/** A font file of the look kit's, as the starter's style.css names it. */
const FONT = /^\.\/node_modules\/@fontsource(?:-variable)?\/[a-z0-9-]+\/files\/[a-z0-9-]+\.woff2$/;

/** Refuses every import a submitted file makes but the allowed ones; the toolchain's are not looked at. */
const onlyAllowed = (dir: string): Plugin => ({
  name: 'submitted-imports',
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind === 'entry-point' || dirname(args.importer) !== dir) return undefined;
      // A stylesheet's @import would bring in CSS, which no allowed package is: the look kit's own is refused with the rest.
      if (args.kind === 'url-token' ? FONT.test(args.path) || args.path.startsWith('data:') : args.kind !== 'import-rule' && ALLOWED.test(args.path))
        return undefined;
      return { errors: [{ text: `${args.path} is not allowed: a submitted template imports only ${TEMPLATE_SOURCE.imports.join(' and ')}` }] };
    });
  },
});

/**
 * The compiler options of the repo's tsconfig.base.json that change what esbuild emits: strict mode puts the
 * `"use strict";` every template script must start with. A submission builds as a template in templates/ does.
 */
const TSCONFIG = JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', verbatimModuleSyntax: true } });

const isBuildFailure = (e: unknown): e is BuildFailure => e instanceof Error && Array.isArray(Reflect.get(e, 'errors'));

/**
 * Build `files`, the starter's four by name, against `toolchain`, a node_modules directory. Only those four are written,
 * whatever else `files` holds. A `template.json` the contract does not read as a manifest is refused before the build,
 * which would otherwise trip over it.
 */
export async function buildSource(files: Readonly<Record<string, string>>, toolchain: string): Promise<Pick<TemplateBuildResult, 'problems' | 'built'>> {
  const given = TEMPLATE_SOURCE.files.flatMap((name) => {
    const text = files[name];
    return typeof text === 'string' ? [[name, text] as const] : [];
  });
  const missing = TEMPLATE_SOURCE.files.filter((name) => typeof files[name] !== 'string');
  if (missing.length) return { problems: missing.map((name) => `${name} is missing`), built: null };
  let authored: unknown;
  try {
    authored = JSON.parse(String(files['template.json']));
  } catch (e) {
    return { problems: [`template.json is not JSON: ${e instanceof Error ? e.message : String(e)}`], built: null };
  }
  // As buildTemplate reads it: with the protocol the build adds.
  const read = parseTemplateManifest({ ...Object(authored), protocol: PROTOCOL_VERSION });
  if (!read.ok) return { problems: read.problems.map((p) => `template.json: ${p}`), built: null };
  // Real, so it is the path esbuild gives as each submitted file's importer.
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sf-build-')));
  try {
    await Promise.all([...given, ['tsconfig.json', TSCONFIG] as const].map(([name, text]) => writeFile(join(dir, name), text)));
    await symlink(toolchain, join(dir, 'node_modules'), 'dir');
    const { manifest, html, sources, problems } = await buildTemplate(dir, { plugins: [onlyAllowed(dir)] });
    return problems.length ? { problems, built: null } : { problems, built: { manifest, html, sources } };
  } catch (e) {
    if (isBuildFailure(e))
      return { problems: e.errors.map((m) => (m.location ? `${basename(m.location.file)}:${m.location.line}: ${m.text}` : m.text)), built: null };
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
