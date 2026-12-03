/**
 * What the check container builds submitted template source with (M4-14): a node_modules tree fixed when the image is
 * built. The SDK and the contract it imports, the SDK's one dependency, and the look kit's font files, which a
 * starter's style.css names under ./node_modules. Nothing is installed when a template is built.
 */
import { cpSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';

const linked = (from: string, name: string) => realpathSync(join(from, 'node_modules', name));

export function writeToolchain(out: string): void {
  const here = new URL('.', import.meta.url).pathname;
  const sdk = linked(here, '@signforge/template-sdk');
  const looks = linked(here, '@signforge/template-looks');
  for (const [name, dir] of [
    ['@signforge/template-sdk', sdk],
    ['@signforge/contract', linked(here, '@signforge/contract')],
  ] as const) {
    cpSync(join(dir, 'package.json'), join(out, name, 'package.json'));
    cpSync(join(dir, 'src'), join(out, name, 'src'), { recursive: true, filter: (p) => !p.endsWith('.test.ts') });
  }
  cpSync(linked(sdk, 'uqr'), join(out, 'uqr'), { recursive: true });
  const { dependencies }: { dependencies: Record<string, string> } = JSON.parse(readFileSync(join(looks, 'package.json'), 'utf8'));
  for (const font of Object.keys(dependencies).filter((d) => d.startsWith('@fontsource'))) {
    cpSync(join(linked(looks, font), 'files'), join(out, font, 'files'), {
      recursive: true,
      filter: (p) => statSync(p).isDirectory() || p.endsWith('.woff2'),
    });
  }
}
