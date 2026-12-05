import { defineConfig } from 'vitest/config';

// The oracle files, apart from the unit tests' default glob. `oracle-gaps` (the `gaps` script) runs them too.
export default defineConfig({ test: { include: ['oracles/*.oracle.ts'] } });
