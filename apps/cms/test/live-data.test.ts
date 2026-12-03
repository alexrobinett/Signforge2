// The live values the spot editor shows read from snapshots as the poller stores them: the
// normalised feed through canonicalJson, which sorts every object's keys.
import { madeBySpotEditor } from '@signforge/compiler/weather';
import { canonicalJson, liveSources, parseTemplateManifest, readPath, type FieldDef, type TemplateManifest } from '@signforge/contract';
import { parseCalendar, parseNews, SQUARE_COLUMNS } from '@signforge/feeds';
import menuBoard from '@signforge/template-menu-board/template.json';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import twoSources from '../e2e/fixtures/two-sources/template.json';
import {
  bindAll,
  type DataSourceView,
  freshness,
  guessMapping,
  isFresh,
  rowTitles,
  sameWeather,
  tableRows,
  typedFields,
  weatherSource,
  weatherToKeep,
} from '../src/lib/live-data';

/** What the poller writes as a snapshot's data (apps/api/src/data/poller.ts). */
const stored = (feed: unknown): unknown => JSON.parse(canonicalJson(feed));

describe("a source's freshness, by the age screens keep it (#624)", () => {
  const NOW = Date.parse('2026-11-18T17:40:00Z');
  const snapshot = (checkedAt: string) => ({ id: 'cal', version: 1, fetchedAt: checkedAt, checkedAt, data: {} });
  const failing = (format: string) => ({ format, refreshS: 300, lastError: 'http-status' }) as unknown as DataSourceView;

  it("keeps a calendar's data for its own minutes, and anything else's for a day", () => {
    expect(freshness(failing('ical'), snapshot('2026-11-18T17:20:00Z'), NOW)).toBe(
      'Checked 20 min ago. The last check failed: the feed answered with an error. Screens keep this data for 25 min, then show the fallback values.',
    );
    expect(freshness(failing('ical'), snapshot('2026-11-18T17:10:00Z'), NOW)).toBe('Not confirmed for 30 min: screens show the fallback values.');
    expect(freshness(failing('csv'), snapshot('2026-11-18T17:15:00Z'), NOW)).toContain('Screens keep this data for a day');
  });

  it("keeps a push source's data until the next push, however old (#86)", () => {
    const lastPush = snapshot('2026-11-17T16:40:00Z');
    for (const format of ['push', 'push-table']) {
      expect(isFresh(failing(format), lastPush, NOW)).toBe(true);
      expect(freshness(failing(format), lastPush, NOW)).toMatch(/^Checked 25 h ago\. .*Screens keep this data until the next good push\.$/);
    }
  });

  it('calls a check fresh when the browser clock is behind the server (review of #630)', () => {
    expect(freshness(failing('ical'), snapshot('2026-11-18T17:45:00Z'), NOW)).toBe(
      'Checked just now. The last check failed: the feed answered with an error. Screens keep this data for 25 min, then show the fallback values.',
    );
  });
});

