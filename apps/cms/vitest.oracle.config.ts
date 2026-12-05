import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The oracle tests, apart from the unit tests so `oracle-gaps` can measure each suite on its own. Not mergeConfig
// over vitest.config.ts: it appends to `include`, so the unit tests would run here too.
export default defineConfig({
  resolve: { alias: { '~': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    include: ['oracles/**/*.oracle.ts'],
    setupFiles: ['test/store-mocks.ts'],
    // A bare run would draw a new seed each time: this one repeats it; a nightly campaign sets ORACLE_SEED itself.
    env: { ORACLE_SEED: process.env.ORACLE_SEED ?? '20261204' },
  },
});
