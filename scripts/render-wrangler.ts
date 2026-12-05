/**
 * Writes a Worker's deploy config: a Wrangler config with each `${NAME}` placeholder replaced by that environment
 * variable. Wrangler reads no variables inside its config, and the deployment's own values (account, database,
 * hostname, sender) are kept out of the repository: locally in a gitignored .env (.env.example lists them), in CI in
 * the deploy environment's secrets (docs/self-hosting.md). Refuses while any placeholder's variable is unset.
 *
 *   pnpm render:wrangler apps/api/wrangler.jsonc apps/api/wrangler.deploy.jsonc
 *
 * Write the output beside the input: Wrangler resolves the config's paths (main, migrations_dir) from its folder.
 *
 * `${NAME?}` is an optional value, such as PAIR_DIRECTORY: empty while its variable is unset.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error('usage: render:wrangler <config> <output>');
const unset = new Set<string>();
const rendered = readFileSync(from, 'utf8').replace(/\$\{([A-Z0-9_]+)(\?)?\}/g, (_, name: string, optional?: string) => {
  const value = process.env[name];
  if (!value && !optional) unset.add(name);
  // Every placeholder sits inside a JSON string.
  return JSON.stringify(value ?? '').slice(1, -1);
});
if (unset.size) {
  console.error(`${from}: set ${[...unset].join(', ')} first (.env.example says what each is)`);
  process.exit(1);
}
writeFileSync(to, rendered);