describe('rowTitles', () => {
  it("shows a news feed's headlines, dated or not, and whatever its source", () => {
    const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>World</title><language>en</language>
      <item><title>Harbour bridge reopens after repairs</title><pubDate>Wed, 18 Nov 2026 10:00:00 GMT</pubDate></item>
      <item><title>City library extends its weekend hours</title></item>
    </channel></rss>`;
    expect(rowTitles(readPath(stored(parseNews(rss)), 'items'))).toEqual(['Harbour bridge reopens after repairs', 'City library extends its weekend hours']);
  });

  it("shows a calendar's event titles, not their times", () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//SignForge//test//EN',
      'BEGIN:VEVENT',
      'UID:1',
      'DTSTART:20261120T150000Z',
      'DTEND:20261120T160000Z',
      'SUMMARY:Staff meeting',
      'LOCATION:Room 4B',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const feed = parseCalendar(ics, { now: new Date('2026-11-19T00:00:00Z') });
    expect(rowTitles(readPath(stored(feed), 'events'))).toEqual(['Staff meeting']);
  });
});

/** A place as find_places gives it. */
const ATLANTA = {
  id: 4180439,
  name: 'Atlanta',
  region: 'Georgia',
  country: 'United States',
  latitude: 33.749,
  longitude: -84.38798,
  timezone: 'America/New_York',
};

describe('madeBySpotEditor', () => {
  it('knows the weather sources the editor makes from a place and units, and nothing a person typed', async () => {
    const live = { source: 'open-meteo' as const, fields: { temp: 'current.temperature_2m', high: 'daily.temperature_2m_max.0' } };
    for (const units of [
      { temperature: '°F', wind: 'mph' },
      { temperature: '°C', wind: 'km/h' },
    ] as const)
      expect(madeBySpotEditor((await weatherSource(live, ATLANTA, units)).id)).toBe(true);
    // A feed or calendar added by its address gets the server's id, or one a person or agent chose.
    for (const id of ['src_8f2k3j4h5g6f7d8s', 'weather', 'news-bbc', 'weather-atlanta', 'weather-4180439-f-mph']) expect(madeBySpotEditor(id), id).toBe(false);
  });

  it('omits daily.time, current.time and top-level timezone from Open-Meteo query variables while keeping forecast_days', async () => {
    const live = {
      source: 'open-meteo' as const,
      fields: {
        weatherTimezone: 'timezone',
        temp: 'current.temperature_2m',
        day1Time: 'daily.time.1',
        day1High: 'daily.temperature_2m_max.1',
        day3Time: 'daily.time.3',
      },
    };
    const url = new URL((await weatherSource(live, ATLANTA, { temperature: '°F', wind: 'mph' })).feedUrl);
    expect(url.searchParams.get('current')?.split(',')).not.toContain('time');
    expect(url.searchParams.get('daily')?.split(',')).not.toContain('time');
    expect(url.searchParams.get('forecast_days')).toBe('4');
  });

  it('gives every base template with a forecast the one source for a place and units, and a template reading more its own (#345, #541)', async () => {
    // Every base template's Open-Meteo sources, found, not named: a new forecast template is held to it too.
    const root = new URL('../../../templates/', import.meta.url);
    const forecasts = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(new URL(`${d.name}/template.json`, root)))
      .flatMap((d) => {
        const { live } = JSON.parse(readFileSync(new URL(`${d.name}/template.json`, root), 'utf8'));
        const sources = live ? (live.sources ? Object.values(live.sources) : [live]) : [];
        return sources.filter((l: { source?: string }) => l.source === 'open-meteo').map((l) => [d.name, l] as const);
      });
    expect(forecasts.map(([name]) => name).toSorted()).toEqual(expect.arrayContaining(['info-frame', 'weather']));
    for (const units of [
      { temperature: '°F', wind: 'mph' },
      { temperature: '°C', wind: 'km/h' },
    ] as const) {
      const ids = new Set(await Promise.all(forecasts.map(async ([, live]) => (await weatherSource(live, ATLANTA, units)).id)));
      expect([...ids], units.temperature).toHaveLength(1);
    }
    // A metric org whose Info frame picker still holds mph, as one with no wind field does: the same source (#541).
    const [, weather] = forecasts.find(([name]) => name === 'weather')!;
    const [, infoFrame] = forecasts.find(([name]) => name === 'info-frame')!;
    expect((await weatherSource(infoFrame, ATLANTA, { temperature: '°C', wind: 'mph' })).id).toBe(
      (await weatherSource(weather, ATLANTA, { temperature: '°C', wind: 'km/h' })).id,
    );
    const more = { source: 'open-meteo' as const, fields: { gust: 'current.wind_gusts_10m' } };
    expect((await weatherSource(more, ATLANTA, { temperature: '°F', wind: 'mph' })).id).not.toBe(
      (await weatherSource(weather, ATLANTA, { temperature: '°F', wind: 'mph' })).id,
    );
  });

  it("keeps a spot on the same place's source it reads when the shared one cannot be made, and on no other (#541)", () => {
    const wanted = 'weather-4180439-c-kmh-aaaaaa';
    const old = 'weather-4180439-c-kmh-bbbbbb';
    expect(weatherToKeep(wanted, [undefined, old], [old, 'news'])).toBe(old);
    expect(weatherToKeep(wanted, [old], ['news'])).toBeUndefined();
    expect(weatherToKeep(wanted, ['weather-4180439-f-mph-bbbbbb'], ['weather-4180439-f-mph-bbbbbb'])).toBeUndefined();
    expect(weatherToKeep(wanted, ['news'], ['news'])).toBeUndefined();
  });

  it('knows two of its ids for the same place and units, whatever variables they ask for (#541)', () => {
    expect(sameWeather('weather-4180439-c-kmh-aaaaaa', 'weather-4180439-c-kmh-bbbbbb')).toBe(true);
    expect(sameWeather('weather-4180439-c-kmh-aaaaaa', 'weather-4180439-f-mph-aaaaaa')).toBe(false);
    expect(sameWeather('weather-4180439-c-kmh-aaaaaa', 'news-feed')).toBe(false);
  });
});

describe('a table template (issue #84)', () => {
  const items: Extract<FieldDef, { type: 'list' }> = {
    type: 'list',
    label: 'Items',
    maxItems: 2,
    item: {
      name: { type: 'text', label: 'Name' },
      description: { type: 'text', label: 'Description', default: '' },
      price: { type: 'text', label: 'Price' },
      tag: { type: 'select', label: 'Tag', options: ['', 'New'], default: '' },
    },
  };
  const manifest = { fields: { title: { type: 'text', label: 'Title' }, items }, live: { source: 'table', fields: { items: 'rows' } } } as const;
  const m: TemplateManifest = {
    ...structuredClone(manifest),
    id: 'menu',
    version: '1.0.0',
    name: 'Menu',
    duration: { defaultMs: 1, minMs: 1, maxMs: 1 },
    orientations: ['landscape'],
    uses: [],
    background: '#000',
  };

  it('guesses each column by its name or a usual other word, and gives each property without a default a column', () => {
    expect(guessMapping(items, ['Section', 'Item', 'Cost', 'Notes'])).toEqual({ columns: { name: 'Item', price: 'Cost' } });
    expect(guessMapping(items, ['A', 'B', 'Description'])).toEqual({ columns: { name: 'A', price: 'B', description: 'Description' } });
    // A Square location's table (#89): Menu board's sold-out flag by its label.
    expect(guessMapping(menuBoard.fields.items as Extract<FieldDef, { type: 'list' }>, [...SQUARE_COLUMNS])).toEqual({
      columns: { name: 'Name', description: 'Description', price: 'Price', soldOut: 'Sold out' },
    });
    // Property names an org template chose, which are also every object's keys.
    const odd: Extract<FieldDef, { type: 'list' }> = JSON.parse(
      '{"type":"list","label":"Rows","item":{"constructor":{"type":"text","label":"Maker"},"toString":{"type":"text","label":"Label","default":""}}}',
    );
    expect(guessMapping(odd, ['Maker', 'Label'])).toEqual({ columns: { constructor: 'Maker', toString: 'Label' } });
  });

  it('types its list fields until they are bound, then they are live', () => {
    expect(Object.keys(typedFields(m, {}))).toEqual(['title', 'items']);
    const bound = bindAll(m, manifest.live, {}, 'src_menu', ['Item', 'Price']);
    expect(bound).toEqual({ items: { dataSourceId: 'src_menu', path: 'rows', table: { columns: { name: 'Item', price: 'Price' } } } });
    expect(Object.keys(typedFields(m, bound))).toEqual(['title']);
  });

  it('shows the items a screen would, at most maxItems, from the table as the poller stores it', () => {
    const data = stored({
      columns: ['Item', 'Price'],
      rows: [
        ['Tea', 2],
        ['Cake', '$3'],
        ['Pie', '4'],
      ],
    });
    expect(tableRows(m, 'items', { dataSourceId: 'src_menu', path: 'rows', table: { columns: { name: 'Item', price: 'Price' } } }, data, 'en-US')).toEqual({
      items: [
        { name: 'Tea', description: '', price: '2', tag: '' },
        { name: 'Cake', description: '', price: '$3', tag: '' },
      ],
      problems: [],
    });
  });

  it('is a source a person added, which the editor never deletes', () => {
    expect(madeBySpotEditor('src_8f2k3j4h5g6f7d8s')).toBe(false);
  });
});

describe('a Square location on a Menu board, through the guessed mapping (#732)', () => {
  const parsed = parseTemplateManifest(menuBoard);
  if (!parsed.ok) throw new Error(parsed.problems.join('; '));
  const m = parsed.value;

  it('shows every item, an online-ordering description and a long item-and-variation name cut to fit', () => {
    const { items: binding } = bindAll(m, liveSources(m.live!).source!, {}, 'square', SQUARE_COLUMNS);
    const data = stored({
      columns: [...SQUARE_COLUMNS],
      rows: [
        ['Latte', 'Latte', 'Regular', 'Double shot', 'Coffee', '$4.50', 'no', 'LATTE-R'],
        ['Seasonal Pumpkin Spice Latte (Large, Oat Milk)', 'Seasonal Pumpkin Spice Latte', 'Large, Oat Milk', 'Espresso', 'Coffee', '$6.75', 'no', 'PSL-L'],
        [
          'Cold Brew',
          'Cold Brew',
          'Regular',
          'Steeped for eighteen hours in small batches, then poured over ice, with your choice of milk and syrup',
          'Coffee',
          '$5.25',
          'yes',
          'COLD-R',
        ],
      ],
    });
    expect(tableRows(m, 'items', binding!, data, 'en-US')).toEqual({
      items: [
        { name: 'Latte', description: 'Double shot', price: '$4.50', tag: '', soldOut: false },
        { name: 'Seasonal Pumpkin Spice Latte (Large…', description: 'Espresso', price: '$6.75', tag: '', soldOut: false },
        { name: 'Cold Brew', description: 'Steeped for eighteen hours in small batches, then poured over ice…', price: '$5.25', tag: '', soldOut: true },
      ],
      problems: [],
    });
  });

  it('cuts a description mapped by hand, as Menu board marks it cut', () => {
    const data = stored({
      columns: ['Item', 'Price', 'Notes'],
      rows: [['Cold Brew', '$5.25', 'Steeped for eighteen hours in small batches, then poured over ice, with milk']],
    });
    const binding = { dataSourceId: 'csv', path: 'rows', table: { columns: { name: 'Item', price: 'Price', description: 'Notes' } } };
    expect(tableRows(m, 'items', binding, data, 'en-US').items).toEqual([
      { name: 'Cold Brew', description: 'Steeped for eighteen hours in small batches, then poured over ice…', price: '$5.25', tag: '', soldOut: false },
    ]);
  });

  it('never cuts text its template does not mark cut: a long price leaves its row out, named', () => {
    const priced = structuredClone(m);
    const items = priced.fields.items as Extract<FieldDef, { type: 'list' }>;
    items.item.price = { type: 'text', label: 'Price', maxLength: 24 };
    const data = stored({ columns: ['Item', 'Price'], rows: [['Breakfast Platter', '$12 per person plus gratuity']] });
    const { items: binding } = bindAll(priced, liveSources(priced.live!).source!, {}, 'csv', ['Item', 'Price']);
    expect(tableRows(priced, 'items', binding!, data, 'en-US').problems).toEqual(['field "items": row 1: price is longer than 24']);
  });
});

describe('a template with two sources (#193)', () => {
  // The e2e's fixture: the temperature from a forecast (with its place and unit) and headlines from a feed.
  const parsed = parseTemplateManifest(twoSources);
  if (!parsed.ok) throw new Error(parsed.problems.join('; '));
  const m = parsed.value;

  it("leaves every source's fields and settings out of the typed ones, and binds one source's fields without touching the other's", () => {
    expect(Object.keys(typedFields(m, {}))).toEqual(['city']);
    const weather = { temp: { dataSourceId: 'weather-1', path: 'current.temperature_2m' } };
    expect(bindAll(m, liveSources(m.live!).headlines!, weather, 'news')).toEqual({ ...weather, items: { dataSourceId: 'news', path: 'items' } });
  });
});
