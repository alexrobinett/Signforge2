// Finding screens by label (#185): the URL's chips, the selector they are, the search, and group by a key.
import { describe, expect, it } from 'vitest';
import { factsOf, matchesTerms, searchFinds, sectionsBy, selectorOf, termsOf, termsParam, tickTerm, typedTerm, withTerm } from '../src/lib/label-filter';
import type { ScreenView } from '../src/lib/screen-types';

const screen = (name: string, labels: Record<string, string>, orientation = 'landscape') =>
  ({ id: name, name, labels, systemLabels: { orientation, kind: 'device', timezone: 'UTC' }, showing: null }) as unknown as ScreenView;

describe('the chips in the URL', () => {
  it('read `key:value,value` with `;` between, and write back what they read, a comma or semicolon in a value escaped', () => {
    const terms = termsOf('region:north;type:drive-thru, kiosk;note:a%2Cb%3Bc');
    expect(terms).toEqual([
      { key: 'region', values: ['north'] },
      { key: 'type', values: ['drive-thru', 'kiosk'] },
      { key: 'note', values: ['a,b;c'] },
    ]);
    expect(termsParam(terms)).toBe('region:north;type:drive-thru,kiosk;note:a%2Cb%3Bc');
    expect(termsParam([])).toBeUndefined();
    expect(termsOf('Region:North')).toEqual([{ key: 'region', values: ['North'] }]);
  });

  it('leave out what does not read', () => {
    expect(termsOf('region;:north;region:')).toEqual([]);
    expect(termsOf(undefined)).toEqual([]);
    expect(termsOf(['region:north'])).toEqual([]);
  });

  it('are a selector: one value eq, several in; a chip on a key replaces that key’s chip', () => {
    expect(selectorOf(termsOf('region:north;type:a,b'))).toEqual({
      all: [
        { key: 'region', op: 'eq', values: ['north'] },
        { key: 'type', op: 'in', values: ['a', 'b'] },
      ],
    });
    expect(withTerm([{ key: 'region', values: ['north'] }], { key: 'region', values: ['south'] })).toEqual([{ key: 'region', values: ['south'] }]);
  });
});

describe('the Filter menu’s ticks (UX audit B4)', () => {
  const terms = [
    { key: 'region', values: ['North'] },
    { key: 'type', values: ['kiosk'] },
  ];
  it('tick and untick a value however it is spelled, the chip kept in its place', () => {
    expect(tickTerm(terms, 'region', 'south', true)).toEqual([
      { key: 'region', values: ['North', 'south'] },
      { key: 'type', values: ['kiosk'] },
    ]);
    expect(tickTerm(terms, 'region', 'NORTH ', true)).toEqual([
      { key: 'region', values: ['NORTH '] },
      { key: 'type', values: ['kiosk'] },
    ]);
  });
  it('take a chip away with its last value, and add one for a new key last', () => {
    expect(tickTerm(terms, 'region', 'north', false)).toEqual([{ key: 'type', values: ['kiosk'] }]);
    expect(tickTerm(terms, 'store', '0142', true)).toEqual([...terms, { key: 'store', values: ['0142'] }]);
    expect(tickTerm(terms, 'store', '0142', false)).toEqual(terms);
  });
});

describe('matching', () => {
  const north = screen('Drive 1', { region: 'North', type: 'drive-thru' });
  const kiosk = screen('Kiosk', { region: 'south', type: 'kiosk' }, 'portrait');
  it('matches labels case-insensitively, and system labels too', () => {
    expect(matchesTerms(north, termsOf('region:north'))).toBe(true);
    expect(matchesTerms(kiosk, termsOf('type:drive-thru,kiosk;orientation:portrait'))).toBe(true);
    expect(matchesTerms(north, termsOf('orientation:portrait'))).toBe(false);
    expect(factsOf(north).kind).toBe('device');
  });

  it('turns a typed key=value into a chip, and searches names, label values and group names', () => {
    expect(typedTerm(' Region = north ')).toEqual({ key: 'region', values: ['north'] });
    expect(typedTerm('north')).toBeUndefined();
    // Only a key a label may have is a chip; any other is searched as typed (owner's decision, 2026-12-03).
    for (const q of ['a.=north', 'a-=north', 'name=north', 'Screen_ID=scr_1', 'sf.x=1', 'bad key=x']) expect(typedTerm(q), q).toBeUndefined();
    expect(searchFinds(north, 'NORTH', [])).toBe(true);
    expect(searchFinds(kiosk, 'front', ['Front of house'])).toBe(true);
    expect(searchFinds(kiosk, 'north', [])).toBe(false);
  });

  it('searches with case and accents aside: cafe finds Café', () => {
    expect(searchFinds(screen('Café 2', {}), 'cafe', [])).toBe(true);
    expect(searchFinds(screen('Kiosk', { area: 'Crèche' }), 'CRECHE', [])).toBe(true);
    expect(searchFinds(screen('Kiosk', {}), 'cafe', ['Café floor'])).toBe(true);
  });
});

describe('group by a key', () => {
  it('makes a section per value, folded and named as most spell it, in order, and the screens without it last', () => {
    const screens = [
      screen('A', { store: '0142' }),
      screen('B', { store: '0009' }),
      screen('C', {}),
      screen('D', { store: '0142 ' }),
      screen('E', { store: 'Harbor' }),
      screen('F', { store: 'harbor' }),
      screen('G', { store: 'harbor' }),
    ];
    expect(sectionsBy(screens, 'store').map((s) => [s.value, s.screens.map((x) => x.name)])).toEqual([
      ['0009', ['B']],
      ['0142', ['A', 'D']],
      ['harbor', ['E', 'F', 'G']],
      [null, ['C']],
    ]);
  });

  it('orders sections by compareNames: cafe and café read alike, so they keep the screens’ order', () => {
    const order = (labels: string[]) =>
      sectionsBy(
        labels.map((v, i) => screen(`S${i}`, { area: v })),
        'area',
      ).map((s) => s.value);
    expect(order(['café', 'cafe', 'Cafe 10', 'cafe 9'])).toEqual(['café', 'cafe', 'cafe 9', 'Cafe 10']);
    expect(order(['cafe', 'café'])).toEqual(['cafe', 'café']);
  });

  it('names a tied value as list_label_keys does: the first spelling in code-unit order (review of #601)', () => {
    expect(sectionsBy([screen('A', { store: 'harbor' }), screen('B', { store: 'Harbor' })], 'store')[0]!.value).toBe('Harbor');
  });

  it('reads only a screen’s own keys: grouping by constructor or __proto__ puts the screens without it under none (review of #601)', () => {
    const screens = [screen('A', { constructor: 'x' }), screen('B', {})];
    expect(sectionsBy(screens, 'constructor').map((s) => [s.value, s.screens.map((x) => x.name)])).toEqual([
      ['x', ['A']],
      [null, ['B']],
    ]);
    expect(sectionsBy(screens, '__proto__').map((s) => [s.value, s.screens.map((x) => x.name)])).toEqual([[null, ['A', 'B']]]);
  });
});
