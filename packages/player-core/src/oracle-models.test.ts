import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The oracle rule `pure-model` lints a model only inside its oracle file, and does not follow an import. The schedule
 * model is shared by two oracles, so it has a file of its own: this holds every `oracles/*-model.ts` to the same rule. It
 * imports nothing but types from the contract, and reads no clock, randomness or timer, so it cannot borrow from
 * `src/` or answer differently from run to run.
 */
const dir = new URL('../oracles/', import.meta.url);
const models = readdirSync(dir).filter((file) => file.endsWith('-model.ts'));
const AMBIENT =
  /\bDate\.now\b|new Date\(\s*\)|\bDate\(\s*\)|\bMath\.random\b|\bperformance\b|\bset(?:Timeout|Interval|Immediate)\b|\brequestAnimationFrame\b|\bqueueMicrotask\b|\bprocess\.hrtime\b/;

describe('oracle models', () => {
  it('are found', () => {
    expect(models).not.toEqual([]);
  });

  it.each(models)('%s imports only types from the contract, and reads no clock, randomness or timer', (file) => {
    const source = readFileSync(new URL(file, dir), 'utf8');
    for (const statement of source.match(/^import\b[^;]*;/gm) ?? []) expect(statement).toMatch(/^import type \{[^}]*\} from '@signforge\/contract';$/);
    expect(source).not.toMatch(/^export\s+(?:type\s+)?(?:\*|\{[^}]*\})\s*from\b/m);
    expect(source).not.toMatch(/\bimport\(|\brequire\(/);
    expect(source).not.toMatch(AMBIENT);
  });
});
