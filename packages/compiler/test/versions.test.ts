import type { FieldDef, ScalarFieldDef, TemplateManifest } from '@signforge/contract';
import { describe, expect, it } from 'vitest';
import { breakingChanges, compareVersions, majorOf } from '../src/versions';
import { promo } from './fixtures';

const next = (fields: Record<string, FieldDef>, duration = promo.duration): TemplateManifest => ({ ...promo, version: '1.1.0', fields, duration });
const items = (item: Extract<FieldDef, { type: 'list' }>['item'], maxItems?: number): FieldDef => ({
  type: 'list',
  label: 'Items',
  item,
  ...(maxItems === undefined ? {} : { maxItems }),
});

describe('compareVersions', () => {
  it('orders by number, part by part, not as text', () => {
    expect(['1.10.0', '1.2.0', '2.0.0', '1.2.10', '1.2.9'].sort(compareVersions)).toEqual(['1.2.0', '1.2.9', '1.2.10', '1.10.0', '2.0.0']);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(majorOf('12.3.4')).toBe(12);
  });
});

describe('breakingChanges', () => {
  const text = (extra: object = {}): ScalarFieldDef => ({ type: 'text', label: 'T', ...extra });
  it.each<[string, Record<string, FieldDef>, Record<string, FieldDef>, string[]]>([
    ['a field dropped', { a: text(), b: text() }, { a: text() }, ['field "b" was dropped']],
    ['a type changed', { a: text() }, { a: { type: 'number', label: 'T' } }, ['field "a" changed from text to number']],
    ['a new field with no default', { a: text() }, { a: text(), b: text() }, ['field "b" is new and has no default']],
    ['a new image field', { a: text() }, { a: text(), p: { type: 'image', label: 'P' } }, ['image field "p" is new: a spot has no asset for it yet']],
    ['a lower maxLength', { a: text({ maxLength: 40 }) }, { a: text({ maxLength: 30 }) }, ['field "a" maxLength lowered from 40 to 30']],
    ['a maxMarks where none was', { a: text() }, { a: text({ maxMarks: 2 }) }, ['field "a" maxMarks is now 2']],
    [
      'a lower maxBytes',
      { u: { type: 'url', label: 'U', maxBytes: 200 } },
      { u: { type: 'url', label: 'U', maxBytes: 100 } },
      ['field "u" maxBytes lowered from 200 to 100'],
    ],
    [
      'a narrower number range',
      { n: { type: 'number', label: 'N', min: 0, max: 10 } },
      { n: { type: 'number', label: 'N', min: 1, max: 9 } },
      ['field "n" min raised from 0 to 1', 'field "n" max lowered from 10 to 9'],
    ],
    [
      'a later earliest date',
      { d: { type: 'date', label: 'D', min: '2026-01-01' } },
      { d: { type: 'date', label: 'D', min: '2026-02-01' } },
      ['field "d" min raised from 2026-01-01 to 2026-02-01'],
    ],
    [
      'a select option removed',
      { s: { type: 'select', label: 'S', options: ['a', 'b'], default: 'a' } },
      { s: { type: 'select', label: 'S', options: ['a', 'c'], default: 'a' } },
      ['field "s" lost option "b"'],
    ],
    ['a lower maxItems', { l: items({ n: text() }, 5) }, { l: items({ n: text() }, 3) }, ['field "l" maxItems lowered from 5 to 3']],
    ['a row field dropped', { l: items({ n: text(), m: text() }) }, { l: items({ n: text() }) }, ['field "l.m" was dropped']],
    ['a row field narrowed', { l: items({ n: text() }) }, { l: items({ n: text({ maxLength: 5 }) }) }, ['field "l.n" maxLength is now 5']],
    ['a new row field with no default', { l: items({ n: text() }) }, { l: items({ n: text(), m: text() }) }, ['field "l.m" is new and has no default']],
  ])('names %s', (_, prev, now, breaks) => {
    expect(breakingChanges(next(prev), next(now))).toEqual(breaks);
  });

  describe('a number step', () => {
    const n = (extra: object = {}): Record<string, FieldDef> => ({ n: { type: 'number', label: 'N', ...extra } });
    it.each<[string, object, object, string[]]>([
      ['a step where none was', {}, { step: 5 }, ['field "n" step is now 5']],
      ['a step that is no divisor of the old one', { step: 4 }, { step: 3 }, ['field "n" step changed from 4 to 3']],
      ['a larger step', { step: 5 }, { step: 10 }, ['field "n" step changed from 5 to 10']],
      ['a min moved off the grid while a step is set', { min: 0, step: 5 }, { min: 1, step: 5 }, ['field "n" min raised from 0 to 1', 'field "n" step grid moved from 0 to 1']],
      ['a min set off the old grid', { step: 5 }, { min: -3, step: 5 }, ['field "n" min is now -3', 'field "n" step grid moved from 0 to -3']],
      ['a step dropped', { step: 5 }, {}, []],
      ['a divisor of the old step', { step: 6 }, { step: 3 }, []],
      ['a float divisor', { step: 0.5 }, { step: 0.1 }, []],
      ['a min lowered by whole steps', { min: 10, step: 5 }, { min: 0, step: 5 }, []],
      ['a min lowered with a finer step that keeps the grid', { min: 1, step: 2 }, { min: 0, step: 1 }, []],
    ])('%s', (_, prev, now, breaks) => {
      expect(breakingChanges(next(n(prev)), next(n(now)))).toEqual(breaks);
    });
  });

  it('names a narrower duration range', () => {
    expect(breakingChanges(promo, next(promo.fields, { defaultMs: 8000, minMs: 5000, maxMs: 30000 }))).toEqual([
      'duration minMs raised from 4000 to 5000',
      'duration maxMs lowered from 60000 to 30000',
    ]);
  });

  it.each<[string, Record<string, FieldDef>, Record<string, FieldDef>]>([
    ['a field added with a default', { a: text() }, { a: text(), b: text({ default: 'Hi' }) }],
    ['a limit widened', { a: text({ maxLength: 30 }) }, { a: text({ maxLength: 40 }) }],
    ['a limit lifted', { a: text({ maxLength: 30 }) }, { a: text() }],
    [
      'an option added',
      { s: { type: 'select', label: 'S', options: ['a'], default: 'a' } },
      { s: { type: 'select', label: 'S', options: ['a', 'b'], default: 'b' } },
    ],
    ['a new row image, which a row may leave out', { l: items({ n: text() }) }, { l: items({ n: text(), p: { type: 'image', label: 'P' } }) }],
    ['a label or default changed', { a: text({ default: 'x' }) }, { a: { type: 'text', label: 'Other', default: 'y' } }],
  ])('passes %s', (_, prev, now) => {
    expect(breakingChanges(next(prev), next(now))).toEqual([]);
  });
});
