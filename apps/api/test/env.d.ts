// Test-only bindings, added in vitest.config.ts rather than wrangler.jsonc.
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
    /** The default pairing server's database in test/pair-handoff.test.ts, apart from DB (vitest.config.ts). */
    DIRECTORY_DB: D1Database;
    /** JSON: every template in templates/, built by `buildTemplate` (vitest.config.ts). */
    TEMPLATE_BUILDS: string;
    /** JSON: the font catalogue's files, repo path to base64 bytes (vitest.config.ts). */
    FONT_FILES: string;
    /** JSON: each rate limit binding's `{ limit, period }` (seconds), by name, from wrangler.jsonc (vitest.config.ts). */
    RATE_LIMITS: string;
    /** JSON: each environment's Worker vars, by environment, from wrangler.jsonc (vitest.config.ts). */
    DEPLOYED_VARS: string;
    /** device/pi/player-release.pub, or empty while it is not committed (vitest.config.ts). */
    RELEASE_PUB_FILE: string;
    PLAYER_RELEASE_ADMIN_SECRET: string;
    /** The agent eval's live model, key, runs per task and tasks (vitest.eval.config.ts); unset in CI, where the model is scripted. */
    EVAL_MODEL?: string;
    EVAL_KEY?: string;
    EVAL_RUNS?: string;
    EVAL_TASKS?: string;
  }
}
