// `pnpm build`: the runner bundle, the two packages the image installs beside it, at the versions installed here (the
// lockfile's), so the container runs the Chromium and esbuild the tests ran (test/image.test.ts), and the toolchain
// submitted template source is built with (./toolchain.ts).
import { build } from 'esbuild';
import { rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { frameHostScript } from './frame-host-script.ts';
import { writeToolchain } from './toolchain.ts';

const versionOf = (name: string): string => createRequire(import.meta.url)(`${name}/package.json`).version;
await build({
  entryPoints: ['src/runner/main.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['playwright-core', 'esbuild'],
  define: { __SF_FRAME_HOST__: JSON.stringify(await frameHostScript()) },
  outfile: 'dist/runner.mjs',
});
const dependencies = { esbuild: versionOf('esbuild'), 'playwright-core': versionOf('playwright-core') };
writeFileSync('dist/package.json', `${JSON.stringify({ private: true, type: 'module', dependencies }, null, 2)}\n`);
rmSync('dist/toolchain', { recursive: true, force: true });
writeToolchain('dist/toolchain/node_modules');
