import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * The oracle rule `pure-model` lints a model only inside its oracle file, and does not follow an import. The schedule
 * model is shared by two oracles, so it has a file of its own: this holds every `oracles/*-model.ts` to the same rule. It
 * imports nothing but types from the contract, and reads no clock, randomness or timer, so it cannot borrow from
 * `src/` or answer differently from run to run. It reads the syntax tree, so spacing or a line break cannot hide a call.
 */
const dir = new URL('../oracles/', import.meta.url);
const models = readdirSync(dir).filter((file) => file.endsWith('-model.ts'));

/** Globals a model never names: each is a clock, randomness, a timer, the process, or a way around this list. */
const AMBIENT = new Set([
  'crypto',
  'performance',
  'process',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'queueMicrotask',
  'requestAnimationFrame',
  'requestIdleCallback',
  'globalThis',
  'window',
  'self',
  'require',
]);

/** `Date` and `Math` are pure but for these. */
const AMBIENT_MEMBERS: Record<string, string[]> = { Date: ['now'], Math: ['random'] };

const memberName = (node: ts.Node): string | undefined => {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  return undefined;
};

/** Whether `id` names a binding, not a property or a key. */
const isReference = (id: ts.Identifier): boolean => {
  const parent = id.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === id) return false;
  if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isMethodDeclaration(parent)) && parent.name === id) return false;
  return true;
};

/** What in `source` breaks the rule, one line per break. */
function problems(source: string): string[] {
  const file = ts.createSourceFile('model.ts', source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const say = (node: ts.Node, what: string) => found.push(`${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${what}`);
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const from = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : '';
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const typesOnly =
        clause !== undefined &&
        (clause.isTypeOnly || (clause.name === undefined && named !== undefined && ts.isNamedImports(named) && named.elements.every((e) => e.isTypeOnly)));
      if (from !== '@signforge/contract' || !typesOnly) say(node, `imports values from ${from}`);
    } else if (ts.isImportEqualsDeclaration(node)) {
      say(node, 'imports with import =');
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      say(node, 're-exports from another module');
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      say(node, 'imports at run time');
    } else if (ts.isIdentifier(node) && isReference(node) && AMBIENT.has(node.text)) {
      say(node, `reads ${node.text}`);
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const owner = node.expression;
      const member = memberName(node);
      if (ts.isIdentifier(owner) && member !== undefined && AMBIENT_MEMBERS[owner.text]?.includes(member)) say(node, `reads ${owner.text}.${member}`);
    } else if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression) && node.expression.text === 'Date') {
      if (ts.isCallExpression(node) || !node.arguments?.length) say(node, 'reads the clock through Date');
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('oracle models', () => {
  it('are found', () => {
    expect(models).not.toEqual([]);
  });

  it.each(models)('%s imports only types from the contract, and reads no clock, randomness or timer', (file) => {
    expect(problems(readFileSync(new URL(file, dir), 'utf8'))).toEqual([]);
  });

  it.each([
    "import type { Spot } from '@signforge/contract';\nconst id = () => crypto.randomUUID();",
    'const t = Date.now();',
    "const t = Date['now']();",
    'const t = new Date();',
    'const t = Date();',
    'const r = Math.random();',
    'const r = globalThis.crypto.getRandomValues(new Uint8Array(1));',
    'const t = performance.now();',
    'setTimeout(() => {}, 1);',
    'const e = process.env.SEED;',
    "import { Sequencer } from '../src/index';",
    "import { MANIFEST_SCHEMA } from '@signforge/contract';",
    "import { type Spot, MANIFEST_SCHEMA } from '@signforge/contract';",
    "import '@signforge/contract';",
    "export { Sequencer } from '../src/index';",
    "const m = await import('../src/index');",
    "const m = require('../src/index');",
  ])('refuses %s', (source) => {
    expect(problems(source)).not.toEqual([]);
  });

  it('lets a model read a given instant and pure arithmetic', () => {
    expect(
      problems(
        "import type { Spot } from '@signforge/contract';\nimport { type Playlist } from '@signforge/contract';\nconst d = new Date(Date.parse('2026-11-16T00:00:00Z'));\nconst n = Math.floor(Date.UTC(2026, 10, 16) / 60_000);\nconst o = { crypto: 1, process: 2 };",
      ),
    ).toEqual([]);
  });
});
