import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config';

// The oracle tests, apart from the unit tests so `oracle-gaps` can measure each suite on its own.
export default mergeConfig(base, defineConfig({ test: { include: ['oracles/**/*.oracle.ts'] } }));
