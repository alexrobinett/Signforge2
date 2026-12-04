/**
 * The oracle rules from @tanstack/eslint-plugin-oracles, on the oracle files only: Biome lints the
 * rest of the repo. The parser comes from the TypeScript 6 alias in package.json: typescript-eslint
 * cannot load TypeScript 7.
 */
import oracles from '@tanstack/eslint-plugin-oracles';
import parser from '@typescript-eslint/parser';

export default [
  { files: ['oracles/**/*.ts'], languageOptions: { parser } },
  { ...oracles.configs.recommended, files: ['oracles/**/*.ts'] },
];
